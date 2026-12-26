/**
 * Khởi tạo hệ thống: tạo Google Spreadsheet, 13 sheet nghiệp vụ, thư mục Drive,
 * cài đặt mặc định, dữ liệu mẫu và lịch sao lưu tự động.
 */

var DATE_COLUMNS = ['ngay_tao', 'ngay_cap_nhat', 'ngay_nhap', 'ngay_ban', 'ngay_lap', 'thoi_gian', 'cap_nhat_luc', 'ngay'];

/* ------------------------------------------------------------------ */
/* Spreadsheet                                                         */
/* ------------------------------------------------------------------ */

function setupInitialize(payload) {
  payload = payload || {};
  var props = PropertiesService.getScriptProperties();
  var created = false;

  if (!isConfigured_() || payload.force) {
    var ss;
    if (payload.force && props.getProperty(APP.PROP.SHEET_ID)) {
      ss = SpreadsheetApp.openById(props.getProperty(APP.PROP.SHEET_ID));
    } else {
      ss = SpreadsheetApp.create(APP.SHEET_NAME);
      props.setProperty(APP.PROP.SHEET_ID, ss.getId());
      created = true;
    }
    try { if (ss.setSpreadsheetLocale) ss.setSpreadsheetLocale('vi_VN'); } catch (e) { /* bỏ qua */ }
  }

  ensureSchema_();
  ensureDriveFolders_();
  seedSettings_();
  if (payload.withDemo !== false) seedDemoData_();
  installTriggers_();
  props.setProperty(APP.PROP.SETUP_AT, nowStr_());
  props.setProperty(APP.PROP.SCHEMA_REV, String(APP.SCHEMA_REV));
  invalidateCache_();
  __settingsCache = null;

  audit_('SETUP', 'Hệ thống', { created: created, withDemo: payload.withDemo !== false });
  return getSetupInfo_();
}

function getSetupInfo_() {
  var ss = db_();
  var props = PropertiesService.getScriptProperties();
  var counts = {};
  APP.SHEET_ORDER.forEach(function (name) {
    try { counts[name] = Math.max(readRows_(name).length, 0); } catch (e) { counts[name] = 0; }
  });
  var user = getUser_();
  var rootId = props.getProperty(APP.PROP.DRIVE_ROOT_ID);
  return {
    configured: true,
    sheetId: ss.getId(),
    sheetUrl: ss.getUrl ? ss.getUrl() : '',
    sheetName: ss.getName ? ss.getName() : APP.SHEET_NAME,
    driveFolderId: rootId || '',
    driveUrl: rootId ? 'https://drive.google.com/drive/folders/' + rootId : '',
    counts: counts,
    user: user,
    version: APP.VERSION
  };
}

function ensureSchema_() {
  var ss = db_();
  var created = [];
  APP.SHEET_ORDER.forEach(function (name) {
    var def = APP.SHEETS[name];
    var headers = def.headers;
    var sh = ss.getSheetByName(name);
    if (!sh) {
      sh = ss.insertSheet(name);
      created.push(name);
    }

    var lastRow = sh.getLastRow();
    var lastCol = sh.getLastColumn();
    var existing = [];
    if (lastRow > 0 && lastCol > 0) {
      existing = sh.getRange(1, 1, 1, lastCol).getValues()[0]
        .map(function (h) { return String(h).trim(); })
        .filter(function (h) { return h.length > 0; });
    }

    if (!existing.length) {
      sh.getRange(1, 1, 1, headers.length).setValues([headers]);
      styleHeader_(sh, headers.length);
    } else {
      var missing = headers.filter(function (h) { return existing.indexOf(h) < 0; });
      if (missing.length) {
        sh.getRange(1, existing.length + 1, 1, missing.length).setValues([missing]);
        styleHeader_(sh, existing.length + missing.length);
      }
    }

    // Định dạng cột ngày & cột mã/SĐT/MST... là text để Google Sheets không tự đổi định dạng
    // (tránh mất số 0 đầu MST/SĐT/số hóa đơn khi ghi bằng appendRow/setValues)
    var headerRow = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(String);
    var maxRows = Math.max(sh.getMaxRows() - 1, 1);
    var textCols = DATE_COLUMNS.concat((APP.TEXT_COLUMNS && APP.TEXT_COLUMNS[name]) || []);
    var seenCol = {};
    textCols.forEach(function (col) {
      if (seenCol[col]) return;
      seenCol[col] = true;
      var idx = headerRow.indexOf(col);
      if (idx >= 0) sh.getRange(2, idx + 1, maxRows, 1).setNumberFormat('@');
    });

    sh.setFrozenRows(1);
    try { if (sh.setTabColor) sh.setTabColor('#F8C8DC'); } catch (e) { /* bỏ qua */ }
  });

  // Xóa sheet mặc định nếu còn
  var sheets = ss.getSheets();
  sheets.forEach(function (sh) {
    var n = sh.getName();
    if ((n === 'Sheet1' || n === 'Trang tính1' || n === 'Sheet 1') && sheets.length > 1) {
      try { ss.deleteSheet(sh); } catch (e) { /* bỏ qua */ }
    }
  });

  return created;
}

/**
 * Tự động bổ sung cột mới cho Google Sheets đã khởi tạo trước đó.
 * Chỉ chạy một lần cho mỗi phiên bản cấu trúc (APP.SCHEMA_REV) để không làm chậm mỗi lần tải trang.
 */
function ensureSchemaUpToDate_() {
  try {
    var props = PropertiesService.getScriptProperties();
    if (String(props.getProperty(APP.PROP.SCHEMA_REV) || '') === String(APP.SCHEMA_REV)) return;
    ensureSchema_();
    props.setProperty(APP.PROP.SCHEMA_REV, String(APP.SCHEMA_REV));
    invalidateCache_();
  } catch (e) {
    try { Logger.log('ensureSchemaUpToDate_: ' + e); } catch (ignore) {}
  }
}

function styleHeader_(sh, colCount) {
  var range = sh.getRange(1, 1, 1, colCount);
  range.setFontWeight('bold');
  range.setBackground('#F8C8DC');
  range.setFontColor('#454545');
  range.setVerticalAlignment('middle');
  try { sh.setRowHeight(1, 34); } catch (e) { /* bỏ qua */ }
  try { sh.autoResizeColumns(1, colCount); } catch (e) { /* bỏ qua */ }
}

/* ------------------------------------------------------------------ */
/* Google Drive                                                        */
/* ------------------------------------------------------------------ */

var __driveFolderCache = {};

function ensureDriveFolders_() {
  if (__driveFolderCache.__root) return __driveFolderCache.__root;
  var props = PropertiesService.getScriptProperties();
  var rootId = props.getProperty(APP.PROP.DRIVE_ROOT_ID);
  var root = null;
  if (rootId) {
    try { root = DriveApp.getFolderById(rootId); } catch (e) { root = null; }
  }
  if (!root) {
    var it = DriveApp.getFoldersByName(APP.DRIVE_ROOT);
    root = it.hasNext() ? it.next() : DriveApp.createFolder(APP.DRIVE_ROOT);
    props.setProperty(APP.PROP.DRIVE_ROOT_ID, root.getId());
  }
  __driveFolderCache.__root = root;
  APP.DRIVE_FOLDERS.forEach(function (name) {
    var key = APP.PROP.FOLDER_PREFIX + name;
    var id = props.getProperty(key);
    var folder = null;
    if (id) {
      try { folder = DriveApp.getFolderById(id); } catch (e) { folder = null; }
    }
    if (!folder) {
      var existing = root.getFoldersByName(name);
      folder = existing.hasNext() ? existing.next() : root.createFolder(name);
      props.setProperty(key, folder.getId());
    }
    __driveFolderCache[name] = folder;
  });
  return root;
}

function getDriveFolder_(name) {
  if (__driveFolderCache[name]) return __driveFolderCache[name];
  ensureDriveFolders_();
  var folder = __driveFolderCache[name];
  if (!folder) throw appError_('DRIVE_NOT_READY', 'Chưa cấu hình thư mục Drive: ' + name);
  return folder;
}

/**
 * Thư mục con theo tháng lập hóa đơn: HOA_DON_DAU_VAO/YYYY-MM hoặc HOA_DON_DAU_RA/YYYY-MM.
 * Chia nhỏ giúp thư mục Drive không dồn hàng chục nghìn file, tăng tốc lưu/tìm tên trùng
 * và dễ dàng sao lưu / lưu trữ theo năm-tháng.
 * Cache mã thư mục qua CacheService để không phải tìm lại mỗi lần upload.
 */
function getInvoiceMonthFolder_(loai, ngayLap) {
  var parentName = loai === 'DAU_RA' ? 'HOA_DON_DAU_RA' : 'HOA_DON_DAU_VAO';
  var parent = getDriveFolder_(parentName);
  var ym = String(ngayLap || todayStr_()).slice(0, 7);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(ym)) ym = todayStr_().slice(0, 7);
  var cacheKey = 'monthFolder_' + parentName + '_' + ym;

  if (__driveFolderCache[cacheKey]) return __driveFolderCache[cacheKey];
  try {
    var cachedId = CacheService.getScriptCache().get(cacheKey);
    if (cachedId) {
      var folder = DriveApp.getFolderById(cachedId);
      if (folder.getName() === ym) {
        __driveFolderCache[cacheKey] = folder;
        return folder;
      }
    }
  } catch (e) {}

  var existing = parent.getFoldersByName(ym);
  var monthFolder = existing.hasNext() ? existing.next() : parent.createFolder(ym);
  __driveFolderCache[cacheKey] = monthFolder;
  try { CacheService.getScriptCache().put(cacheKey, monthFolder.getId(), 3600); } catch (e2) {}
  return monthFolder;
}

/**
 * Chuyển một file Drive sang thư mục đích (bỏ hết thư mục cha cũ).
 * Dùng Drive API nâng cao khi có sẵn, dự phòng DriveApp.moveTo (local runtime).
 */
function moveDriveFileToFolder_(fileId, destFolder) {
  var file = DriveApp.getFileById(fileId);
  var oldParents = [];
  try {
    var it = file.getParents();
    while (it.hasNext()) oldParents.push(it.next().getId());
  } catch (e) {}
  if (oldParents.indexOf(destFolder.getId()) >= 0) return false;
  var moved = false;
  var destId = destFolder.getId();
  if (Drive && Drive.Files && typeof Drive.Files.update === 'function' && oldParents.length) {
    try {
      Drive.Files.update({}, fileId, null, {
        addParents: destId,
        removeParents: oldParents.join(',')
      });
      moved = true;
    } catch (eUpdate) { moved = false; }
  }
  if (!moved && oldParents.length) {
    try {
      var url = 'https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(fileId) +
        '?addParents=' + encodeURIComponent(destId) +
        '&removeParents=' + encodeURIComponent(oldParents.join(','));
      var resp = UrlFetchApp.fetch(url, {
        method: 'patch',
        headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() },
        muteHttpExceptions: true
      });
      if (resp && resp.getResponseCode() >= 200 && resp.getResponseCode() < 300) moved = true;
    } catch (eFetch) { moved = false; }
  }
  if (!moved) file.moveTo(destFolder);
  return true;
}

/**
 * Đưa các file hóa đơn cũ đang nằm trực tiếp trong HOA_DON_DAU_VAO / HOA_DON_DAU_RA
 * vào thư mục con theo tháng (YYYY-MM) dựa trên ngày lập hóa đơn. Chỉ quản trị viên.
 */
function organizeInvoiceFolders_() {
  requireAdmin_();
  var rows = readRows_('HOA_DON_PDF');
  var moved = 0, skipped = 0, missing = 0, errors = [];
  for (var i = 0; i < rows.length; i++) {
    var row = rows[i];
    if (!row.file_id) { skipped++; continue; }
    try {
      var dest = getInvoiceMonthFolder_(row.loai, row.ngay_lap);
      if (moveDriveFileToFolder_(row.file_id, dest)) moved++;
      else skipped++;
    } catch (e) {
      if (e && (e.code === 'FILE_NOT_FOUND' || /not found|Không tìm thấy/i.test(String(e.message)))) missing++;
      else { errors.push(String(row.file_id) + ': ' + String(e && e.message || e)); skipped++; }
    }
  }
  audit_('ORGANIZE_INVOICE_FOLDERS', '', { moved: moved, skipped: skipped, missing: missing });
  return { moved: moved, skipped: skipped, missing: missing, errors: errors, total: rows.length };
}

/* ------------------------------------------------------------------ */
/* Cài đặt mặc định                                                    */
/* ------------------------------------------------------------------ */

function seedSettings_() {
  var existing = {};
  try {
    readRows_('CAI_DAT').forEach(function (r) { existing[String(r.khoa)] = true; });
  } catch (e) { existing = {}; }

  APP.SETTING_DEFAULTS.forEach(function (s) {
    if (existing[s.khoa]) return;
    appendRow_('CAI_DAT', {
      khoa: s.khoa,
      gia_tri: s.gia_tri,
      mo_ta: s.mo_ta,
      nhom: s.nhom,
      ngay_cap_nhat: nowStr_()
    });
  });

  // Gán quản trị viên đầu tiên nếu chưa có
  var admins = getSetting_('EMAIL_QUAN_TRI', '');
  if (!admins) {
    var email = '';
    try { email = Session.getActiveUser().getEmail() || Session.getEffectiveUser().getEmail() || ''; } catch (e) { email = ''; }
    if (email) setSetting_('EMAIL_QUAN_TRI', email.toLowerCase(), { nhom: 'PHAN_QUYEN', mo_ta: 'Danh sách email quản trị' });
  }
  __settingsCache = null;
}

/* ------------------------------------------------------------------ */
/* Sao lưu định kỳ                                                     */
/* ------------------------------------------------------------------ */

function installTriggers_() {
  try {
    ScriptApp.getProjectTriggers().forEach(function (t) {
      if (t.getHandlerFunction && t.getHandlerFunction() === 'dailyBackup') {
        ScriptApp.deleteTrigger(t);
      }
    });
    ScriptApp.newTrigger('dailyBackup').timeBased().everyDays(1).atHour(2).create();
  } catch (e) {
    // Người dùng có thể chưa cấp quyền trigger; không chặn khởi tạo.
    Logger.log('Không cài được trigger sao lưu: ' + e);
  }
}

/* ------------------------------------------------------------------ */
/* Dữ liệu mẫu                                                         */
/* ------------------------------------------------------------------ */

function makeRandom_(seed) {
  var state = seed || 42;
  return function () {
    state = (state * 9301 + 49297) % 233280;
    return state / 233280;
  };
}

function seedDemoData_(force) {
  var rnd = makeRandom_(20261217);
  var today = todayStr_();

  // Danh mục
  if (force || readRows_('DANH_MUC').length === 0) {
    APP.DEMO_CATEGORIES.forEach(function (c) {
      if (!findRow_('DANH_MUC', 'ma_danh_muc', c.ma_danh_muc)) {
        appendRow_('DANH_MUC', {
          ma_danh_muc: c.ma_danh_muc,
          ten_danh_muc: c.ten_danh_muc,
          mo_ta: c.mo_ta,
          thu_tu: c.thu_tu,
          trang_thai: 'HOAT_DONG',
          ngay_tao: nowStr_()
        });
      }
    });
  }

  // Nhà cung cấp
  if (force || readRows_('NHA_CUNG_CAP').length === 0) {
    APP.DEMO_SUPPLIERS.forEach(function (s) {
      if (!findRow_('NHA_CUNG_CAP', 'ma_ncc', s.ma_ncc)) {
        appendRow_('NHA_CUNG_CAP', {
          ma_ncc: s.ma_ncc, ten_ncc: s.ten_ncc, dien_thoai: s.dien_thoai,
          dia_chi: s.dia_chi, ma_so_thue: s.ma_so_thue, nguoi_lien_he: s.nguoi_lien_he,
          cong_no: 0, ghi_chu: '', trang_thai: 'HOAT_DONG',
          ngay_tao: nowStr_(), ngay_cap_nhat: nowStr_()
        });
      }
    });
  }

  // Khách hàng
  if (force || readRows_('KHACH_HANG').length === 0) {
    APP.DEMO_CUSTOMERS.forEach(function (c) {
      if (!findRow_('KHACH_HANG', 'ma_kh', c.ma_kh)) {
        appendRow_('KHACH_HANG', {
          ma_kh: c.ma_kh, ten_kh: c.ten_kh, dien_thoai: c.dien_thoai, dia_chi: c.dia_chi,
          so_lan_mua: 0, tong_tien_mua: 0, cong_no: 0, ghi_chu: c.ghi_chu,
          trang_thai: 'HOAT_DONG', ngay_tao: nowStr_(), ngay_cap_nhat: nowStr_()
        });
      }
    });
  }

  // Sản phẩm + tồn kho ban đầu
  if (force || readRows_('SAN_PHAM').length === 0) {
    var catMap = {};
    readRows_('DANH_MUC').forEach(function (c) { catMap[c.ma_danh_muc] = c.ten_danh_muc; });
    var supMap = {};
    readRows_('NHA_CUNG_CAP').forEach(function (s) { supMap[s.ma_ncc] = s.ten_ncc; });

    APP.DEMO_PRODUCTS.forEach(function (p) {
      var maSp = nextId_('SP', 'SAN_PHAM', 'ma_sp', 4);
      var tenNcc = supMap[p[7]] || '';
      var ton = p[5];
      var ngayTao = addDaysIso_(today, -75);
      appendRow_('SAN_PHAM', {
        ma_sp: maSp, ten_sp: p[0], ma_danh_muc: p[1], ten_danh_muc: catMap[p[1]] || '',
        don_vi_tinh: p[2], gia_nhap: p[3], gia_ban: p[4], ton_kho: ton,
        ton_toi_thieu: p[6], ma_ncc: p[7], ten_ncc: tenNcc,
        trang_thai: 'DANG_BAN', ghi_chu: '',
        ngay_tao: ngayTao + ' 08:00:00', ngay_cap_nhat: nowStr_()
      });
      appendRow_('KHO', {
        ma_sp: maSp, ten_sp: p[0], ton_kho: ton, ton_toi_thieu: p[6],
        gia_tri_ton: ton * p[3], trang_thai: ton <= 0 ? 'HET_HANG' : (ton <= p[6] ? 'SAP_HET' : 'CON_HANG'),
        cap_nhat_luc: nowStr_()
      });
      appendRow_('LICH_SU_KHO', {
        ma_ls: nextId_('LSK', 'LICH_SU_KHO', 'ma_ls', 6),
        thoi_gian: ngayTao + ' 08:00:00', ma_sp: maSp, ten_sp: p[0], loai: 'NHAP_BAN_DAU',
        so_luong_thay_doi: ton, ton_truoc: 0, ton_sau: ton, tham_chieu: 'Khởi tạo',
        ly_do: 'Tồn kho ban đầu', nguoi_thuc_hien: 'Hệ thống'
      });
    });
  }

  // Phiếu nhập mẫu
  if (force || readRows_('NHAP_HANG').length === 0) {
    var products = readRows_('SAN_PHAM');
    var suppliers = readRows_('NHA_CUNG_CAP');
    if (products.length && suppliers.length) {
      for (var i = 0; i < 6; i++) {
        var sup = suppliers[i % suppliers.length];
        var supProducts = products.filter(function (p) { return p.ma_ncc === sup.ma_ncc; });
        if (!supProducts.length) supProducts = products;
        var items = [];
        var count = 2 + Math.floor(rnd() * 3);
        for (var j = 0; j < count; j++) {
          var prod = supProducts[Math.floor(rnd() * supProducts.length)];
          if (!prod) continue;
          var exists = items.some(function (it) { return it.ma_sp === prod.ma_sp; });
          if (exists) continue;
          items.push({
            ma_sp: prod.ma_sp,
            so_luong: 10 + Math.floor(rnd() * 30),
            don_gia: Math.round(toNumber_(prod.gia_nhap) * (0.95 + rnd() * 0.1))
          });
        }
        if (!items.length) continue;
        try {
          createPurchaseInternal_({
            ngay_nhap: addDaysIso_(today, -55 + i * 9),
            ma_ncc: sup.ma_ncc,
            items: items,
            da_thanh_toan: i % 3 === 0 ? 0 : null,
            ghi_chu: 'Phiếu nhập mẫu #' + (i + 1)
          }, 'demo@pinkmart.vn');
        } catch (e) {
          Logger.log('Bỏ qua phiếu nhập mẫu: ' + e);
        }
      }
    }
  }

  // Hóa đơn bán mẫu
  if (force || readRows_('BAN_HANG').length === 0) {
    var prods = readRows_('SAN_PHAM').filter(function (p) { return p.trang_thai === 'DANG_BAN'; });
    var custs = readRows_('KHACH_HANG');
    if (prods.length) {
      for (var d = 29; d >= 0; d--) {
        var salesToday = 1 + Math.floor(rnd() * 3);
        for (var s = 0; s < salesToday; s++) {
          var cust = rnd() > 0.55 && custs.length ? custs[Math.floor(rnd() * custs.length)] : null;
          var itemCount = 1 + Math.floor(rnd() * 4);
          var cart = [];
          for (var k = 0; k < itemCount; k++) {
            var pr = prods[Math.floor(rnd() * prods.length)];
            if (!pr) continue;
            var qty = 1 + Math.floor(rnd() * 3);
            var dup = cart.some(function (c) { return c.ma_sp === pr.ma_sp; });
            if (dup) continue;
            cart.push({ ma_sp: pr.ma_sp, so_luong: qty });
          }
          if (!cart.length) continue;
          var payMethod = ['TIEN_MAT', 'TIEN_MAT', 'CHUYEN_KHOAN', 'KHAC'][Math.floor(rnd() * 4)];
          var salePayload = {
            ngay_ban: addDaysIso_(today, -d),
            ma_kh: cust ? cust.ma_kh : '',
            items: cart,
            phuong_thuc: payMethod,
            ghi_chu: 'Hóa đơn mẫu'
          };
          // Một số khách quen mua chịu một phần để minh họa công nợ
          if (cust && rnd() > 0.72) {
            var cartTotal = 0;
            cart.forEach(function (c) {
              var pr2 = prods.filter(function (x) { return x.ma_sp === c.ma_sp; })[0];
              if (pr2) cartTotal += toNumber_(pr2.gia_ban) * c.so_luong;
            });
            salePayload.thanh_toan = Math.round(cartTotal * (0.3 + rnd() * 0.4));
            salePayload.phuong_thuc = 'TIEN_MAT';
          }
          try {
            createSaleInternal_(salePayload, 'demo@pinkmart.vn', { demo: true });
          } catch (e) {
            // Hết tồn kho -> bỏ qua
          }
        }
      }
    }
  }

  // Chi phí mẫu
  if (force || readRows_('CHI_PHI').length === 0) {
    var expenses = [
      { loai: 'Tiền điện', mo_ta: 'Tiền điện tháng này', so_tien: 1250000 },
      { loai: 'Tiền nước', mo_ta: 'Tiền nước tháng này', so_tien: 180000 },
      { loai: 'Thuê mặt bằng', mo_ta: 'Thuê mặt bằng tháng này', so_tien: 4500000 },
      { loai: 'Nhân viên', mo_ta: 'Lương nhân viên part-time', so_tien: 3000000 }
    ];
    expenses.forEach(function (ex) {
      appendRow_('CHI_PHI', {
        ma_chi_phi: nextId_('CP', 'CHI_PHI', 'ma_chi_phi', 4),
        ngay: today, loai_chi_phi: ex.loai, mo_ta: ex.mo_ta, so_tien: ex.so_tien,
        phuong_thuc: 'TIEN_MAT', ghi_chu: 'Dữ liệu mẫu',
        nguoi_tao: 'demo@pinkmart.vn', ngay_tao: nowStr_()
      });
    });
  }

  // Hóa đơn PDF mẫu (chỉ tạo khi chưa có)
  if (force || readRows_('HOA_DON_PDF').length === 0) {
    var supList = readRows_('NHA_CUNG_CAP');
    if (supList.length) {
      for (var n = 0; n < 3; n++) {
        var sup2 = supList[n % supList.length];
        var soHd = '000' + (120 + n);
        var ngayLap = addDaysIso_(today, -20 + n * 7);
        var truocThue = 1500000 + n * 750000;
        var thue = Math.round(truocThue * 0.1);
        // Danh sách hàng hóa mẫu (tổng thành tiền đúng bằng tiền trước thuế)
        var demoItems = [
          { ten_hang: 'Mì Hảo Hảo tôm chua cay', don_vi_tinh: 'Gói', so_luong: 50 + n * 25, don_gia: 5000, thanh_tien: (50 + n * 25) * 5000, thue_suat: '10%' },
          { ten_hang: 'Sữa Vinamilk 100% 1L', don_vi_tinh: 'Hộp', so_luong: 20 + n * 10, don_gia: 30000, thanh_tien: (20 + n * 10) * 30000, thue_suat: '10%' },
          { ten_hang: 'Gạo ST25 5kg', don_vi_tinh: 'Bao', so_luong: 5, don_gia: 130000 + n * 65000, thanh_tien: 5 * (130000 + n * 65000), thue_suat: '10%' }
        ];
        try {
          var html = buildDemoInvoiceHtml_({
            soHoaDon: soHd,
            ngayLap: ngayLap,
            tenNcc: sup2.ten_ncc,
            mst: sup2.ma_so_thue,
            truocThue: truocThue,
            thue: thue,
            tong: truocThue + thue,
            items: demoItems
          });
          var blob = Utilities.newBlob(html, 'text/html', 'demo.html').getAs('application/pdf');
          saveInvoiceInternal_({
            loai: 'DAU_VAO',
            base64: Utilities.base64Encode(blob.getBytes()),
            fileName: 'HD_' + ngayLap.replace(/-/g, '') + '_' + sup2.ma_ncc + '_' + soHd + '.pdf',
            mimeType: 'application/pdf',
            meta: {
              mau_so: '1/2025',
              ky_hieu: 'C26TAA',
              so_hoa_don: soHd,
              ngay_lap: ngayLap,
              ma_so_thue_nban: sup2.ma_so_thue,
              ten_nha_cung_cap: sup2.ten_ncc,
              ma_ncc: sup2.ma_ncc,
              tong_tien_truoc_thue: truocThue,
              tien_thue: thue,
              tong_tien_thanh_toan: truocThue + thue,
              ghi_chu: 'Hóa đơn mẫu'
            },
            items: demoItems,
            nguonTrichXuat: 'DEMO'
          }, 'demo@pinkmart.vn');
        } catch (e) {
          Logger.log('Bỏ qua hóa đơn mẫu: ' + e);
        }
      }
    }
  }

  invalidateCache_();
  return true;
}

function buildDemoInvoiceHtml_(info) {
  return '' +
    '<html><head><meta charset="utf-8"><style>' +
    'body{font-family:Helvetica,Arial,sans-serif;color:#333;font-size:12px;padding:24px}' +
    'h2{text-align:center;color:#E88EAD;margin-bottom:4px}' +
    'p{margin:4px 0}.row{margin:2px 0}.bold{font-weight:bold}' +
    'table{width:100%;border-collapse:collapse;margin-top:12px}' +
    'td,th{border:1px solid #ddd;padding:6px;text-align:left}' +
    '</style></head><body>' +
    '<h2>HÓA ĐƠN GIÁ TRỊ GIA TĂNG</h2>' +
    '<p class="row">Mẫu số: 1/2025 &nbsp;&nbsp; Ký hiệu: C26TAA</p>' +
    '<p class="row bold">Số hóa đơn: ' + escapeHtml_(info.soHoaDon) + '</p>' +
    '<p class="row">Ngày ' + Number(info.ngayLap.slice(8, 10)) + ' tháng ' + Number(info.ngayLap.slice(5, 7)) + ' năm ' + info.ngayLap.slice(0, 4) + '</p>' +
    '<p class="row">Tên người bán: ' + escapeHtml_(info.tenNcc) + '</p>' +
    '<p class="row">Mã số thuế: ' + escapeHtml_(info.mst) + '</p>' +
    '<p class="row">Địa chỉ: 123 Đường Hồng, TP. Hồ Chí Minh</p>' +
    '<table><tr><th>STT</th><th>Tên hàng hóa</th><th>ĐVT</th><th>SL</th><th>Đơn giá</th><th>Thành tiền</th></tr>' +
    ((info.items && info.items.length ? info.items : [{ ten_hang: 'Hàng hóa nhập kho', don_vi_tinh: '', so_luong: 1, don_gia: info.truocThue, thanh_tien: info.truocThue }]).map(function (it, idx) {
      return '<tr><td>' + (idx + 1) + '</td><td>' + escapeHtml_(it.ten_hang) + '</td><td>' + escapeHtml_(it.don_vi_tinh || '') + '</td><td>' + it.so_luong + '</td><td>' + it.don_gia + '</td><td>' + it.thanh_tien + '</td></tr>';
    }).join('')) +
    '</table>' +
    '<p class="row" style="margin-top:14px">Tổng tiền hàng: ' + info.truocThue + '</p>' +
    '<p class="row">Thuế GTGT: ' + info.thue + '</p>' +
    '<p class="row bold">Tổng cộng tiền thanh toán: ' + info.tong + '</p>' +
    '<p style="margin-top:24px;font-size:10px;color:#888">Hóa đơn mẫu được tạo bởi PINK MART</p>' +
    '</body></html>';
}

/** Dùng từ trang Cài đặt: nạp dữ liệu mẫu vào hệ thống đang chạy. */
function seedDemoNow() {
  requireAdmin_();
  seedDemoData_(false);
  return { seeded: true };
}
