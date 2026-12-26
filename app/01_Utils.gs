/**
 * Hàm tiện ích dùng chung: ngày tháng, số tiền, chuỗi, lỗi, phân trang.
 * Không phụ thuộc vào dịch vụ ngoài để có thể kiểm thử cục bộ.
 */

/* ------------------------------------------------------------------ */
/* Lỗi có mã                                                           */
/* ------------------------------------------------------------------ */

function appError_(code, message, details) {
  var err = new Error(message);
  err.code = code || 'ERROR';
  if (details) err.details = details;
  return err;
}

function assert_(condition, code, message, details) {
  if (!condition) throw appError_(code, message, details);
  return true;
}

/* ------------------------------------------------------------------ */
/* Ngày tháng                                                          */
/* ------------------------------------------------------------------ */

function tz_() {
  return APP.TIMEZONE;
}

function fmtDate_(date, pattern) {
  return Utilities.formatDate(date instanceof Date ? date : new Date(date), tz_(), pattern);
}

function todayStr_() {
  return fmtDate_(new Date(), 'yyyy-MM-dd');
}

function nowStr_() {
  return fmtDate_(new Date(), 'yyyy-MM-dd HH:mm:ss');
}

function currentMonth_() {
  return fmtDate_(new Date(), 'yyyy-MM');
}

function currentYear_() {
  return fmtDate_(new Date(), 'yyyy');
}

/** Chuẩn hóa một giá trị ngày bất kỳ về chuỗi yyyy-MM-dd. */
function toIsoDate_(value) {
  if (!value) return '';
  if (value instanceof Date) {
    if (isNaN(value.getTime())) return '';
    return fmtDate_(value, 'yyyy-MM-dd');
  }
  var s = String(value).trim();
  if (!s) return '';
  // yyyy-mm-dd (có thể kèm giờ)
  var m = s.match(/^(\d{4})[-\/](\d{1,2})[-\/](\d{1,2})/);
  if (m) return m[1] + '-' + pad2_(m[2]) + '-' + pad2_(m[3]);
  // dd/mm/yyyy hoặc dd-mm-yyyy
  m = s.match(/^(\d{1,2})[-\/](\d{1,2})[-\/](\d{4})$/);
  if (m) return m[3] + '-' + pad2_(m[2]) + '-' + pad2_(m[1]);
  // dd/mm/yy
  m = s.match(/^(\d{1,2})[-\/](\d{1,2})[-\/](\d{2})$/);
  if (m) return '20' + m[3] + '-' + pad2_(m[2]) + '-' + pad2_(m[1]);
  return s;
}

/** Chuẩn hóa ngày giờ về yyyy-MM-dd HH:mm:ss. */
function toIsoDateTime_(value) {
  if (!value) return '';
  if (value instanceof Date) {
    if (isNaN(value.getTime())) return '';
    return fmtDate_(value, 'yyyy-MM-dd HH:mm:ss');
  }
  var s = String(value).trim();
  if (!s) return '';
  var m = s.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/);
  if (m) return m[1] + '-' + m[2] + '-' + m[3] + ' ' + m[4] + ':' + m[5] + ':' + (m[6] || '00');
  return toIsoDate_(s);
}

function pad2_(n) {
  return String(n).length < 2 ? '0' + n : String(n);
}

/** yyyy-MM-dd -> Date theo múi giờ cửa hàng (dùng cho so sánh). */
function dateFromIso_(iso) {
  var s = String(iso || '').slice(0, 10);
  var m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0);
}

function monthKey_(iso) {
  return String(iso || '').slice(0, 7);
}

function yearOf_(iso) {
  return String(iso || '').slice(0, 4);
}

/** Khoảng ngày cho bộ lọc: hom_nay, thang_nay, nam_nay, thang, nam, tuy_chinh. */
function resolveRange_(params) {
  params = params || {};
  var now = new Date();
  var from = '', to = '';
  var mode = params.mode || ((params.from || params.to) ? 'tuy_chinh' : 'thang_nay');
  if (mode === 'hom_nay') {
    from = to = todayStr_();
  } else if (mode === 'thang_nay') {
    from = fmtDate_(now, 'yyyy-MM') + '-01';
    to = fmtDate_(now, 'yyyy-MM-dd');
  } else if (mode === 'nam_nay') {
    from = fmtDate_(now, 'yyyy') + '-01-01';
    to = fmtDate_(now, 'yyyy-MM-dd');
  } else if (mode === 'thang') {
    var ym = params.thang || currentMonth_();
    from = ym + '-01';
    to = ym + '-31';
  } else if (mode === 'nam') {
    var y = String(params.nam || currentYear_());
    from = y + '-01-01';
    to = y + '-12-31';
  } else {
    from = toIsoDate_(params.from) || todayStr_();
    to = toIsoDate_(params.to) || from;
  }
  if (from > to) { var t = from; from = to; to = t; }
  return { from: from, to: to, mode: mode, label: from === to ? formatDateVn_(from) : formatDateVn_(from) + ' – ' + formatDateVn_(to) };
}

function formatDateVn_(iso) {
  var s = String(iso || '').slice(0, 10);
  var m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return s;
  return m[3] + '/' + m[2] + '/' + m[1];
}

function inRange_(isoDate, from, to) {
  var d = String(isoDate || '').slice(0, 10);
  if (!d) return false;
  if (from && d < from) return false;
  if (to && d > to) return false;
  return true;
}

/** Số ngày giữa 2 mốc ISO. */
function daysBetween_(fromIso, toIso) {
  var a = dateFromIso_(fromIso), b = dateFromIso_(toIso);
  if (!a || !b) return 0;
  return Math.round((b.getTime() - a.getTime()) / 86400000);
}

function addDaysIso_(iso, days) {
  var d = dateFromIso_(iso);
  if (!d) return iso;
  d.setDate(d.getDate() + Number(days || 0));
  return fmtDate_(d, 'yyyy-MM-dd');
}

/* ------------------------------------------------------------------ */
/* Số và tiền                                                          */
/* ------------------------------------------------------------------ */

function toNumber_(value, fallback) {
  if (value === null || value === undefined || value === '') return fallback === undefined ? 0 : fallback;
  if (typeof value === 'number') return isFinite(value) ? value : (fallback || 0);
  var s = String(value).trim();
  if (!s) return fallback === undefined ? 0 : fallback;
  s = s.replace(/\s/g, '').replace(/[₫đ]/gi, '');
  // 1.234.567 hoặc 1,234,567 -> bỏ phân cách nghìn
  if (/^-?\d{1,3}([.,]\d{3})+$/.test(s)) s = s.replace(/[.,]/g, '');
  else s = s.replace(/,/g, '.');
  var n = parseFloat(s);
  return isNaN(n) ? (fallback === undefined ? 0 : fallback) : n;
}

function round0_(n) {
  var v = Number(n);
  if (!isFinite(v)) return 0;
  return Math.round(v);
}

function round2_(n) {
  var v = Number(n);
  if (!isFinite(v)) return 0;
  return Math.round(v * 100) / 100;
}

/** Đọc số tiền từ text hóa đơn: "1.234.567" / "1,234,567" / "1234567". */
function parseMoneyText_(text) {
  if (!text) return null;
  var s = String(text).replace(/[^\d.,-]/g, '');
  if (!s) return null;
  var neg = s.charAt(0) === '-';
  s = s.replace(/-/g, '');
  var lastDot = s.lastIndexOf('.'), lastComma = s.lastIndexOf(',');
  var sep = Math.max(lastDot, lastComma);
  if (sep >= 0) {
    var tail = s.slice(sep + 1);
    if (tail.length === 3 && s.length > 4) {
      s = s.replace(/[.,]/g, ''); // phân cách nghìn
    } else if (tail.length === 2) {
      s = s.slice(0, sep).replace(/[.,]/g, '') + '.' + tail; // thập phân
    } else {
      s = s.replace(/[.,]/g, '');
    }
  }
  var n = parseFloat(s);
  if (isNaN(n)) return null;
  return neg ? -n : n;
}

/* ------------------------------------------------------------------ */
/* Chuỗi                                                               */
/* ------------------------------------------------------------------ */

/** Bỏ dấu tiếng Việt để tìm kiếm không phân biệt dấu. */
function normalizeText_(text) {
  var s = String(text === null || text === undefined ? '' : text).toLowerCase();
  s = s.replace(/[àáạảãâầấậẩẫăằắặẳẵ]/g, 'a')
       .replace(/[èéẹẻẽêềếệểễ]/g, 'e')
       .replace(/[ìíịỉĩ]/g, 'i')
       .replace(/[òóọỏõôồốộổỗơờớợởỡ]/g, 'o')
       .replace(/[ùúụủũưừứựửữ]/g, 'u')
       .replace(/[ỳýỵỷỹ]/g, 'y')
       .replace(/đ/g, 'd');
  s = s.normalize ? s.normalize('NFD').replace(/[\u0300-\u036f]/g, '') : s;
  return s.replace(/\s+/g, ' ').trim();
}

function containsText_(haystack, needle) {
  if (!needle) return true;
  return normalizeText_(haystack).indexOf(normalizeText_(needle)) >= 0;
}

/* ------------------------------------------------------------------ */
/* So khớp tên sản phẩm (gộp sản phẩm trùng / gần trùng tên)           */
/* ------------------------------------------------------------------ */

var PRODUCT_MATCH_THRESHOLD_ = 0.82;
var PRODUCT_UNIT_ALIASES_ = { ml: 'ml', l: 'l', lit: 'l', g: 'g', gr: 'g', gam: 'g', gram: 'g', kg: 'kg', mg: 'mg', oz: 'oz' };
// Đơn vị đóng gói: nếu hai tên cùng có nhưng khác nhau (lon vs chai) thì không gộp
var PRODUCT_PACK_WORDS_ = {
  lon: 1, chai: 1, goi: 1, hop: 1, loc: 1, thung: 1, ket: 1, bich: 1,
  khay: 1, tui: 1, cuon: 1, ong: 1, tuyp: 1, bottle: 1, box: 1, bag: 1, pack: 1
};
// Hương vị / loại chính: nếu hai tên cùng có nhưng khác nhau (chanh vs dâu) thì không gộp
var PRODUCT_FLAVOR_WORDS_ = {
  chanh: 1, dau: 1, cam: 1, quy: 1, nho: 1, dao: 1, xoai: 1, vai: 1, man: 1, ot: 1,
  toi: 1, gung: 1, nghe: 1, bo: 1, heo: 1, ga: 1, vit: 1, tom: 1, cua: 1, muc: 1,
  ca: 1, khoai: 1, vani: 1, chocolate: 1, matcha: 1, cookie: 1, sua: 1, kiwi: 1
};
// Cặp trạng thái đối lập: có đường / không đường, có gas / không gas...
var PRODUCT_MODIFIER_WORDS_ = ['duong', 'ngot', 'gas', 'dau', 'beo'];

function _productNormNum_(s) {
  var n = parseFloat(String(s).replace(',', '.'));
  if (!isFinite(n)) return String(s);
  return String(n);
}

/** Tách tên sản phẩm thành các token đã chuẩn hóa (bỏ dấu, gộp "455 ml" -> "455ml"). */
function productNameInfo_(name) {
  var rawName = String(name === null || name === undefined ? '' : name);
  var s = normalizeText_(rawName);
  // giữ dấu thập phân giữa hai chữ số (1.5l / 1,5l) trước khi bỏ dấu câu
  s = s.replace(/(\d)[.,](\d)/g, '$1\u0001$2');
  s = s.replace(/[^a-z0-9\u0001]+/g, ' ').trim();
  if (!s) return { key: '', tokens: [], nums: [], packs: [], flavors: [] };
  var raw = s.split(' ');
  var tokens = [];
  for (var i = 0; i < raw.length; i++) {
    var t = raw[i].replace(/\u0001/g, '.');
    if (/^\d+(?:\.\d+)?$/.test(t) && i + 1 < raw.length) {
      var nx = raw[i + 1].replace(/\u0001/g, '.');
      if (PRODUCT_UNIT_ALIASES_[nx]) {
        tokens.push(_productNormNum_(t) + PRODUCT_UNIT_ALIASES_[nx]);
        i++;
        continue;
      }
    }
    var m = t.match(/^(\d+(?:\.\d+)?)([a-z]+)$/);
    if (m && PRODUCT_UNIT_ALIASES_[m[2]]) {
      tokens.push(_productNormNum_(m[1]) + PRODUCT_UNIT_ALIASES_[m[2]]);
      continue;
    }
    tokens.push(t);
  }
  var nums = [], packs = [], flavors = [], seen = {};
  tokens.forEach(function (tok) {
    if (/^\d/.test(tok)) nums.push(tok);
    if (PRODUCT_PACK_WORDS_[tok]) packs.push(tok);
    if (PRODUCT_FLAVOR_WORDS_[tok]) flavors.push(tok);
  });
  ['nums', 'packs', 'flavors'].forEach(function (k) {
    var arr = k === 'nums' ? nums : k === 'packs' ? packs : flavors;
    var out = [];
    arr.sort().forEach(function (v) { if (!seen[k + ':' + v]) { seen[k + ':' + v] = true; out.push(v); } });
    if (k === 'nums') nums = out; else if (k === 'packs') packs = out; else flavors = out;
  });
  return { key: tokens.join(' '), tokens: tokens, nums: nums, packs: packs, flavors: flavors };
}

function _diceTokens_(a, b) {
  if (!a.length || !b.length) return 0;
  var used = {};
  var inter = 0;
  for (var i = 0; i < a.length; i++) {
    for (var j = 0; j < b.length; j++) {
      if (!used[j] && a[i] === b[j]) { used[j] = true; inter++; break; }
    }
  }
  return (2 * inter) / (a.length + b.length);
}

function _diceBigrams_(a, b) {
  var sa = String(a || '').replace(/ /g, ''), sb = String(b || '').replace(/ /g, '');
  if (sa.length < 3 || sb.length < 3) return 0;
  var map = {};
  for (var i = 0; i < sa.length - 1; i++) {
    var g = sa.substr(i, 2);
    map[g] = (map[g] || 0) + 1;
  }
  var inter = 0;
  for (var j = 0; j < sb.length - 1; j++) {
    var h = sb.substr(j, 2);
    if (map[h]) { map[h]--; inter++; }
  }
  return (2 * inter) / ((sa.length - 1) + (sb.length - 1));
}

function _modifierState_(tokens, word) {
  for (var i = 0; i < tokens.length; i++) {
    if (tokens[i] !== word) continue;
    var prev = i > 0 ? tokens[i - 1] : '';
    if (prev === 'khong') return -1;
    if (prev === 'co') return 1;
    return 1;
  }
  return 0;
}

function _hasCommon_(a, b) {
  for (var i = 0; i < a.length; i++) if (b.indexOf(a[i]) >= 0) return true;
  return false;
}

/**
 * Điểm tương đồng tên sản phẩm (0..1). Trả 0 nếu có dấu hiệu chắc chắn là 2 sản phẩm khác nhau
 * (khác dung tích / khác số lượng / khác quy cách đóng gói / khác hương vị / có-không đường...).
 */
function productNameMatchScoreInfo_(a, b) {
  if (!a || !b || !a.key || !b.key) return 0;
  if (a.key === b.key) return 1;
  if (a.key.replace(/ /g, '') === b.key.replace(/ /g, '')) return 1;
  // Khác số / dung tích (330ml vs 455ml, gói 10 vs gói 20...) => không gộp
  if (a.nums.join(',') !== b.nums.join(',')) return 0;
  // Cùng có quy cách đóng gói nhưng khác nhau (lon vs chai) => không gộp
  if (a.packs.length && b.packs.length && !_hasCommon_(a.packs, b.packs)) return 0;
  // Cùng có hương vị / loại chính nhưng khác nhau (chanh vs dâu, bò vs heo) => không gộp
  if (a.flavors.length && b.flavors.length && !_hasCommon_(a.flavors, b.flavors)) return 0;
  // Có đường vs không đường, có gas vs không gas...
  for (var i = 0; i < PRODUCT_MODIFIER_WORDS_.length; i++) {
    var w = PRODUCT_MODIFIER_WORDS_[i];
    var sa = _modifierState_(a.tokens, w), sb = _modifierState_(b.tokens, w);
    if (sa !== 0 && sb !== 0 && sa !== sb) return 0;
  }
  var tokenDice = _diceTokens_(a.tokens, b.tokens);
  var bigramDice = _diceBigrams_(a.key, b.key);
  return Math.max(tokenDice, bigramDice);
}

function productNameMatchScore_(nameA, nameB) {
  return productNameMatchScoreInfo_(productNameInfo_(nameA), productNameInfo_(nameB));
}

/**
 * Tìm sản phẩm có sẵn có tên trùng / gần trùng nhất.
 * Bỏ qua sản phẩm ngừng kinh doanh nếu không truyền includeHidden.
 */
function findMatchingProductInfo_(name, products, opts) {
  opts = opts || {};
  var info = productNameInfo_(name);
  if (!info.key) return null;
  var threshold = opts.threshold !== undefined ? opts.threshold : PRODUCT_MATCH_THRESHOLD_;
  var list = products || [];
  var best = null, bestScore = 0, bestExact = false;
  // Quy cách đóng gói của tên mới: lấy từ tên, bổ sung từ ĐVT truyền vào (nếu có)
  var newPacks = info.packs.slice();
  var newUnitKey = normalizeText_(opts.unit || '');
  if (PRODUCT_PACK_WORDS_[newUnitKey] && newPacks.indexOf(newUnitKey) < 0 && !newPacks.length) newPacks.push(newUnitKey);
  for (var i = 0; i < list.length; i++) {
    var p = list[i];
    if (!p || !p.ten_sp) continue;
    if (!opts.includeHidden && p.trang_thai === 'NGUNG') continue;
    var pInfo = productNameInfo_(p.ten_sp);
    // Dùng thêm ĐVT của sản phẩm để phát hiện khác quy cách (lon vs chai, gói vs hộp...)
    var unitKey = normalizeText_(p.don_vi_tinh || '');
    var unitPack = PRODUCT_PACK_WORDS_[unitKey] ? unitKey : '';
    var pPacks = pInfo.packs.slice();
    if (unitPack && pPacks.indexOf(unitPack) < 0 && !pPacks.length) pPacks.push(unitPack);
    if (newPacks.length && pPacks.length && !_hasCommon_(newPacks, pPacks)) continue;
    var score = productNameMatchScoreInfo_(info, pInfo);
    if (score < threshold) continue;
    var exact = score >= 0.9999;
    if (score > bestScore + 0.0001 || (Math.abs(score - bestScore) <= 0.0001 && exact && !bestExact)) {
      best = p; bestScore = score; bestExact = exact;
    }
  }
  if (!best) return null;
  return { product: best, score: bestScore, info: info };
}

function findMatchingProduct_(name, products, opts) {
  var m = findMatchingProductInfo_(name, products, opts);
  return m ? m.product : null;
}

function escapeHtml_(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function sanitizeFileName_(name, fallback) {
  var s = String(name || fallback || 'file').trim();
  s = normalizeText_(s).replace(/[^a-z0-9._-]+/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '');
  return s || (fallback || 'file');
}

function unique_(arr) {
  var seen = {}, out = [];
  (arr || []).forEach(function (v) {
    var k = String(v);
    if (!seen[k]) { seen[k] = true; out.push(v); }
  });
  return out;
}

function sumBy_(rows, field) {
  var total = 0;
  (rows || []).forEach(function (r) { total += toNumber_(r[field]); });
  return total;
}

/* ------------------------------------------------------------------ */
/* Phân trang, sắp xếp                                                 */
/* ------------------------------------------------------------------ */

function paginate_(rows, params) {
  params = params || {};
  var pageSize = Math.min(Math.max(parseInt(params.pageSize, 10) || APP.PAGE_SIZE, 1), APP.MAX_PAGE_SIZE);
  var total = rows.length;
  var totalPages = Math.max(Math.ceil(total / pageSize), 1);
  var page = Math.min(Math.max(parseInt(params.page, 10) || 1, 1), totalPages);
  var start = (page - 1) * pageSize;
  return {
    items: rows.slice(start, start + pageSize),
    total: total,
    page: page,
    pageSize: pageSize,
    totalPages: totalPages
  };
}

function sortRows_(rows, field, dir) {
  if (!field) return rows;
  var sign = dir === 'desc' ? -1 : 1;
  return rows.slice().sort(function (a, b) {
    var va = a[field], vb = b[field];
    var na = toNumber_(va, null), nb = toNumber_(vb, null);
    if (na !== null && nb !== null && String(va).match(/^-?[\d.]+$/) && String(vb).match(/^-?[\d.]+$/)) {
      return (na - nb) * sign;
    }
    return String(va === undefined ? '' : va).localeCompare(String(vb === undefined ? '' : vb), 'vi') * sign;
  });
}

/* ------------------------------------------------------------------ */
/* Ngày dạng chuỗi dùng chung                                          */
/* ------------------------------------------------------------------ */

function compareDateDesc_(a, b) {
  var da = String(a.ngay_ban || a.ngay_nhap || a.ngay_lap || a.thoi_gian || a.ngay || '');
  var db = String(b.ngay_ban || b.ngay_nhap || b.ngay_lap || b.thoi_gian || b.ngay || '');
  if (da === db) return String(b.ma_hoa_don || b.ma_phieu || b.ma_ls || '').localeCompare(String(a.ma_hoa_don || a.ma_phieu || a.ma_ls || ''));
  return db.localeCompare(da);
}

/* ------------------------------------------------------------------ */
/* CSV                                                                 */
/* ------------------------------------------------------------------ */

function csvCell_(value) {
  var s = String(value === null || value === undefined ? '' : value);
  if (/[";\n\r]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
  return s;
}

function rowsToCsv_(headers, rows) {
  var lines = [];
  lines.push(headers.map(function (h) { return csvCell_(h.label); }).join(';'));
  rows.forEach(function (row) {
    lines.push(headers.map(function (h) {
      var v = row[h.key];
      if (h.type === 'money' || h.type === 'number') return v === '' || v === null || v === undefined ? '' : String(v).replace(/\./g, ',');
      return csvCell_(v);
    }).join(';'));
  });
  return '\ufeff' + lines.join('\r\n');
}

/* ------------------------------------------------------------------ */
/* Khác                                                                */
/* ------------------------------------------------------------------ */

function slug_(text) {
  return normalizeText_(text).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

function deepClone_(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function pick_(obj, keys) {
  var out = {};
  (keys || []).forEach(function (k) { if (obj && obj[k] !== undefined) out[k] = obj[k]; });
  return out;
}

function isBlank_(v) {
  return v === null || v === undefined || String(v).trim() === '';
}
