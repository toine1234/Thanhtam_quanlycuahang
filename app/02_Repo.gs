/**
 * Lớp truy cập dữ liệu (repository) trên Google Sheets.
 *
 * Nguyên tắc:
 *  - Mọi thao tác ghi đều đi qua khóa (LockService) để tránh ghi đè.
 *  - Cập nhật chỉ ghi các trường được thay đổi, không ghi đè cả dòng.
 *  - Mọi thay đổi tồn kho đều ghi LICH_SU_KHO.
 *  - Dữ liệu đọc được chuẩn hóa (ngày -> chuỗi ISO) để tránh lệch múi giờ.
 */

var __rowsCache = {};
var __settingsCache = null;

/* ------------------------------------------------------------------ */
/* Kết nối                                                             */
/* ------------------------------------------------------------------ */

function db_() {
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty(APP.PROP.SHEET_ID);
  if (id) {
    try {
      return SpreadsheetApp.openById(id);
    } catch (e) {
      throw appError_('SHEET_NOT_FOUND',
        'Không mở được Google Sheets dữ liệu. Kiểm tra quyền truy cập hoặc chạy lại khởi tạo.', String(e));
    }
  }
  var active = null;
  try { active = SpreadsheetApp.getActiveSpreadsheet(); } catch (e) { active = null; }
  if (active) return active;
  throw appError_('SETUP_REQUIRED', 'Hệ thống chưa được khởi tạo. Hãy bấm "Khởi tạo hệ thống" để tạo Google Sheets và thư mục Drive.');
}

function isConfigured_() {
  var props = PropertiesService.getScriptProperties();
  if (!props.getProperty(APP.PROP.SHEET_ID)) return false;
  try {
    var ss = SpreadsheetApp.openById(props.getProperty(APP.PROP.SHEET_ID));
    return !!ss.getSheetByName('CAI_DAT');
  } catch (e) {
    return false;
  }
}

function getSheet_(name) {
  var def = APP.SHEETS[name];
  if (!def) throw appError_('UNKNOWN_SHEET', 'Sheet không tồn tại trong cấu hình: ' + name);
  var ss = db_();
  var sh = ss.getSheetByName(name);
  if (!sh) throw appError_('SHEET_MISSING', 'Thiếu sheet "' + name + '". Hãy chạy khởi tạo lại hệ thống.');
  return sh;
}

/* ------------------------------------------------------------------ */
/* Đọc                                                                 */
/* ------------------------------------------------------------------ */

function normalizeCell_(value) {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) {
    if (isNaN(value.getTime())) return '';
    var hh = Number(fmtDate_(value, 'HH'));
    var mm = Number(fmtDate_(value, 'mm'));
    var ss = Number(fmtDate_(value, 'ss'));
    if (hh === 0 && mm === 0 && ss === 0) return fmtDate_(value, 'yyyy-MM-dd');
    return fmtDate_(value, 'yyyy-MM-dd HH:mm:ss');
  }
  if (typeof value === 'string') return value.trim();
  return value;
}

function readRows_(name) {
  if (__rowsCache[name]) return __rowsCache[name].slice();
  var sh = getSheet_(name);
  var values = sh.getDataRange().getValues();
  if (!values || values.length < 2) { __rowsCache[name] = []; return []; }
  var headers = values[0].map(function (h) { return String(h).trim(); });
  var rows = [];
  for (var i = 1; i < values.length; i++) {
    var raw = values[i];
    var empty = true;
    for (var k = 0; k < raw.length; k++) {
      if (raw[k] !== '' && raw[k] !== null && raw[k] !== undefined) { empty = false; break; }
    }
    if (empty) continue;
    var obj = { _row: i + 1 };
    for (var j = 0; j < headers.length; j++) {
      if (!headers[j]) continue;
      obj[headers[j]] = normalizeCell_(raw[j]);
    }
    rows.push(obj);
  }
  __rowsCache[name] = rows;
  return rows.slice();
}

function invalidateCache_(name) {
  if (name) delete __rowsCache[name];
  else __rowsCache = {};
  // Xóa cache đệm (CacheService) để lần đọc sau lấy dữ liệu mới.
  try {
    var cache = CacheService.getScriptCache();
    if (name) {
      cache.remove('rc_' + name);
      // các gói tổng hợp phụ thuộc dữ liệu
      cache.removeAll(['bootstrap_v1', 'bootstrap_v1_ADMIN', 'bootstrap_v1_STAFF', 'bootstrap_v1_NONE', 'counts_v1']);
    } else {
      cache.removeAll(['bootstrap_v1', 'bootstrap_v1_ADMIN', 'bootstrap_v1_STAFF', 'bootstrap_v1_NONE', 'counts_v1', 'settings_v1', 'schema_rev']);
      // xóa cache đếm theo sheet đã biết
      var keys = [];
      for (var k in APP.SHEETS) { if (Object.prototype.hasOwnProperty.call(APP.SHEETS, k)) keys.push('rc_' + k); }
      if (keys.length) cache.removeAll(keys);
    }
  } catch (e) { /* bỏ qua nếu cache không khả dụng */ }
}

function countRows_(name) {
  var cacheKey = 'rc_' + name;
  try {
    var cache = CacheService.getScriptCache();
    var hit = cache.get(cacheKey);
    if (hit !== null && hit !== undefined && hit !== '') return Number(hit) || 0;
  } catch (e) {}
  var sh = getSheet_(name);
  var last = sh.getLastRow();
  var count = Math.max(0, last - 1);
  // Trừ bớt các dòng trống ở cuối (nếu có) bằng cách kiểm tra nhanh khi số dòng nhỏ; với số lớn tin lastRow.
  if (count > 0 && count <= 500) {
    try {
      var vals = sh.getRange(2, 1, count, 1).getValues();
      var real = 0;
      for (var i = 0; i < vals.length; i++) { if (vals[i][0] !== '' && vals[i][0] !== null && vals[i][0] !== undefined) real++; }
      count = real;
    } catch (e2) {}
  }
  try { CacheService.getScriptCache().put(cacheKey, String(count), 120); } catch (e3) {}
  return count;
}

function findRow_(name, field, value) {
  var rows = readRows_(name);
  var target = String(value);
  for (var i = 0; i < rows.length; i++) {
    if (String(rows[i][field]) === target) return rows[i];
  }
  return null;
}

function findRows_(name, field, value) {
  var target = String(value);
  return readRows_(name).filter(function (r) { return String(r[field]) === target; });
}

function requireRow_(name, field, value, label) {
  var row = findRow_(name, field, value);
  if (!row) throw appError_('NOT_FOUND', (label || 'Bản ghi') + ' không tồn tại: ' + value);
  return row;
}

/* ------------------------------------------------------------------ */
/* Ghi                                                                 */
/* ------------------------------------------------------------------ */

function withLock_(fn) {
  var lock = LockService.getScriptLock();
  var acquired = false;
  try {
    acquired = lock.tryLock(APP.LOCK_TIMEOUT_MS);
  } catch (e) {
    acquired = false;
  }
  if (!acquired) throw appError_('LOCK_TIMEOUT', 'Hệ thống đang xử lý giao dịch khác. Vui lòng thử lại sau vài giây.');
  try {
    return fn();
  } finally {
    try { lock.releaseLock(); } catch (e) { /* ignore */ }
  }
}

function buildRow_(name, obj) {
  var headers = APP.SHEETS[name].headers;
  return headers.map(function (h) {
    var v = obj[h];
    return v === undefined || v === null ? '' : v;
  });
}

function appendRow_(name, obj) {
  var sh = getSheet_(name);
  sh.appendRow(buildRow_(name, obj));
  invalidateCache_(name);
  return obj;
}

function appendRows_(name, list) {
  if (!list || !list.length) return;
  var sh = getSheet_(name);
  var headers = APP.SHEETS[name].headers;
  var values = list.map(function (obj) {
    return headers.map(function (h) {
      var v = obj[h];
      return v === undefined || v === null ? '' : v;
    });
  });
  sh.getRange(sh.getLastRow() + 1, 1, values.length, headers.length).setValues(values);
  invalidateCache_(name);
}

/**
 * Cập nhật các trường trong `patch`. Chỉ ghi đúng các ô thay đổi,
 * không ghi đè các cột khác (an toàn khi nhiều người cùng sửa).
 */
function updateRow_(name, rowIndex, patch) {
  var sh = getSheet_(name);
  var headers = APP.SHEETS[name].headers;
  var keys = Object.keys(patch || {});
  if (!keys.length) return;
  keys.forEach(function (key) {
    var col = headers.indexOf(key);
    if (col < 0) return;
    var v = patch[key];
    sh.getRange(rowIndex, col + 1).setValue(v === undefined || v === null ? '' : v);
  });
  invalidateCache_(name);
}

function updateByKey_(name, keyField, keyValue, patch) {
  var row = findRow_(name, keyField, keyValue);
  if (!row) throw appError_('NOT_FOUND', 'Không tìm thấy bản ghi ' + keyValue + ' trong ' + name);
  updateRow_(name, row._row, patch);
  return row._row;
}

function deleteRowsByKey_(name, keyField, keyValue) {
  var sh = getSheet_(name);
  var rows = findRows_(name, keyField, keyValue);
  // xóa từ dưới lên để không lệch chỉ số
  rows.sort(function (a, b) { return b._row - a._row; }).forEach(function (r) {
    sh.deleteRow(r._row);
  });
  invalidateCache_(name);
  return rows.length;
}

/* ------------------------------------------------------------------ */
/* Sinh mã                                                             */
/* ------------------------------------------------------------------ */

function nextId_(prefix, sheetName, field, pad) {
  var rows = readRows_(sheetName);
  var max = 0;
  var p = String(prefix);
  rows.forEach(function (r) {
    var v = String(r[field] || '');
    if (v.indexOf(p) !== 0) return;
    var tail = v.slice(p.length).replace(/[^0-9]/g, '');
    var n = parseInt(tail, 10);
    if (!isNaN(n) && n > max) max = n;
  });
  return p + padNumber_(max + 1, pad || 4);
}

/** Mã theo ngày: PN20261217-001 */
function nextDailyId_(prefix, sheetName, field, isoDate) {
  var day = String(isoDate || todayStr_()).replace(/-/g, '');
  var p = prefix + day + '-';
  var rows = readRows_(sheetName);
  var max = 0;
  rows.forEach(function (r) {
    var v = String(r[field] || '');
    if (v.indexOf(p) !== 0) return;
    var n = parseInt(v.slice(p.length).replace(/[^0-9]/g, ''), 10);
    if (!isNaN(n) && n > max) max = n;
  });
  return p + padNumber_(max + 1, 3);
}

function padNumber_(n, width) {
  var s = String(n);
  while (s.length < width) s = '0' + s;
  return s;
}

/* ------------------------------------------------------------------ */
/* Cài đặt                                                             */
/* ------------------------------------------------------------------ */

function getSettingsMap_() {
  if (__settingsCache) return __settingsCache;
  var map = {};
  try {
    readRows_('CAI_DAT').forEach(function (r) {
      if (r.khoa) map[String(r.khoa)] = String(r.gia_tri === undefined ? '' : r.gia_tri);
    });
  } catch (e) {
    // Chưa khởi tạo
  }
  __settingsCache = map;
  return map;
}

function getSetting_(key, fallback) {
  var map = getSettingsMap_();
  var v = map[key];
  if (v === undefined || v === null || v === '') return fallback === undefined ? '' : fallback;
  return v;
}

function settingBool_(key, fallback) {
  var v = getSetting_(key, '');
  if (v === '') return !!fallback;
  return /^(true|1|yes|co|có)$/i.test(String(v).trim());
}

function settingNumber_(key, fallback) {
  var v = getSetting_(key, '');
  if (v === '') return fallback;
  var n = toNumber_(v, fallback);
  return isNaN(n) ? fallback : n;
}

function setSetting_(key, value, meta) {
  var rows = readRows_('CAI_DAT');
  var found = null;
  for (var i = 0; i < rows.length; i++) if (String(rows[i].khoa) === String(key)) { found = rows[i]; break; }
  var now = nowStr_();
  if (found) {
    updateRow_('CAI_DAT', found._row, { gia_tri: value, ngay_cap_nhat: now });
  } else {
    appendRow_('CAI_DAT', {
      khoa: key,
      gia_tri: value,
      mo_ta: (meta && meta.mo_ta) || '',
      nhom: (meta && meta.nhom) || 'KHAC',
      ngay_cap_nhat: now
    });
  }
  __settingsCache = null;
  return value;
}

/* ------------------------------------------------------------------ */
/* Nhật ký hoạt động                                                   */
/* ------------------------------------------------------------------ */

function audit_(hanhDong, doiTuong, chiTiet) {
  try {
    var email = '';
    try { email = Session.getActiveUser().getEmail() || Session.getEffectiveUser().getEmail() || ''; } catch (e) { email = ''; }
    appendRow_('LICH_SU_HOAT_DONG', {
      ma_ls: nextId_('AUD', 'LICH_SU_HOAT_DONG', 'ma_ls', 6),
      thoi_gian: nowStr_(),
      email: email,
      hanh_dong: hanhDong,
      doi_tuong: doiTuong || '',
      chi_tiet: typeof chiTiet === 'string' ? chiTiet : JSON.stringify(chiTiet || {})
    });
  } catch (e) {
    // Nhật ký không được làm hỏng giao dịch chính
  }
}

/* ------------------------------------------------------------------ */
/* Tiện ích dữ liệu                                                    */
/* ------------------------------------------------------------------ */

function stripInternal_(obj) {
  if (!obj) return obj;
  var out = {};
  Object.keys(obj).forEach(function (k) { if (k !== '_row') out[k] = obj[k]; });
  return out;
}

function stripInternalList_(list) {
  return (list || []).map(stripInternal_);
}

function setOf_(rows, field) {
  var set = {};
  (rows || []).forEach(function (r) { set[String(r[field])] = true; });
  return set;
}

function groupSum_(rows, keyField, valueField) {
  var map = {};
  (rows || []).forEach(function (r) {
    var k = String(r[keyField] || 'Khác');
    map[k] = (map[k] || 0) + toNumber_(r[valueField]);
  });
  return map;
}
