/**
 * API gateway duy nhất cho frontend.
 * Frontend gọi google.script.run.api(action, payload) (hoặc fetch /api khi chạy local).
 * Mọi lỗi được trả về dạng { ok:false, error:{ code, message } } để UI hiển thị thân thiện.
 */

function api(action, payload) {
  var started = new Date().getTime();
  try {
    action = String(action || '').trim();
    payload = payload || {};

    if (action === 'health') {
      return ok_({ configured: isConfigured_(), version: APP.VERSION, at: nowStr_() });
    }
    if (action === 'setup.status') {
      return ok_({ configured: isConfigured_(), version: APP.VERSION, user: getUser_() });
    }
    if (action === 'setup.initialize') {
      if (isConfigured_() && !payload.force) {
        return ok_(getSetupInfo_());
      }
      return ok_(setupInitialize(payload));
    }
    if (!isConfigured_()) {
      throw appError_('SETUP_REQUIRED', 'Hệ thống chưa được khởi tạo. Hãy hoàn tất bước khởi tạo trước.');
    }
    if (action === 'bootstrap') return ok_(bootstrap_(payload));
    if (action === 'auth.me') return ok_(getUser_());

    var handler = API_ROUTES[action];
    if (!handler) throw appError_('UNKNOWN_ACTION', 'Hành động không hợp lệ: ' + action);
    var data = handler(payload);
    return ok_(data);
  } catch (e) {
    try { Logger.log('API ERROR [' + action + ']: ' + (e && e.stack ? e.stack : e)); } catch (ignore) {}
    var code = e && e.code ? e.code : 'ERROR';
    var message = e && e.message ? e.message : 'Đã xảy ra lỗi không xác định. Vui lòng thử lại.';
    return {
      ok: false,
      error: {
        code: code,
        message: message,
        details: e && e.details ? e.details : null
      },
      ms: new Date().getTime() - started
    };
  }
}

function ok_(data) {
  return { ok: true, data: data };
}

var API_ROUTES = {
  /* Giao diện tải theo yêu cầu & Dashboard */
  'ui.pages': function (p) { return getUiPages_(p); },
  'dashboard.get': getDashboard,

  /* Sản phẩm & danh mục */
  'products.list': listProducts,
  'products.get': getProduct,
  'products.findMatch': findProductMatch,
  'products.save': saveProduct,
  'products.status': setProductStatus,
  'products.delete': deleteProduct,
  'categories.list': listCategories,
  'categories.save': saveCategory,
  'categories.delete': deleteCategory,

  /* Nhà cung cấp */
  'suppliers.list': listSuppliers,
  'suppliers.save': saveSupplier,
  'suppliers.delete': deleteSupplier,
  'suppliers.detail': getSupplierDetail,

  /* Khách hàng */
  'customers.list': listCustomers,
  'customers.save': saveCustomer,
  'customers.delete': deleteCustomer,
  'customers.detail': getCustomerDetail,
  'customers.findByPhone': findCustomerByPhone,

  /* Nhập hàng */
  'purchases.list': listPurchases,
  'purchases.get': getPurchase,
  'purchases.save': createPurchase,
  'purchases.update': updatePurchase,
  'purchases.cancel': cancelPurchase,

  /* Bán hàng */
  'sales.list': listSales,
  'sales.get': getSale,
  'sales.create': createSale,
  'sales.cancel': cancelSale,
  'sales.receipt': getReceiptHtml,

  /* Kho */
  'inventory.list': listInventory,
  'inventory.adjust': adjustStock,
  'inventory.ledger': listStockLedger,
  'inventory.lowStock': getLowStock,

  /* Hóa đơn PDF */
  'invoices.list': listInvoices,
  'invoices.organizeFolders': organizeInvoiceFolders_,
  'invoices.get': getInvoice,
  'invoices.upload': uploadInvoice,
  'invoices.update': updateInvoice,
  'invoices.status': setInvoiceStatus,
  'invoices.unlink': unlinkInvoiceFile,
  'invoices.extract': extractInvoice,
  'invoices.checkDuplicate': checkInvoiceDuplicate,

  /* Báo cáo */
  'reports.run': runReport,
  'reports.export': exportReport,

  /* Chi phí */
  'expenses.list': listExpenses,
  'expenses.save': saveExpense,
  'expenses.delete': deleteExpense,

  /* Cài đặt & hệ thống */
  'settings.get': getSettingsPayload,
  'settings.save': saveSettingsPayload,
  'settings.seedDemo': seedDemoNow,
  'settings.backup': createBackupNow,
  'settings.backupStatus': getBackupStatus
};

/* ------------------------------------------------------------------ */
/* Bootstrap & cài đặt                                                 */
/* ------------------------------------------------------------------ */

function bootstrap_(payload) {
  payload = payload || {};
  var user = requireUser_();
  ensureSchemaUpToDate_();

  // Cache ngắn hạn bootstrap (không kèm dashboard) để lần mở sau nhanh hơn.
  var cacheKey = 'bootstrap_v1_' + (user.role || 'U');
  if (!payload.withDashboard) {
    try {
      var cache = CacheService.getScriptCache();
      var hit = cache.get(cacheKey);
      if (hit) {
        var cached = JSON.parse(hit);
        if (cached && cached.configured) { cached.today = todayStr_(); return cached; }
      }
    } catch (eCache) {}
  }

  var shop = {
    ten_cua_hang: getSetting_('TEN_CUA_HANG', APP.STORE_NAME),
    dia_chi: getSetting_('DIA_CHI_CUA_HANG', ''),
    dien_thoai: getSetting_('DIEN_THOAI_CUA_HANG', ''),
    mst: getSetting_('MST_CUA_HANG', '')
  };
  var categories = readRows_('DANH_MUC')
    .filter(function (c) { return c.trang_thai !== 'NGUNG'; })
    .map(function (c) { return { ma_danh_muc: c.ma_danh_muc, ten_danh_muc: c.ten_danh_muc }; })
    .sort(function (a, b) { return a.ten_danh_muc.localeCompare(b.ten_danh_muc, 'vi'); });

  var products = readRows_('SAN_PHAM').filter(function (p) { return p.trang_thai === 'DANG_BAN'; });
  var lowStock = products.filter(function (p) { return stockStatus_(p.ton_kho, p.ton_toi_thieu) !== 'CON_HANG'; });

  // Đếm bằng lastRow (nhẹ) thay vì đọc toàn bộ bảng lớn.
  var result = {
    configured: true,
    version: APP.VERSION,
    user: user,
    shop: shop,
    categories: categories,
    today: todayStr_(),
    counts: {
      products: products.length,
      lowStock: lowStock.length,
      customers: countRows_('KHACH_HANG'),
      suppliers: countRows_('NHA_CUNG_CAP'),
      invoices: countRows_('HOA_DON_PDF')
    },
    settings: {
      maxPdfMb: settingNumber_('MAX_PDF_MB', 10),
      tonToiThieuMacDinh: settingNumber_('TON_TOI_THIEU_MAC_DINH', 5),
      choPhepSuaGia: settingBool_('CHO_PHEP_SUA_GIA', false),
      choPhepBanVuotTon: settingBool_('CHO_PHEP_BAN_VUOT_TON', false),
      ocrEnabled: settingBool_('OCR_ENABLED', true)
    },
    can: {
      admin: user.isAdmin,
      profit: user.isAdmin,
      delete: user.isAdmin,
      adjustStock: user.isAdmin,
      settings: user.isAdmin,
      backup: user.isAdmin
    }
  };

  // Gộp dữ liệu Dashboard vào lần gọi đầu tiên (nếu trang mở đầu là Tổng quan) để giảm 1 vòng gọi máy chủ.
  if (payload.withDashboard) {
    try {
      var dashParams = { mode: payload.dashboardMode || 'thang_nay' };
      if (payload.dashboardFrom) dashParams.from = payload.dashboardFrom;
      if (payload.dashboardTo) dashParams.to = payload.dashboardTo;
      result.dashboard = getDashboard(dashParams);
    } catch (eDash) {
      result.dashboard = null;
    }
  } else {
    try { CacheService.getScriptCache().put(cacheKey, JSON.stringify(result), 90); } catch (ePut) {}
  }
  return result;
}

function getSettingsPayload() {
  var user = requireUser_();
  var map = getSettingsMap_();
  var props = PropertiesService.getScriptProperties();
  var sheetId = props.getProperty(APP.PROP.SHEET_ID);
  var rootId = props.getProperty(APP.PROP.DRIVE_ROOT_ID);
  var safe = {};
  if (user.isAdmin) {
    safe = map;
  } else {
    ['TEN_CUA_HANG', 'DIA_CHI_CUA_HANG', 'DIEN_THOAI_CUA_HANG', 'MST_CUA_HANG', 'TON_TOI_THIEU_MAC_DINH'].forEach(function (k) {
      if (map[k] !== undefined) safe[k] = map[k];
    });
  }
  return {
    user: user,
    settings: safe,
    meta: APP.SETTING_DEFAULTS.map(function (s) {
      return { khoa: s.khoa, mo_ta: s.mo_ta, nhom: s.nhom };
    }),
    sheetUrl: sheetId ? 'https://docs.google.com/spreadsheets/d/' + sheetId + '/edit' : '',
    driveUrl: rootId ? 'https://drive.google.com/drive/folders/' + rootId : '',
    version: APP.VERSION,
    setupAt: props.getProperty(APP.PROP.SETUP_AT) || ''
  };
}

function saveSettingsPayload(payload) {
  var user = requireAdmin_();
  payload = payload || {};
  var values = payload.settings || {};
  var allowed = {};
  APP.SETTING_DEFAULTS.forEach(function (s) { allowed[s.khoa] = true; });
  var keys = Object.keys(values).filter(function (k) { return allowed[k]; });

  if (values.EMAIL_QUAN_TRI !== undefined) {
    var admins = splitEmails_(values.EMAIL_QUAN_TRI);
    if (!admins.length) throw appError_('VALIDATION', 'Phải có ít nhất một email quản trị viên.');
    var emailRe = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    admins.concat(splitEmails_(values.EMAIL_NHAN_VIEN || '')).forEach(function (e) {
      if (!emailRe.test(e)) throw appError_('VALIDATION', 'Email không hợp lệ: ' + e);
    });
    if (admins.indexOf(String(user.email).toLowerCase()) < 0) {
      throw appError_('VALIDATION', 'Bạn không thể tự xóa quyền quản trị của chính mình. Hãy thêm quản trị viên khác trước.');
    }
  }
  if (values.MAX_PDF_MB !== undefined) {
    var mb = toNumber_(values.MAX_PDF_MB, 0);
    if (mb < 1 || mb > 50) throw appError_('VALIDATION', 'Giới hạn PDF phải từ 1 đến 50 MB.');
  }

  return withLock_(function () {
    keys.forEach(function (k) {
      var v = values[k];
      if (typeof v === 'boolean') v = v ? 'TRUE' : 'FALSE';
      var meta = null;
      for (var i = 0; i < APP.SETTING_DEFAULTS.length; i++) {
        if (APP.SETTING_DEFAULTS[i].khoa === k) { meta = APP.SETTING_DEFAULTS[i]; break; }
      }
      setSetting_(k, String(v === null || v === undefined ? '' : v), meta);
    });
    __settingsCache = null;
    audit_('UPDATE_SETTINGS', 'CAI_DAT', keys);
    return getSettingsPayload();
  });
}
