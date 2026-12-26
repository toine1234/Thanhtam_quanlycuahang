/**
 * Đọc text layer của PDF ngay trong Apps Script (không cần OCR / Drive API).
 *
 * Vì sao cần: Google Drive OCR / chuyển PDF thành Google Docs bị giới hạn tần suất
 * (User rate limit exceeded for OCR / Total Query Cost). Phần lớn hóa đơn điện tử PDF
 * (Crystal Reports, easyinvoice, Qt…) đều có text layer + font ToUnicode, nên đọc trực
 * tiếp trong script nhanh, không giới hạn và không cần gọi mạng. PDF scan ảnh (không có
 * text layer) sẽ trả về rỗng để phần còn lại chuyển sang OCR của Drive.
 *
 * Hỗ trợ: object thường + object nén (/ObjStm), FlateDecode (inflate thuần JS),
 * font 1 byte / 2 byte với ToUnicode CMap, toán tử Tj/TJ/'/" và định vị Tm, Td, T*, TD.
 */

var PDF_LEN_BASE_ = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
var PDF_LEN_EXTRA_ = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
var PDF_DIST_BASE_ = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
var PDF_DIST_EXTRA_ = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
var PDF_CL_ORDER_ = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

/** Chuyển mảng byte (có thể là byte[] có dấu của Apps Script) thành chuỗi nhị phân 1-1. */
function pdfBytesToBinStr_(bytes, start, end) {
  var s = start || 0;
  var e = end === undefined ? bytes.length : end;
  var out = [];
  var CH = 8192;
  for (var i = s; i < e; i += CH) {
    var part = '';
    var stop = Math.min(i + CH, e);
    for (var j = i; j < stop; j++) part += String.fromCharCode(bytes[j] & 0xFF);
    out.push(part);
  }
  return out.join('');
}

function pdfBinStrToBytes_(bin) {
  var out = new Array(bin.length);
  for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i) & 0xFF;
  return out;
}

/* ------------------------------------------------------------------ */
/* Inflate (DEFLATE / zlib) thuần JS                                   */
/* ------------------------------------------------------------------ */

function pdfBitReader_(bytes, start) {
  return { bytes: bytes, pos: start || 0, bitBuf: 0, bitCnt: 0 };
}

function pdfReadBits_(br, n) {
  while (br.bitCnt < n) {
    var b = br.pos < br.bytes.length ? (br.bytes[br.pos++] & 0xFF) : 0;
    br.bitBuf |= b << br.bitCnt;
    br.bitCnt += 8;
  }
  var val = br.bitBuf & ((1 << n) - 1);
  br.bitBuf >>>= n;
  br.bitCnt -= n;
  return val;
}

function pdfAlignByte_(br) {
  br.bitBuf = 0;
  br.bitCnt = 0;
}

function pdfBuildHuff_(lengths, n) {
  var count = new Array(16);
  for (var i = 0; i <= 15; i++) count[i] = 0;
  for (var s = 0; s < n; s++) count[lengths[s] || 0]++;
  count[0] = 0;
  var offs = new Array(16);
  offs[1] = 0;
  for (var len = 1; len < 15; len++) offs[len + 1] = offs[len] + count[len];
  var symbol = new Array(n);
  for (var sym = 0; sym < n; sym++) {
    var l = lengths[sym] || 0;
    if (l) symbol[offs[l]++] = sym;
  }
  return { count: count, symbol: symbol };
}

function pdfDecodeSym_(h, br) {
  var code = 0, first = 0, index = 0;
  for (var len = 1; len <= 15; len++) {
    code |= pdfReadBits_(br, 1);
    var count = h.count[len];
    if (code - count < first) {
      var sym = h.symbol[index + (code - first)];
      if (sym === undefined) throw new Error('PDF: mã Huffman không hợp lệ.');
      return sym;
    }
    index += count;
    first += count;
    first <<= 1;
    code <<= 1;
  }
  throw new Error('PDF: mã Huffman không hợp lệ.');
}

function pdfInflateRaw_(bytes, start) {
  var br = pdfBitReader_(bytes, start || 0);
  var out = [];
  var fixedLit = null, fixedDist = null;
  var blocks = 0;
  while (true) {
    if (++blocks > 100000) throw new Error('PDF: dữ liệu nén lỗi.');
    var last = pdfReadBits_(br, 1);
    var type = pdfReadBits_(br, 2);
    if (br.pos > bytes.length + 8) throw new Error('PDF: dữ liệu nén bị cắt.');
    if (type === 0) {
      pdfAlignByte_(br);
      var len = (br.bytes[br.pos] & 0xFF) | ((br.bytes[br.pos + 1] & 0xFF) << 8);
      br.pos += 4;
      for (var i = 0; i < len; i++) out.push(br.bytes[br.pos++] & 0xFF);
    } else if (type === 1 || type === 2) {
      var litH, distH;
      if (type === 1) {
        if (!fixedLit) {
          var ll = new Array(288);
          for (var a = 0; a < 144; a++) ll[a] = 8;
          for (var b = 144; b < 256; b++) ll[b] = 9;
          for (var c = 256; c < 280; c++) ll[c] = 7;
          for (var d = 280; d < 288; d++) ll[d] = 8;
          fixedLit = pdfBuildHuff_(ll, 288);
          var dl = new Array(32);
          for (var e = 0; e < 32; e++) dl[e] = 5;
          fixedDist = pdfBuildHuff_(dl, 32);
        }
        litH = fixedLit; distH = fixedDist;
      } else {
        var hlit = pdfReadBits_(br, 5) + 257;
        var hdist = pdfReadBits_(br, 5) + 1;
        var hclen = pdfReadBits_(br, 4) + 4;
        var clLens = new Array(19);
        for (var x = 0; x < 19; x++) clLens[x] = 0;
        for (var y = 0; y < hclen; y++) clLens[PDF_CL_ORDER_[y]] = pdfReadBits_(br, 3);
        var clH = pdfBuildHuff_(clLens, 19);
        var lens = [];
        while (lens.length < hlit + hdist) {
          var sym = pdfDecodeSym_(clH, br);
          if (sym < 16) lens.push(sym);
          else if (sym === 16) {
            var prev = lens.length ? lens[lens.length - 1] : 0;
            var rep = 3 + pdfReadBits_(br, 2);
            for (var r = 0; r < rep; r++) lens.push(prev);
          } else if (sym === 17) {
            var rep17 = 3 + pdfReadBits_(br, 3);
            for (var r17 = 0; r17 < rep17; r17++) lens.push(0);
          } else {
            var rep18 = 11 + pdfReadBits_(br, 7);
            for (var r18 = 0; r18 < rep18; r18++) lens.push(0);
          }
        }
        litH = pdfBuildHuff_(lens.slice(0, hlit), hlit);
        distH = pdfBuildHuff_(lens.slice(hlit, hlit + hdist), hdist);
      }
      var guard = 0;
      while (true) {
        if (++guard > 4000000 || out.length > 8000000) throw new Error('PDF: dữ liệu nén quá lớn.');
        var s = pdfDecodeSym_(litH, br);
        if (s < 256) {
          out.push(s);
        } else if (s === 256) {
          break;
        } else {
          var li = s - 257;
          if (li < 0 || li >= PDF_LEN_BASE_.length) throw new Error('PDF: độ dài LZ77 không hợp lệ.');
          var length = PDF_LEN_BASE_[li] + pdfReadBits_(br, PDF_LEN_EXTRA_[li]);
          var ds = pdfDecodeSym_(distH, br);
          if (ds < 0 || ds >= PDF_DIST_BASE_.length) throw new Error('PDF: khoảng cách LZ77 không hợp lệ.');
          var dist = PDF_DIST_BASE_[ds] + pdfReadBits_(br, PDF_DIST_EXTRA_[ds]);
          if (dist > out.length) throw new Error('PDF: dữ liệu nén lỗi.');
          for (var k = 0; k < length; k++) out.push(out[out.length - dist]);
        }
      }
    } else {
      throw new Error('PDF: kiểu block nén không hợp lệ.');
    }
    if (last) break;
  }
  return out;
}

/** Giải nén luồng zlib (FlateDecode) hoặc raw deflate. */
function pdfInflate_(bytes) {
  if (!bytes || !bytes.length) return [];
  var start = 0;
  if (bytes.length >= 2) {
    var cmf = bytes[0] & 0xFF, flg = bytes[1] & 0xFF;
    if ((cmf & 0x0F) === 8 && ((cmf * 256 + flg) % 31) === 0) start = 2;
  }
  var out = pdfInflateRaw_(bytes, start);
  // Một số PDF dùng raw deflate không có header zlib: thử lại từ byte 0 nếu lỗi/rỗng.
  if (!out.length && start > 0) out = pdfInflateRaw_(bytes, 0);
  return out;
}

/* ------------------------------------------------------------------ */
/* CMap (ToUnicode)                                                    */
/* ------------------------------------------------------------------ */

function pdfHexToStr_(hex) {
  var h = String(hex || '').replace(/\s+/g, '');
  if (h.length % 4 !== 0) {
    // Chuỗi UTF-16BE lẻ: bù 0 ở đầu mỗi đơn vị 2 byte.
    while (h.length % 4 !== 0) h = '0' + h;
  }
  var out = '';
  for (var i = 0; i < h.length; i += 4) out += String.fromCharCode(parseInt(h.slice(i, i + 4), 16));
  return out;
}

function pdfParseCMap_(text) {
  var map = {};
  var codeLen = 1;
  var t = String(text || '');
  var csRe = /begincodespacerange([\s\S]*?)endcodespacerange/g;
  var m;
  while ((m = csRe.exec(t)) !== null) {
    var hexes = m[1].match(/<([0-9a-fA-F\s]+)>/g) || [];
    for (var i = 0; i < hexes.length; i++) {
      var digits = hexes[i].replace(/[<>\s]/g, '').length;
      if (digits >= 4) codeLen = 2;
    }
  }
  var charRe = /beginbfchar([\s\S]*?)endbfchar/g;
  while ((m = charRe.exec(t)) !== null) {
    var pairRe = /<([0-9a-fA-F\s]+)>\s*<([0-9a-fA-F\s]+)>/g;
    var p;
    while ((p = pairRe.exec(m[1])) !== null) {
      var src = p[1].replace(/\s+/g, '');
      var code = parseInt(src, 16);
      map[code] = pdfHexToStr_(p[2]);
      if (src.length >= 4) codeLen = Math.max(codeLen, 2);
    }
  }
  var rangeRe = /beginbfrange([\s\S]*?)endbfrange/g;
  while ((m = rangeRe.exec(t)) !== null) {
    var body = m[1];
    var rre = /<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(?:<([0-9a-fA-F\s]+)>|\[([\s\S]*?)\])/g;
    var r;
    while ((r = rre.exec(body)) !== null) {
      var lo = parseInt(r[1], 16), hi = parseInt(r[2], 16);
      if (r[1].length >= 4) codeLen = Math.max(codeLen, 2);
      if (hi - lo > 65535) continue;
      if (r[4] !== undefined) {
        var arr = r[4].match(/<([0-9a-fA-F\s]+)>/g) || [];
        for (var k = 0; k < arr.length && lo + k <= hi; k++) {
          map[lo + k] = pdfHexToStr_(arr[k].replace(/[<>\s]/g, ''));
        }
      } else {
        var dstHex = r[3].replace(/\s+/g, '');
        var prefixHex = dstHex.slice(0, dstHex.length - 4);
        var base = parseInt(dstHex.slice(dstHex.length - 4), 16) || 0;
        for (var code = lo; code <= hi; code++) {
          map[code] = pdfHexToStr_(prefixHex + ('0000' + (base + (code - lo)).toString(16)).slice(-4));
        }
      }
    }
  }
  return { map: map, codeLen: codeLen };
}

/* ------------------------------------------------------------------ */
/* Object parser                                                       */
/* ------------------------------------------------------------------ */

function pdfFindDictEnd_(bin, start) {
  // start trỏ tới '<<'
  var depth = 0, i = start;
  while (i < bin.length - 1) {
    var ch = bin[i];
    if (ch === '(') {
      // bỏ qua chuỗi literal trong dictionary
      var pd = 1; i++;
      while (i < bin.length && pd > 0) {
        if (bin[i] === '\\') i += 2;
        else { if (bin[i] === '(') pd++; else if (bin[i] === ')') pd--; i++; }
      }
      continue;
    }
    if (ch === '<' && bin[i + 1] === '<') { depth++; i += 2; continue; }
    if (ch === '>' && bin[i + 1] === '>') { depth--; i += 2; if (depth <= 0) return i; continue; }
    i++;
  }
  return -1;
}

function pdfParseObjects_(bin) {
  var objects = {};
  var re = /(\d+)\s+(\d+)\s+obj\b/g;
  var m;
  var safety = 0;
  while ((m = re.exec(bin)) !== null && safety++ < 20000) {
    var num = parseInt(m[1], 10);
    var pos = re.lastIndex;
    var nextStream = bin.indexOf('stream', pos);
    var nextEnd = bin.indexOf('endobj', pos);
    if (nextStream >= 0 && (nextEnd < 0 || nextStream < nextEnd)) {
      var dict = bin.slice(pos, nextStream).replace(/\s+$/, '');
      var dataStart = nextStream + 6;
      if (bin[dataStart] === '\r') dataStart++;
      if (bin[dataStart] === '\n') dataStart++;
      var lenRefM = dict.match(/\/Length\s+(\d+)\s+\d+\s+R/);
      var lenM = lenRefM ? null : dict.match(/\/Length\s+(\d+)/);
      var knownLen = -1;
      if (lenM) knownLen = parseInt(lenM[1], 10);
      else if (lenRefM) {
        // /Length có thể là tham chiếu gián tiếp: tìm object chứa độ dài trong file.
        var lre = new RegExp('(?:^|[\\r\\n])' + lenRefM[1] + '\\s+0\\s+obj\\s+(\\d+)');
        var lm = lre.exec(bin);
        if (lm) knownLen = parseInt(lm[1], 10);
      }
      var streamBin = '';
      var after = dataStart;
      if (knownLen >= 0 && dataStart + knownLen <= bin.length) {
        streamBin = bin.slice(dataStart, dataStart + knownLen);
        var es = bin.indexOf('endstream', dataStart + knownLen);
        after = es >= 0 ? es + 9 : dataStart + knownLen;
      } else {
        var es2 = bin.indexOf('endstream', dataStart);
        if (es2 < 0) es2 = bin.length;
        streamBin = bin.slice(dataStart, es2).replace(/\r?\n$/, '');
        after = es2 + 9;
      }
      objects[num] = { dict: dict, stream: streamBin, num: num };
      re.lastIndex = after;
    } else {
      var end = nextEnd >= 0 ? nextEnd : bin.length;
      var content = bin.slice(pos, end).replace(/\s+$/, '');
      objects[num] = { dict: content, stream: null, num: num };
      re.lastIndex = end + 6;
    }
  }
  return objects;
}

function pdfStreamIsFlate_(dict) {
  var fm = String(dict || '').match(/\/Filter\s*(\[[^\]]*\]|\/\w+)/);
  if (!fm) return false;
  return /FlateDecode/.test(fm[1]);
}

function pdfStreamHasUnsupportedFilter_(dict) {
  var fm = String(dict || '').match(/\/Filter\s*(\[[^\]]*\]|\/\w+)/);
  if (!fm) return false;
  return !/FlateDecode/.test(fm[1]) && !/^\s*\[\s*\]\s*$/.test(fm[1]);
}

function pdfDecodeStreamBytes_(obj) {
  if (!obj || obj.stream === null || obj.stream === undefined) return [];
  var raw = pdfBinStrToBytes_(obj.stream);
  if (pdfStreamHasUnsupportedFilter_(obj.dict)) return [];
  if (pdfStreamIsFlate_(obj.dict)) {
    try { return pdfInflate_(raw); } catch (e) { return []; }
  }
  return raw;
}

function pdfExpandObjStm_(objects) {
  var nums = Object.keys(objects);
  for (var i = 0; i < nums.length; i++) {
    var o = objects[nums[i]];
    if (!/\/Type\s*\/ObjStm\b/.test(o.dict || '')) continue;
    var data = pdfDecodeStreamBytes_(o);
    if (!data.length) continue;
    var dict = o.dict || '';
    var n = parseInt((dict.match(/\/N\s+(\d+)/) || [])[1] || '0', 10);
    var first = parseInt((dict.match(/\/First\s+(\d+)/) || [])[1] || '0', 10);
    if (!n || !first) continue;
    var head = pdfBytesToBinStr_(data, 0, Math.min(first, data.length)).trim().split(/\s+/);
    for (var k = 0; k < n; k++) {
      var objNum = parseInt(head[k * 2], 10);
      var off = parseInt(head[k * 2 + 1], 10);
      var nextOff = (k + 1 < n) ? parseInt(head[(k + 1) * 2 + 1], 10) : (data.length - first);
      if (!isFinite(objNum) || !isFinite(off)) continue;
      var s = first + off;
      var e = Math.min(data.length, first + (isFinite(nextOff) ? nextOff : (data.length - first)));
      if (e <= s) continue;
      var content = pdfBytesToBinStr_(data, s, e).replace(/\s+$/, '');
      if (!objects[objNum]) objects[objNum] = { dict: content, stream: null, num: objNum };
    }
  }
  return objects;
}

function pdfFindDictForValue_(dict, key) {
  // Trả về dictionary con/nội dung sau /key: nếu là <<...>> trả về chuỗi bên trong;
  // nếu là N 0 R trả về "REF:N"; nếu là token đơn trả về token.
  if (!dict) return '';
  var idx = String(dict).indexOf(key);
  if (idx < 0) return '';
  var pos = idx + key.length;
  while (pos < dict.length && /\s/.test(dict[pos])) pos++;
  if (dict[pos] === '<' && dict[pos + 1] === '<') {
    var end = pdfFindDictEnd_(dict, pos);
    return end > 0 ? dict.slice(pos, end) : '';
  }
  var ref = dict.slice(pos).match(/^(\d+)\s+\d+\s+R/);
  if (ref) return { ref: parseInt(ref[1], 10) };
  var tok = dict.slice(pos).match(/^(\/[^\s\/<>\[\]()]+|\[[^\]]*\]|[^\s]+)/);
  return tok ? tok[1] : '';
}

function pdfResolveValue_(dict, key, objects) {
  var v = pdfFindDictForValue_(dict, key);
  if (v && typeof v === 'object' && v.ref !== undefined) {
    var target = objects[v.ref];
    return target ? target.dict : '';
  }
  if (typeof v === 'string' && /^\d+\s+\d+\s+R$/.test(v.trim())) {
    var refM = v.trim().match(/^(\d+)\s/);
    var target2 = objects[parseInt(refM[1], 10)];
    return target2 ? target2.dict : '';
  }
  return v || '';
}

function pdfRefNumber_(value) {
  if (value && typeof value === 'object' && value.ref !== undefined) return value.ref;
  var m = String(value || '').match(/^(\d+)\s+\d+\s+R/);
  return m ? parseInt(m[1], 10) : 0;
}

/* ------------------------------------------------------------------ */
/* Content stream tokenizer                                            */
/* ------------------------------------------------------------------ */

function pdfReadLiteralString_(s, i) {
  // s[i] === '('; trả về { value: chuỗi byte, next: chỉ số sau ')' }
  var depth = 1, out = '', n = s.length;
  i++;
  while (i < n && depth > 0) {
    var ch = s[i];
    if (ch === '\\') {
      i++;
      if (i >= n) break;
      var c = s[i];
      if (c === 'n') { out += '\n'; i++; }
      else if (c === 'r') { out += '\r'; i++; }
      else if (c === 't') { out += '\t'; i++; }
      else if (c === 'b') { out += '\b'; i++; }
      else if (c === 'f') { out += '\f'; i++; }
      else if (c === '\r') { i++; if (s[i] === '\n') i++; }
      else if (c === '\n') { i++; }
      else if (c >= '0' && c <= '7') {
        var oct = c; i++;
        for (var k = 0; k < 2 && i < n && s[i] >= '0' && s[i] <= '7'; k++) { oct += s[i]; i++; }
        out += String.fromCharCode(parseInt(oct, 8) & 0xFF);
      } else { out += c; i++; }
    } else if (ch === '(') {
      depth++; out += ch; i++;
    } else if (ch === ')') {
      depth--; if (depth > 0) out += ch; i++;
    } else {
      out += ch; i++;
    }
  }
  return { value: out, next: i };
}

function pdfHexStringToBin_(hex) {
  var h = String(hex || '').replace(/[^0-9a-fA-F]/g, '');
  if (h.length % 2 === 1) h += '0';
  var out = '';
  for (var i = 0; i < h.length; i += 2) out += String.fromCharCode(parseInt(h.slice(i, i + 2), 16));
  return out;
}

function pdfNextToken_(s, i) {
  var n = s.length;
  while (i < n) {
    var ch = s[i];
    if (ch === '%') {
      while (i < n && s[i] !== '\n' && s[i] !== '\r') i++;
    } else if (/\s/.test(ch)) {
      i++;
    } else break;
  }
  if (i >= n) return null;
  var ch = s[i];
  if (ch === '(') {
    var lit = pdfReadLiteralString_(s, i);
    return { type: 'string', value: lit.value, next: lit.next };
  }
  if (ch === '<' && s[i + 1] !== '<') {
    var end = s.indexOf('>', i + 1);
    if (end < 0) end = n;
    return { type: 'hex', value: pdfHexStringToBin_(s.slice(i + 1, end)), next: end + 1 };
  }
  if (ch === '<' && s[i + 1] === '<') return { type: 'dictopen', value: '<<', next: i + 2 };
  if (ch === '>' && s[i + 1] === '>') return { type: 'dictclose', value: '>>', next: i + 2 };
  if (ch === '[' || ch === ']') return { type: ch === '[' ? 'arrayopen' : 'arrayclose', value: ch, next: i + 1 };
  if (ch === '/') {
    var j = i + 1;
    while (j < n && !/[\s\/<>\[\]()%]/.test(s[j])) j++;
    return { type: 'name', value: s.slice(i + 1, j), next: j };
  }
  // number or operator
  var k = i;
  while (k < n && !/[\s\/<>\[\]()%]/.test(s[k])) k++;
  var word = s.slice(i, k);
  if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(word)) return { type: 'number', value: parseFloat(word), next: k };
  return { type: 'op', value: word, next: k };
}

/* ------------------------------------------------------------------ */
/* Font + text extraction                                              */
/* ------------------------------------------------------------------ */

function pdfDecodeWithFont_(bin, font) {
  if (!font) return bin.replace(/[^\x20-\x7E]/g, '');
  var map = font.map || {};
  var len = font.codeLen || 1;
  var out = '';
  if (len === 2) {
    for (var i = 0; i + 1 < bin.length; i += 2) {
      var code2 = ((bin.charCodeAt(i) & 0xFF) << 8) | (bin.charCodeAt(i + 1) & 0xFF);
      out += (map[code2] !== undefined) ? map[code2] : '';
    }
  } else {
    for (var j = 0; j < bin.length; j++) {
      var code = bin.charCodeAt(j) & 0xFF;
      out += (map[code] !== undefined) ? map[code] : '';
    }
  }
  return out;
}

function pdfBuildFont_(fontDict, objects) {
  if (!fontDict) return { map: {}, codeLen: 1 };
  var out = { map: {}, codeLen: /\/Subtype\s*\/Type0\b/.test(fontDict) ? 2 : 1 };
  var toUni = pdfFindDictForValue_(fontDict, '/ToUnicode');
  var tuNum = pdfRefNumber_(toUni);
  if (tuNum && objects[tuNum]) {
    var data = pdfStreamIsFlate_(objects[tuNum].dict) || objects[tuNum].stream !== null
      ? pdfDecodeStreamBytes_(objects[tuNum])
      : pdfBinStrToBytes_(objects[tuNum].dict);
    var cmapText = pdfBytesToBinStr_(data);
    if (cmapText && /begin(bfrange|bfchar|codespacerange)/.test(cmapText)) {
      var cm = pdfParseCMap_(cmapText);
      out.map = cm.map;
      out.codeLen = cm.codeLen || out.codeLen;
      return out;
    }
  }
  // Không có ToUnicode: font đơn giản 1 byte → coi như Latin-1/Windows-1252 gần đúng.
  if (out.codeLen === 1) {
    for (var c = 32; c < 256; c++) {
      if (c !== 127) out.map[c] = String.fromCharCode(c);
    }
  }
  return out;
}

function pdfParseFontsFromRes_(res, objects) {
  var fonts = {};
  if (!res) return fonts;
  var fontDict = pdfResolveValue_(res, '/Font', objects);
  if (!fontDict) return fonts;
  var re = /\/([^\s\/<>\[\]()]+)\s+(\d+)\s+\d+\s+R/g;
  var m;
  while ((m = re.exec(fontDict)) !== null) {
    var fObj = objects[parseInt(m[2], 10)];
    if (fObj) fonts[m[1]] = pdfBuildFont_(fObj.dict, objects);
  }
  return fonts;
}

function pdfBuildXObjects_(res, objects) {
  var out = {};
  if (!res) return out;
  var xoDict = pdfResolveValue_(res, '/XObject', objects);
  if (!xoDict) return out;
  var re = /\/([^\s\/<>\[\]()]+)\s+(\d+)\s+\d+\s+R/g;
  var m;
  while ((m = re.exec(xoDict)) !== null) {
    var o = objects[parseInt(m[2], 10)];
    if (o) out[m[1]] = o;
  }
  return out;
}

function pdfExtractContentTokens_(content, fonts, env) {
  env = env || {};
  var objects = env.objects || {};
  var xobjects = env.xobjects || {};
  var resources = env.resources || '';
  var depth = env.depth || 0;
  var tokens = [];
  var stack = [];
  var font = null;
  var fontSize = 10;
  var tm = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  var tlm = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  var ctm = env.initCtm ? { a: env.initCtm.a, b: env.initCtm.b, c: env.initCtm.c, d: env.initCtm.d, e: env.initCtm.e, f: env.initCtm.f }
    : { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  var gstack = [];
  var leading = 0;
  var run = null;

  function copyM(m) { return { a: m.a, b: m.b, c: m.c, d: m.d, e: m.e, f: m.f }; }
  function mulM(m, n) {
    return {
      a: m.a * n.a + m.b * n.c,
      b: m.a * n.b + m.b * n.d,
      c: m.c * n.a + m.d * n.c,
      d: m.c * n.b + m.d * n.d,
      e: m.e * n.a + m.f * n.c + n.e,
      f: m.e * n.b + m.f * n.d + n.f
    };
  }
  function scaleM() {
    var tr = mulM(tm, ctm);
    var s = Math.max(Math.abs(tr.a), Math.abs(tr.d));
    if (!(s > 0.01)) s = Math.max(Math.abs(tr.b), Math.abs(tr.c));
    if (!(s > 0.01)) s = 1;
    return s;
  }
  function flushRun() {
    if (run && run.text) tokens.push(run);
    run = null;
  }
  function startRun(sz) {
    if (!run) {
      var tr = mulM(tm, ctm);
      run = { x: tr.e, y: tr.f, size: sz || 10, text: '', font: font };
      run._dirX = (tm.a * ctm.a + tm.b * ctm.c) < 0 ? -1 : 1;
    }
  }
  function advanceRun(textLen) {
    var sc = scaleM();
    var sz = Math.max(1, fontSize) * sc;
    var w = textLen * sz * 0.5;
    tm.e += w * (tm.a < 0 ? -1 : 1);
  }
  function showString(str, newLine) {
    if (newLine) {
      flushRun();
      var mv = leading || (fontSize * 1.2);
      tlm.e += -mv * tlm.c;
      tlm.f += -mv * tlm.d;
      tm = copyM(tlm);
    }
    var decoded = pdfDecodeWithFont_(str, font);
    startRun(fontSize * scaleM());
    run.text += decoded;
    advanceRun(decoded.length);
  }

  var i = 0, n = content.length;
  while (i < n) {
    var tok = pdfNextToken_(content, i);
    if (!tok) break;
    i = tok.next;
    if (tok.type === 'arrayopen') {
      var arr = [];
      while (i < n) {
        var t2 = pdfNextToken_(content, i);
        if (!t2) break;
        i = t2.next;
        if (t2.type === 'arrayclose') break;
        if (t2.type !== 'arrayopen') arr.push(t2);
      }
      stack.push({ type: 'array', value: arr });
      continue;
    }
    if (tok.type === 'arrayclose' || tok.type === 'dictopen' || tok.type === 'dictclose') continue;
    if (tok.type !== 'op') { stack.push(tok); continue; }
    var op = tok.value;
    if (op === 'q') {
      gstack.push({ ctm: copyM(ctm), font: font, fontSize: fontSize, leading: leading });
    } else if (op === 'Q') {
      var gs = gstack.pop();
      if (gs) { ctm = gs.ctm; font = gs.font; fontSize = gs.fontSize; leading = gs.leading; }
    } else if (op === 'cm') {
      if (stack.length >= 6) {
        var c6 = [];
        for (var cq = 0; cq < 6; cq++) {
          var cv = stack[stack.length - 6 + cq];
          c6.push(cv && cv.type === 'number' ? cv.value : (cq === 0 || cq === 3 ? 1 : 0));
        }
        ctm = mulM({ a: c6[0], b: c6[1], c: c6[2], d: c6[3], e: c6[4], f: c6[5] }, ctm);
      }
    } else if (op === 'BT') {
      flushRun();
      tm = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
      tlm = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
    } else if (op === 'ET') {
      flushRun();
    } else if (op === 'Tf') {
      if (stack.length >= 2) {
        var nm = stack[stack.length - 2];
        var sz = stack[stack.length - 1];
        if (nm && nm.type === 'name') font = fonts[nm.value] || null;
        if (sz && sz.type === 'number') fontSize = sz.value;
      }
    } else if (op === 'Tm') {
      flushRun();
      if (stack.length >= 6) {
        var m6 = [];
        for (var q = 0; q < 6; q++) {
          var mv = stack[stack.length - 6 + q];
          m6.push(mv && mv.type === 'number' ? mv.value : (q === 0 || q === 3 ? 1 : 0));
        }
        tm = { a: m6[0], b: m6[1], c: m6[2], d: m6[3], e: m6[4], f: m6[5] };
        tlm = copyM(tm);
      }
    } else if (op === 'Td' || op === 'TD') {
      flushRun();
      if (stack.length >= 2) {
        var tx = stack[stack.length - 2], ty = stack[stack.length - 1];
        var dx = tx.type === 'number' ? tx.value : 0;
        var dy = ty.type === 'number' ? ty.value : 0;
        tlm.e = tlm.e + dx * tlm.a + dy * tlm.c;
        tlm.f = tlm.f + dx * tlm.b + dy * tlm.d;
        tm = copyM(tlm);
        if (op === 'TD') leading = -dy;
      }
    } else if (op === 'TL') {
      if (stack.length) {
        var tl = stack[stack.length - 1];
        if (tl.type === 'number') leading = tl.value;
      }
    } else if (op === 'T*') {
      flushRun();
      var lv = leading || (fontSize * 1.2);
      tlm.e += -lv * tlm.c;
      tlm.f += -lv * tlm.d;
      tm = copyM(tlm);
    } else if (op === 'Tj') {
      if (stack.length) {
        var sarg = stack[stack.length - 1];
        if (sarg && (sarg.type === 'string' || sarg.type === 'hex')) showString(sarg.value, false);
      }
    } else if (op === 'TJ') {
      if (stack.length) {
        var aarg = stack[stack.length - 1];
        if (aarg && aarg.type === 'array') {
          var scj = scaleM();
          startRun(fontSize * scj);
          var advChars = 0;
          for (var a = 0; a < aarg.value.length; a++) {
            var el = aarg.value[a];
            if (!el) continue;
            if (el.type === 'string' || el.type === 'hex') {
              var dt = pdfDecodeWithFont_(el.value, font);
              run.text += dt;
              advChars += dt.length;
            } else if (el.type === 'number') {
              if (el.value <= -180) run.text += ' ';
              tm.e += (el.value / 1000) * Math.max(1, fontSize) * scj * (tm.a < 0 ? -1 : 1);
            }
          }
          advanceRun(advChars || 1);
        }
      }
    } else if (op === "'" || op === '"') {
      if (stack.length) {
        var qarg = stack[stack.length - 1];
        if (qarg && (qarg.type === 'string' || qarg.type === 'hex')) showString(qarg.value, true);
      }
    } else if (op === 'Do') {
      if (depth < 4 && stack.length) {
        var dn = stack[stack.length - 1];
        var xo = (dn && dn.type === 'name') ? xobjects[dn.value] : null;
        if (xo && xo.stream !== null && xo.stream !== undefined && !/\/Subtype\s*\/Image\b/.test(xo.dict || '')) {
          var formDict = xo.dict || '';
          var formBytes = pdfDecodeStreamBytes_(xo);
          if (formBytes.length) {
            var formRes = pdfResolveValue_(formDict, '/Resources', objects) || resources;
            var formFonts = pdfParseFontsFromRes_(formRes, objects);
            var hasFonts = false;
            for (var fk in formFonts) { if (formFonts.hasOwnProperty(fk)) { hasFonts = true; break; } }
            if (!hasFonts) formFonts = fonts;
            var formXo = pdfBuildXObjects_(formRes, objects);
            var hasXo = false;
            for (var xk in formXo) { if (formXo.hasOwnProperty(xk)) { hasXo = true; break; } }
            if (!hasXo) formXo = xobjects;
            var formCtm = copyM(ctm);
            var fm = formDict.match(/\/Matrix\s*\[\s*([^\]]+)\s*\]/);
            if (fm) {
              var fmp = fm[1].trim().split(/\s+/);
              if (fmp.length >= 6) {
                var fmx = {
                  a: parseFloat(fmp[0]), b: parseFloat(fmp[1]), c: parseFloat(fmp[2]),
                  d: parseFloat(fmp[3]), e: parseFloat(fmp[4]), f: parseFloat(fmp[5])
                };
                formCtm = mulM(fmx, formCtm);
              }
            }
            var subTokens = pdfExtractContentTokens_(pdfBytesToBinStr_(formBytes), formFonts, {
              objects: objects, xobjects: formXo, resources: formRes, depth: depth + 1, initCtm: formCtm
            });
            for (var st = 0; st < subTokens.length; st++) tokens.push(subTokens[st]);
          }
        }
      }
    } else if (op === 'BI') {
      // Bỏ qua ảnh inline (BI ... ID ... EI).
      var ei = content.indexOf('EI', i);
      if (ei < 0) { i = n; } else { i = ei + 2; }
      stack.length = 0;
      continue;
    }
    stack.length = 0;
  }
  flushRun();
  return tokens;
}

/** Ghép các mảnh text theo tọa độ thành dòng, chèn khoảng trắng / tab giữa các cột. */
function pdfLayoutText_(tokens) {
  if (!tokens.length) return '';
  // Tọa độ đã chuyển về không gian thiết bị (gốc dưới-trái): y lớn hơn là nằm cao hơn trên trang.
  var sorted = tokens.slice().sort(function (a, b) {
    if (Math.abs(a.y - b.y) > 0.01) return b.y - a.y;
    return a.x - b.x;
  });
  var lines = [];
  var cur = null, curKey = 0;
  for (var i = 0; i < sorted.length; i++) {
    var t = sorted[i];
    var key = -t.y;
    var tol = Math.max(2.4, (t.size || 10) * 0.35);
    if (!cur || Math.abs(key - curKey) > tol) {
      cur = [t];
      curKey = key;
      lines.push(cur);
    } else {
      cur.push(t);
    }
  }
  var out = [];
  for (var l = 0; l < lines.length; l++) {
    var arr = lines[l].sort(function (a, b) { return a.x - b.x; });
    var lineText = '';
    var prev = null;
    var prevEnd = 0;
    for (var k = 0; k < arr.length; k++) {
      var tk = arr[k];
      var txt = String(tk.text || '').replace(/\s+/g, ' ');
      if (!txt.trim()) {
        if (lineText && !/\s$/.test(lineText)) lineText += ' ';
        continue;
      }
      if (prev) {
        var gap = tk.x - prevEnd;
        var sz = tk.size || prev.size || 10;
        if (gap > sz * 1.4) {
          if (!/\s$/.test(lineText)) lineText += '\t';
          else lineText = lineText.replace(/\s+$/, '\t');
        } else if (gap > sz * 0.6) {
          // Ngưỡng đủ rộng để không chèn khoảng trắng giả giữa các chữ cái (font có bề rộng chữ khác nhau).
          if (!/\s$/.test(lineText)) lineText += ' ';
        }
      }
      lineText += txt;
      prev = tk;
      prevEnd = tk.x + txt.length * (tk.size || 10) * 0.5;
    }
    lineText = lineText.replace(/[ \t]+$/g, '');
    if (lineText.trim()) out.push(lineText);
  }
  return out.join('\n');
}

function pdfGetPageContents_(pageDict, objects) {
  var val = pdfFindDictForValue_(pageDict, '/Contents');
  var refs = [];
  if (val && typeof val === 'object' && val.ref !== undefined) {
    refs.push(val.ref);
  } else if (typeof val === 'string') {
    var arrM = val.match(/\[([\s\S]*?)\]/);
    if (arrM) {
      var re = /(\d+)\s+\d+\s+R/g, m;
      while ((m = re.exec(arrM[1])) !== null) refs.push(parseInt(m[1], 10));
    } else {
      var rn = pdfRefNumber_(val);
      if (rn) refs.push(rn);
    }
  }
  var chunks = [];
  for (var i = 0; i < refs.length; i++) {
    var o = objects[refs[i]];
    if (!o) continue;
    var bytes = pdfDecodeStreamBytes_(o);
    if (bytes.length) chunks.push(pdfBytesToBinStr_(bytes));
  }
  return chunks.join('\n');
}

/** Lấy danh sách số hiệu object trang theo đúng thứ tự /Pages → /Kids. */
function pdfCollectPageNums_(objects) {
  var out = [];
  function walk(num, depth) {
    if (depth > 16) return;
    var o = objects[num];
    if (!o) return;
    var d = o.dict || '';
    if (/\/Type\s*\/Pages\b/.test(d)) {
      var kidsVal = pdfFindDictForValue_(d, '/Kids');
      var kidsStr = '';
      if (kidsVal && typeof kidsVal === 'object' && kidsVal.ref !== undefined) {
        var ko = objects[kidsVal.ref];
        kidsStr = ko ? ko.dict : '';
      } else if (typeof kidsVal === 'string') {
        kidsStr = kidsVal;
      }
      var re = /(\d+)\s+\d+\s+R/g, m;
      while ((m = re.exec(kidsStr)) !== null) walk(parseInt(m[1], 10), depth + 1);
    } else if (/\/Type\s*\/Page\b/.test(d)) {
      out.push(String(num));
    }
  }
  var nums = Object.keys(objects);
  for (var i = 0; i < nums.length; i++) {
    if (/\/Type\s*\/Catalog\b/.test(objects[nums[i]].dict || '')) {
      var pv = pdfFindDictForValue_(objects[nums[i]].dict, '/Pages');
      var rootNum = pdfRefNumber_(pv);
      if (rootNum) walk(rootNum, 0);
      break;
    }
  }
  if (!out.length) {
    for (var k = 0; k < nums.length; k++) {
      var d = objects[nums[k]].dict || '';
      if (/\/Type\s*\/Page\b/.test(d) && !/\/Type\s*\/Pages\b/.test(d)) out.push(nums[k]);
    }
  }
  return out;
}

/**
 * Trích xuất text layer từ mảng byte PDF. Trả về chuỗi text (có thể rỗng nếu PDF scan ảnh).
 */
function extractPdfTextLocal_(bytes) {
  if (!bytes || !bytes.length) return '';
  try {
    var bin = pdfBytesToBinStr_(bytes);
    if (bin.indexOf('%PDF') < 0) return '';
    var objects = pdfParseObjects_(bin);
    objects = pdfExpandObjStm_(objects);
    var pageNums = pdfCollectPageNums_(objects);
    if (!pageNums.length) return '';
    var texts = [];
    for (var p = 0; p < pageNums.length; p++) {
      var page = objects[pageNums[p]];
      if (!page) continue;
      var res = pdfResolveValue_(page.dict, '/Resources', objects);
      var fonts = pdfParseFontsFromRes_(res, objects);
      var xobjects = pdfBuildXObjects_(res, objects);
      var content = pdfGetPageContents_(page.dict, objects);
      if (!content) continue;
      var tokens = pdfExtractContentTokens_(content, fonts, { objects: objects, xobjects: xobjects, resources: res });
      var pageText = pdfLayoutText_(tokens);
      if (pageText && pageText.trim()) texts.push(pageText);
    }
    return texts.join('\n').replace(/\u0000/g, '');
  } catch (e) {
    return '';
  }
}
