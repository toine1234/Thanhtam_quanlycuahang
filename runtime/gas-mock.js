/**
 * PINK MART – Local runtime
 *
 * Chạy CHÍNH MÃ NGUỒN Apps Script (src/*.gs) trong một sandbox Node với
 * mô phỏng SpreadsheetApp / DriveApp / Utilities / XmlService ...
 * Dữ liệu lưu vào local-dev/data/db.json, file PDF lưu trong cùng file.
 *
 * Mục đích: kiểm thử toàn bộ nghiệp vụ và xem trước giao diện mà không cần
 * tài khoản Google. Khi triển khai thật, cùng mã nguồn đó chạy trên Apps Script.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const zlib = require('zlib');
const crypto = require('crypto');

/* ================================================================== */
/* Tiện ích chung                                                      */
/* ================================================================== */

function stripDiacritics(s) {
  return String(s)
    .replace(/đ/g, 'd').replace(/Đ/g, 'D')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

function asciiSafe(s) {
  return stripDiacritics(String(s)).replace(/[^\x20-\x7E\n]/g, '?');
}

function escapeHtmlText(html) {
  return String(html)
    .replace(/<head[\s\S]*?<\/head>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|h1|h2|h3|li|table)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ')
    .split('\n')
    .map(l => l.trim())
    .filter(l => l.length > 0)
    .join('\n');
}

function pad(n, w) {
  let s = String(n);
  while (s.length < w) s = '0' + s;
  return s;
}

/* ================================================================== */
/* PDF tối giản (để xem & trích xuất text trong môi trường local)      */
/* ================================================================== */

function makeSimplePdf(lines) {
  const pageHeight = 842;
  const content = ['BT', '/F1 10 Tf', '12 TL', '40 800 Td'];
  const safeLines = (lines || []).slice(0, 200);
  safeLines.forEach(line => {
    content.push('(' + asciiSafe(line).replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)') + ') Tj');
    content.push('T*');
  });
  content.push('ET');
  const stream = content.join('\n');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 ' + pageHeight + '] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    '<< /Length ' + Buffer.byteLength(stream, 'latin1') + ' >>\nstream\n' + stream + '\nendstream',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = [];
  objects.forEach((obj, i) => {
    offsets.push(Buffer.byteLength(pdf, 'latin1'));
    pdf += (i + 1) + ' 0 obj\n' + obj + '\nendobj\n';
  });
  const xref = Buffer.byteLength(pdf, 'latin1');
  pdf += 'xref\n0 ' + (objects.length + 1) + '\n0000000000 65535 f \n';
  offsets.forEach(o => { pdf += String(o).padStart(10, '0') + ' 00000 n \n'; });
  pdf += 'trailer\n<< /Size ' + (objects.length + 1) + ' /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF';
  return Buffer.from(pdf, 'latin1');
}

function decodePdfString(raw) {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (c === '\\') {
      const n = raw[++i];
      if (n === 'n') out += '\n';
      else if (n === 'r') out += '\r';
      else if (n === 't') out += '\t';
      else if (n === 'b') out += '\b';
      else if (n === 'f') out += '\f';
      else if (n === '(' || n === ')' || n === '\\') out += n;
      else if (/[0-7]/.test(n)) {
        let oct = n;
        for (let k = 0; k < 2 && /[0-7]/.test(raw[i + 1] || ''); k++) oct += raw[++i];
        out += String.fromCharCode(parseInt(oct, 8));
      } else out += n;
    } else {
      out += c;
    }
  }
  return out;
}

function extractPdfText(buffer) {
  if (!buffer || !buffer.length) return '';
  const latin = buffer.toString('latin1');
  const chunks = [];
  const re = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
  let m;
  while ((m = re.exec(latin)) !== null) {
    const dictStart = latin.lastIndexOf('<<', m.index);
    const dict = dictStart >= 0 ? latin.slice(dictStart, m.index) : '';
    let data = Buffer.from(m[1], 'latin1');
    if (/FlateDecode/.test(dict)) {
      try { data = zlib.inflateSync(data); } catch (e) { continue; }
    }
    const content = data.toString('latin1');
    const tjRe = /\((?:\\.|[^\\()])*\)\s*Tj|\[(?:[^\]]*)\]\s*TJ/g;
    let tm;
    while ((tm = tjRe.exec(content)) !== null) {
      const token = tm[0];
      if (/TJ$/.test(token)) {
        const arr = token.match(/\((?:\\.|[^\\()])*\)/g) || [];
        chunks.push(arr.map(s => decodePdfString(s.slice(1, -1))).join(''));
      } else {
        chunks.push(decodePdfString(token.replace(/\s*Tj$/, '').slice(1, -1)));
      }
    }
    if (/\bT\*\b|\bTd\b|\bTD\b/.test(content)) chunks.push('\n');
  }
  return chunks.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/* ================================================================== */
/* XML parser tối giản (thay XmlService)                               */
/* ================================================================== */

class XmlElement {
  constructor(name) {
    this.name = name;
    this.children = [];
    this.ownText = '';
    this.attributes = {};
  }
  getName() { return this.name; }
  getChildren() { return this.children; }
  getText() {
    return this.ownText + this.children.map(c => c.getText()).join('');
  }
  getAttribute(name) { return this.attributes[name] || null; }
  getChild(name) {
    for (const c of this.children) if (c.name === name) return c;
    return null;
  }
}

function decodeXmlEntities(text) {
  return String(text)
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d)))
    .replace(/&amp;/g, '&');
}

function parseXml(text) {
  const src = String(text || '');
  const root = new XmlElement('#document');
  const stack = [root];
  let i = 0;
  while (i < src.length) {
    const lt = src.indexOf('<', i);
    if (lt < 0) {
      stack[stack.length - 1].ownText += decodeXmlEntities(src.slice(i));
      break;
    }
    if (lt > i) stack[stack.length - 1].ownText += decodeXmlEntities(src.slice(i, lt));
    if (src.startsWith('<!--', lt)) {
      const end = src.indexOf('-->', lt + 4);
      i = end < 0 ? src.length : end + 3;
      continue;
    }
    if (src.startsWith('<![CDATA[', lt)) {
      const end = src.indexOf(']]>', lt + 9);
      stack[stack.length - 1].ownText += src.slice(lt + 9, end < 0 ? src.length : end);
      i = end < 0 ? src.length : end + 3;
      continue;
    }
    if (src.startsWith('<?', lt)) {
      const end = src.indexOf('?>', lt + 2);
      i = end < 0 ? src.length : end + 2;
      continue;
    }
    if (src.startsWith('<!', lt)) {
      const end = src.indexOf('>', lt + 2);
      i = end < 0 ? src.length : end + 1;
      continue;
    }
    const gt = src.indexOf('>', lt + 1);
    if (gt < 0) break;
    let tag = src.slice(lt + 1, gt).trim();
    const closing = tag.startsWith('/');
    if (closing) tag = tag.slice(1).trim();
    const selfClosing = tag.endsWith('/');
    if (selfClosing) tag = tag.slice(0, -1).trim();
    const space = tag.search(/\s/);
    let name = space < 0 ? tag : tag.slice(0, space);
    name = name.replace(/^[^:]+:/, '');
    const attrsText = space < 0 ? '' : tag.slice(space);
    if (closing) {
      if (stack.length <= 1) throw new Error('XML không hợp lệ: thẻ đóng thừa </' + name + '>');
      stack.pop();
      i = gt + 1;
      continue;
    }
    const el = new XmlElement(name);
    const attrRe = /([\w:.-]+)\s*=\s*("([^"]*)"|'([^']*)')/g;
    let am;
    while ((am = attrRe.exec(attrsText)) !== null) {
      el.attributes[am[1]] = decodeXmlEntities(am[3] !== undefined ? am[3] : am[4]);
    }
    stack[stack.length - 1].children.push(el);
    if (!selfClosing) stack.push(el);
    i = gt + 1;
  }
  if (stack.length > 1) throw new Error('XML không hợp lệ: thẻ <' + stack[stack.length - 1].name + '> chưa được đóng');
  return root;
}

/* ================================================================== */
/* Fake Google objects                                                 */
/* ================================================================== */

class FakeBlob {
  constructor(bytes, mimeType, name) {
    this.bytes = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes || []);
    this.mimeType = mimeType || 'application/octet-stream';
    this.name = name || '';
    this.ocrText = '';
  }
  getBytes() { return Array.from(this.bytes); }
  getDataAsString() { return this.bytes.toString('utf8'); }
  getMimeType() { return this.mimeType; }
  getName() { return this.name; }
  setName(name) { this.name = name; return this; }
  setContentType(type) { this.mimeType = type; return this; }
  getAs(mime) {
    if (mime === 'application/pdf' || mime === 'application/pdf') {
      if (this.mimeType === 'application/pdf') return this;
      const text = this.ocrText || escapeHtmlText(this.getDataAsString());
      const blob = new FakeBlob(makeSimplePdf(text.split('\n')), 'application/pdf', (this.name || 'file').replace(/\.html?$/i, '') + '.pdf');
      blob.ocrText = text;
      return blob;
    }
    if (mime === 'text/plain') {
      return new FakeBlob(Buffer.from(this.ocrText || this.getDataAsString(), 'utf8'), 'text/plain', (this.name || 'file') + '.txt');
    }
    return this;
  }
}

class FakeRange {
  constructor(sheet, row, col, numRows, numCols) {
    this.sheet = sheet;
    this.row = row;
    this.col = col;
    this.numRows = Math.max(numRows || 1, 1);
    this.numCols = Math.max(numCols || 1, 1);
  }
  getRow() { return this.row; }
  getColumn() { return this.col; }
  getNumRows() { return this.numRows; }
  getNumColumns() { return this.numCols; }
  getValues() {
    const out = [];
    for (let r = 0; r < this.numRows; r++) {
      const row = [];
      for (let c = 0; c < this.numCols; c++) {
        row.push(this.sheet._get(this.row + r, this.col + c));
      }
      out.push(row);
    }
    return out;
  }
  getValue() { return this.sheet._get(this.row, this.col); }
  setValues(values) {
    if (!Array.isArray(values)) throw new Error('setValues: cần mảng 2 chiều');
    values.forEach((row, r) => {
      row.forEach((v, c) => {
        this.sheet._set(this.row + r, this.col + c, v);
      });
    });
    return this;
  }
  setValue(value) { this.sheet._set(this.row, this.col, value); return this; }
  setNumberFormat() { return this; }
  setFontWeight() { return this; }
  setFontColor() { return this; }
  setBackground() { return this; }
  setHorizontalAlignment() { return this; }
  setVerticalAlignment() { return this; }
  setWrap() { return this; }
  clearContent() {
    for (let r = 0; r < this.numRows; r++) {
      for (let c = 0; c < this.numCols; c++) this.sheet._set(this.row + r, this.col + c, '');
    }
    return this;
  }
}

class FakeSheet {
  constructor(store, ssId, name) {
    this.store = store;
    this.ssId = ssId;
    this.name = name;
  }
  _data() {
    const ss = this.store.data.spreadsheets[this.ssId];
    let sh = ss.sheets.find(s => s.name === this.name);
    if (!sh) { sh = { name: this.name, values: [] }; ss.sheets.push(sh); }
    return sh;
  }
  _get(row, col) {
    const values = this._data().values;
    const r = row - 1, c = col - 1;
    if (r < 0 || c < 0 || r >= values.length) return '';
    const v = values[r][c];
    return v === undefined || v === null ? '' : v;
  }
  _set(row, col, value) {
    const sh = this._data();
    const r = row - 1, c = col - 1;
    while (sh.values.length <= r) sh.values.push([]);
    while (sh.values[r].length <= c) sh.values[r].push('');
    sh.values[r][c] = value;
  }
  getName() { return this.name; }
  setName(name) {
    const old = this.name;
    this.name = name;
    const ss = this.store.data.spreadsheets[this.ssId];
    const sh = ss.sheets.find(s => s.name === old);
    if (sh) sh.name = name;
    return this;
  }
  getDataRange() {
    const values = this._data().values;
    return new FakeRange(this, 1, 1, Math.max(values.length, 1), Math.max(this.getLastColumn(), 1));
  }
  getRange(row, col, numRows, numCols) {
    return new FakeRange(this, row, col, numRows, numCols);
  }
  getLastRow() {
    const values = this._data().values;
    let last = 0;
    values.forEach((row, i) => {
      if (row.some(v => v !== '' && v !== null && v !== undefined)) last = i + 1;
    });
    return last;
  }
  getLastColumn() {
    const values = this._data().values;
    let max = 0;
    values.forEach(row => {
      for (let c = row.length - 1; c >= 0; c--) {
        if (row[c] !== '' && row[c] !== null && row[c] !== undefined) { max = Math.max(max, c + 1); break; }
      }
    });
    return max;
  }
  getMaxRows() { return Math.max(this._data().values.length + 100, 1000); }
  getMaxColumns() { return Math.max(this.getLastColumn() + 5, 30); }
  appendRow(values) {
    const sh = this._data();
    sh.values.push((values || []).slice());
    return this;
  }
  deleteRow(row) {
    const sh = this._data();
    sh.values.splice(row - 1, 1);
    return this;
  }
  clear() { this._data().values = []; return this; }
  setFrozenRows(n) { this._data().frozenRows = n; return this; }
  setTabColor() { return this; }
  setRowHeight() { return this; }
  autoResizeColumn() { return this; }
  autoResizeColumns() { return this; }
  getSheetId() {
    const ss = this.store.data.spreadsheets[this.ssId];
    return ss.sheets.findIndex(s => s.name === this.name);
  }
}

class FakeSpreadsheet {
  constructor(store, id) {
    this.store = store;
    this.id = id;
  }
  _data() { return this.store.data.spreadsheets[this.id]; }
  getId() { return this.id; }
  getName() { return this._data().name; }
  getUrl() { return 'https://docs.google.com/spreadsheets/d/' + this.id + '/edit'; }
  getSheetByName(name) {
    const found = this._data().sheets.find(s => s.name === name);
    return found ? new FakeSheet(this.store, this.id, name) : null;
  }
  insertSheet(name) {
    const data = this._data();
    if (!data.sheets.find(s => s.name === name)) data.sheets.push({ name, values: [] });
    return new FakeSheet(this.store, this.id, name);
  }
  deleteSheet(sheet) {
    const data = this._data();
    data.sheets = data.sheets.filter(s => s.name !== sheet.getName());
    return this;
  }
  getSheets() {
    return this._data().sheets.map(s => new FakeSheet(this.store, this.id, s.name));
  }
  setSpreadsheetLocale() { return this; }
  setSpreadsheetTimeZone() { return this; }
}

class FakeFile {
  constructor(store, id) {
    this.store = store;
    this.id = id;
  }
  _data() { return this.store.data.files[this.id]; }
  getId() { return this.id; }
  getName() { return this._data().name; }
  getMimeType() { return this._data().mimeType; }
  getSize() { return Buffer.from(this._data().content || '', 'base64').length; }
  getUrl() { return 'https://drive.google.com/file/d/' + this.id + '/view'; }
  getDateCreated() { return new Date(this._data().createdAt || Date.now()); }
  getBlob() {
    const d = this._data();
    const blob = new FakeBlob(Buffer.from(d.content || '', 'base64'), d.mimeType, d.name);
    if (d.text) blob.ocrText = d.text;
    return blob;
  }
  getAs(mime) {
    const blob = this.getBlob();
    if (mime === 'text/plain' && this._data().text) {
      return new FakeBlob(Buffer.from(this._data().text, 'utf8'), 'text/plain', this.getName() + '.txt');
    }
    return blob.getAs(mime);
  }
  setTrashed(value) {
    this._data().trashed = !!value;
    return this;
  }
  isTrashed() { return !!this._data().trashed; }
  setSharing() { return this; }
  getParents() {
    const d = this._data();
    const p = d.folderId && this.store.data.folders[d.folderId]
      ? [new FakeFolder(this.store, d.folderId)] : [];
    return iterator_(p);
  }
  moveTo(folder) { this._data().folderId = folder.getId(); return this; }
  makeCopy(name, folder) {
    const d = this._data();
    const copy = this.store.newFile({
      name: name || (d.name + ' (copy)'),
      mimeType: d.mimeType,
      content: d.content,
      text: d.text,
      folderId: folder ? folder.getId() : d.folderId
    });
    return new FakeFile(this.store, copy.id);
  }
}

class FakeFolder {
  constructor(store, id) {
    this.store = store;
    this.id = id;
  }
  getId() { return this.id; }
  getName() { return this.store.data.folders[this.id].name; }
  getUrl() { return 'https://drive.google.com/drive/folders/' + this.id; }
  createFile(blobOrName, content, mimeType) {
    let blob;
    if (typeof blobOrName === 'string') {
      blob = new FakeBlob(Buffer.from(content || '', 'utf8'), mimeType || 'text/plain', blobOrName);
    } else {
      blob = blobOrName;
    }
    const rec = this.store.newFile({
      name: blob.getName() || 'Untitled',
      mimeType: blob.getMimeType(),
      content: Buffer.from(blob.getBytes()).toString('base64'),
      text: blob.ocrText || '',
      folderId: this.id
    });
    return new FakeFile(this.store, rec.id);
  }
  createFolder(name) {
    const rec = this.store.newFolder(name, this.id);
    return new FakeFolder(this.store, rec.id);
  }
  getFoldersByName(name) {
    const list = Object.values(this.store.data.folders)
      .filter(f => f.parentId === this.id && f.name === name)
      .map(f => new FakeFolder(this.store, f.id));
    return iterator_(list);
  }
  getFilesByName(name) {
    const list = Object.values(this.store.data.files)
      .filter(f => f.folderId === this.id && !f.trashed && f.name === name)
      .map(f => new FakeFile(this.store, f.id));
    return iterator_(list);
  }
  getFiles() {
    const list = Object.values(this.store.data.files)
      .filter(f => f.folderId === this.id && !f.trashed)
      .map(f => new FakeFile(this.store, f.id));
    return iterator_(list);
  }
}

function iterator_(list) {
  let i = 0;
  return {
    hasNext() { return i < list.length; },
    next() { return list[i++]; }
  };
}

/* ================================================================== */
/* Store                                                               */
/* ================================================================== */

class Store {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.dbPath = path.join(dataDir, 'db.json');
    this.propsPath = path.join(dataDir, 'props.json');
    this.mailLog = [];
    fs.mkdirSync(dataDir, { recursive: true });
    if (fs.existsSync(this.dbPath)) {
      this.data = JSON.parse(fs.readFileSync(this.dbPath, 'utf8'));
    } else {
      this.data = { spreadsheets: {}, activeId: null, files: {}, folders: {}, seq: 1, createdAt: new Date().toISOString() };
    }
    this.props = fs.existsSync(this.propsPath) ? JSON.parse(fs.readFileSync(this.propsPath, 'utf8')) : {};
    if (!this.data.spreadsheets) this.data.spreadsheets = {};
    if (!this.data.files) this.data.files = {};
    if (!this.data.folders) this.data.folders = {};
    if (!this.data.seq) this.data.seq = 1;
  }
  nextId(prefix) {
    const n = this.data.seq++;
    return prefix + '_' + n;
  }
  newSpreadsheet(name) {
    const id = this.nextId('ss');
    this.data.spreadsheets[id] = { id, name, sheets: [{ name: 'Sheet1', values: [] }] };
    this.data.activeId = id;
    return this.data.spreadsheets[id];
  }
  newFile({ name, mimeType, content, text, folderId }) {
    const id = this.nextId('file');
    this.data.files[id] = {
      id, name, mimeType: mimeType || 'application/octet-stream',
      content: content || '', text: text || '',
      folderId: folderId || null, trashed: false,
      createdAt: new Date().toISOString()
    };
    return this.data.files[id];
  }
  newFolder(name, parentId) {
    const id = this.nextId('fld');
    this.data.folders[id] = { id, name, parentId: parentId || null };
    return this.data.folders[id];
  }
  save() {
    fs.writeFileSync(this.dbPath, JSON.stringify(this.data));
    fs.writeFileSync(this.propsPath, JSON.stringify(this.props, null, 2));
  }
  reset() {
    if (fs.existsSync(this.dbPath)) fs.unlinkSync(this.dbPath);
    if (fs.existsSync(this.propsPath)) fs.unlinkSync(this.propsPath);
    this.data = { spreadsheets: {}, activeId: null, files: {}, folders: {}, seq: 1, createdAt: new Date().toISOString() };
    this.props = {};
  }
}

/* ================================================================== */
/* Runtime                                                             */
/* ================================================================== */

class PinkMartRuntime {
  constructor(options) {
    options = options || {};
    this.dataDir = options.dataDir || path.join(__dirname, 'data');
    this.email = options.email || 'owner@pinkmart.vn';
    this.appDir = options.appDir || path.join(__dirname, '..', 'app');
    this.uiDir = options.uiDir || path.join(this.appDir, 'ui');
    this.store = options.store || new Store(this.dataDir);
    this.context = this._createContext();
    this._loadScripts();
    this.api = this.context.api;
  }

  _createContext() {
    const store = this.store;
    const self = this;

    const Utilities = {
      formatDate(date, tz, pattern) {
        const d = date && typeof date.getTime === 'function' ? date : new Date(date);
        const parts = {};
        const fmt = new Intl.DateTimeFormat('en-GB', {
          timeZone: tz || 'Asia/Ho_Chi_Minh',
          year: 'numeric', month: '2-digit', day: '2-digit',
          hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
        });
        fmt.formatToParts(d).forEach(p => { parts[p.type] = p.value; });
        if (parts.hour === '24') parts.hour = '00';
        return String(pattern)
          .replace(/yyyy/g, parts.year)
          .replace(/MM/g, parts.month)
          .replace(/dd/g, parts.day)
          .replace(/HH/g, parts.hour)
          .replace(/mm/g, parts.minute)
          .replace(/ss/g, parts.second);
      },
      newBlob(data, mimeType, name) {
        if (Array.isArray(data)) return new FakeBlob(Buffer.from(data), mimeType, name);
        if (Buffer.isBuffer(data)) return new FakeBlob(data, mimeType, name);
        return new FakeBlob(Buffer.from(String(data), 'utf8'), mimeType, name);
      },
      base64Encode(data) {
        if (Array.isArray(data)) return Buffer.from(data).toString('base64');
        if (Buffer.isBuffer(data)) return data.toString('base64');
        return Buffer.from(String(data), 'utf8').toString('base64');
      },
      base64Decode(str) {
        return Array.from(Buffer.from(String(str), 'base64'));
      },
      getUuid() { return crypto.randomUUID(); },
      sleep() { /* no-op */ },
      computeDigest() { return [0]; },
      digest: Buffer.alloc(16)
    };

    const SpreadsheetApp = {
      create(name) {
        const ss = store.newSpreadsheet(name || 'Untitled');
        return new FakeSpreadsheet(store, ss.id);
      },
      openById(id) {
        if (!store.data.spreadsheets[id]) throw new Error('Spreadsheet not found: ' + id);
        return new FakeSpreadsheet(store, id);
      },
      getActiveSpreadsheet() {
        if (!store.data.activeId) return null;
        return new FakeSpreadsheet(store, store.data.activeId);
      },
      flush() { store.save(); }
    };

    const DriveApp = {
      Access: { PRIVATE: 'PRIVATE', ANYONE: 'ANYONE', ANYONE_WITH_LINK: 'ANYONE_WITH_LINK' },
      Permission: { NONE: 'NONE', VIEW: 'VIEW', EDIT: 'EDIT' },
      createFolder(name) {
        const f = store.newFolder(name, null);
        return new FakeFolder(store, f.id);
      },
      getFolderById(id) {
        if (!store.data.folders[id]) throw new Error('Folder not found: ' + id);
        return new FakeFolder(store, id);
      },
      getFileById(id) {
        if (store.data.files[id]) return new FakeFile(store, id);
        const ss = store.data.spreadsheets[id];
        if (ss) {
          // Trong Google Drive, Google Sheets cũng là một file (để makeCopy / sao lưu).
          if (!store.data.files[id]) {
            store.data.files[id] = {
              id, name: ss.name, mimeType: 'application/vnd.google-apps.spreadsheet',
              content: '', text: '', folderId: null, trashed: false,
              createdAt: new Date().toISOString()
            };
          }
          return new FakeFile(store, id);
        }
        throw new Error('File not found: ' + id);
      },
      getFoldersByName(name) {
        const list = Object.values(store.data.folders)
          .filter(f => !f.parentId && f.name === name)
          .map(f => new FakeFolder(store, f.id));
        return iterator_(list);
      }
    };

    const PropertiesService = {
      getScriptProperties() {
        return {
          getProperty(key) { return store.props[key] === undefined ? null : store.props[key]; },
          setProperty(key, value) { store.props[key] = String(value); return this; },
          deleteProperty(key) { delete store.props[key]; return this; },
          getProperties() { return Object.assign({}, store.props); }
        };
      }
    };

    const __scriptCache = {};
    const CacheService = {
      getScriptCache() {
        return {
          get(key) { return Object.prototype.hasOwnProperty.call(__scriptCache, key) ? __scriptCache[key] : null; },
          put(key, value, _sec) { __scriptCache[String(key)] = String(value); },
          remove(key) { delete __scriptCache[String(key)]; },
          removeAll(keys) { (keys || []).forEach(k => { delete __scriptCache[String(k)]; }); }
        };
      }
    };

    const LockService = {
      getScriptLock() {
        return { tryLock() { return true; }, waitLock() { return true; }, releaseLock() {} };
      }
    };

    const Session = {
      getActiveUser() { return { getEmail() { return self.email; } }; },
      // Người triển khai (deployer) – cố định, khác với người đang đăng nhập (self.email).
      getEffectiveUser() { return { getEmail() { return 'owner@pinkmart.vn'; } }; },
      getScriptTimeZone() { return 'Asia/Ho_Chi_Minh'; }
    };

    const ScriptApp = {
      getProjectTriggers() { return []; },
      deleteTrigger() { return true; },
      getService() { return { getUrl() { return 'http://localhost:8787'; } }; },
      getOAuthToken() { return 'mock-token'; },
      newTrigger() {
        const builder = {
          timeBased() { return builder; },
          everyDays() { return builder; },
          atHour() { return builder; },
          create() { return { getUniqueId() { return 'trigger_mock'; } }; }
        };
        return builder;
      }
    };

    const MailApp = {
      sendEmail(to, subject, body) {
        store.mailLog.push({ to, subject, body, at: new Date().toISOString() });
        return true;
      }
    };

    const Drive = {
      Files: {
        insert(resource, blob, options) {
          const text = (blob && blob.ocrText) ? blob.ocrText : extractPdfText(blob ? blob.bytes : Buffer.alloc(0));
          const rec = store.newFile({
            name: resource.title || 'OCR document',
            mimeType: 'application/vnd.google-apps.document',
            content: '',
            text: text,
            folderId: null
          });
          return { id: rec.id, title: rec.name };
        },
        update(resource, fileId, _media, options) {
          const rec = store.data.files[fileId];
          if (!rec) throw new Error('File not found: ' + fileId);
          const opts = options || {};
          const dest = opts.addParents || (resource && resource.parents && resource.parents[0] && resource.parents[0].id);
          if (dest) {
            if (!store.data.folders[dest]) throw new Error('Folder not found: ' + dest);
            rec.folderId = dest;
            store.save();
          }
          return { id: fileId };
        },
        copy() { throw new Error('Drive.Files.copy chưa hỗ trợ trong local runtime'); },
        create() { throw new Error('Drive.Files.create chưa hỗ trợ trong local runtime'); }
      }
    };

    const UrlFetchApp = {
      fetch(url, options) {
        const s = String(url || '');
        const exp = s.match(/^https:\/\/www\.googleapis\.com\/drive\/v3\/files\/([^\/?]+)\/export\?mimeType=([^&]+)/);
        if (exp) {
          const rec = store.data.files[decodeURIComponent(exp[1])];
          if (!rec) {
            return { getResponseCode() { return 404; }, getContentText() { return 'File not found'; }, getHeaders() { return {}; } };
          }
          const mime = decodeURIComponent(exp[2]);
          const text = mime === 'text/plain' ? (rec.text || '') : '';
          return { getResponseCode() { return 200; }, getContentText() { return text; }, getHeaders() { return {}; } };
        }
        const err = new Error('UrlFetchApp không khả dụng trong local runtime');
        err.mockUnsupported = true;
        throw err;
      }
    };

    const XmlService = {
      parse(text) {
        const root = parseXml(text);
        return { getRootElement() { return root; } };
      }
    };

    const HtmlService = {
      createHtmlOutputFromFile(name) {
        const clean = String(name || '').replace(/^ui\//, '');
        const file = path.join(self.uiDir, clean + '.html');
        return { getContent() { return fs.readFileSync(file, 'utf8'); } };
      }
    };

    const Logger = { log() {} };
    const consoleMock = { log() {}, error() {}, warn() {}, info() {} };

    const sandbox = {
      SpreadsheetApp, DriveApp, PropertiesService, CacheService, LockService, Session, ScriptApp,
      MailApp, Drive, UrlFetchApp, XmlService, HtmlService, Utilities, Logger, console: consoleMock,
      JSON, Math, Date, RegExp, String, Number, Array, Object, Boolean, parseInt, parseFloat,
      isNaN, isFinite, encodeURIComponent, decodeURIComponent, Error, Intl
    };
    sandbox.globalThis = sandbox;
    return vm.createContext(sandbox);
  }

  _loadScripts() {
    const srcDir = this.appDir;
    const files = fs.readdirSync(srcDir)
      .filter(f => /\.gs$/.test(f))
      .sort();
    for (const file of files) {
      const code = fs.readFileSync(path.join(srcDir, file), 'utf8');
      try {
        vm.runInContext(code, this.context, { filename: file });
      } catch (e) {
        throw new Error('Không nạp được ' + file + ': ' + e.message);
      }
    }
  }

  call(action, payload) {
    const result = this.api(action, payload || {});
    this.store.save();
    return result;
  }

  isConfigured() {
    return !!this.store.props.PINKMART_SHEET_ID;
  }

  initialize(options) {
    const res = this.call('setup.initialize', Object.assign({ withDemo: true }, options || {}));
    this.store.save();
    return res;
  }

  reset() {
    this.store.reset();
    // Xóa cache trong bộ nhớ của sandbox (__rowsCache / __settingsCache) để lần khởi tạo lại
    // đọc đúng dữ liệu trống thay vì cache cũ của phiên trước.
    try { vm.runInContext('__rowsCache = {}; __settingsCache = null;', this.context); } catch (e) { /* bỏ qua */ }
    this.store.save();
  }

  getFileRecord(id) { return this.store.data.files[id] || null; }

  getFileBuffer(id) {
    const rec = this.store.data.files[id];
    if (!rec) return null;
    return Buffer.from(rec.content || '', 'base64');
  }

  getStats() {
    const db = this.store.data;
    const ssId = this.store.props.PINKMART_SHEET_ID;
    const counts = {};
    if (ssId && db.spreadsheets[ssId]) {
      db.spreadsheets[ssId].sheets.forEach(s => {
        counts[s.name] = Math.max(s.values.length - 1, 0);
      });
    }
    return {
      configured: this.isConfigured(),
      spreadsheetId: ssId || null,
      files: Object.keys(db.files).length,
      folders: Object.keys(db.folders).length,
      rows: counts,
      email: this.email
    };
  }
}

module.exports = { PinkMartRuntime, makeSimplePdf, extractPdfText, parseXml };
