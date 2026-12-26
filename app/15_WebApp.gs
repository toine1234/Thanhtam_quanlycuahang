/**
 * Web App entry point (Google Apps Script).
 * Triển khai: Deploy → New deployment → Web app.
 */

/**
 * Trên Google Apps Script, các tệp HTML trong thư mục `src/ui` (khi đẩy bằng clasp)
 * có tên đầy đủ là `ui/index`, `ui/styles`…; còn khi chạy local/flat thì tên là `index`.
 * Hàm này thử cả hai cách để luôn tìm thấy tệp.
 */
function htmlFile_(name) {
  var candidates = [name, 'ui/' + name];
  var lastErr = null;
  for (var i = 0; i < candidates.length; i++) {
    try { return HtmlService.createHtmlOutputFromFile(candidates[i]); } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error('Không tìm thấy tệp HTML: ' + name);
}

function doGet(e) {
  var template = null;
  try {
    template = HtmlService.createTemplateFromFile('ui/index');
  } catch (err) {
    template = HtmlService.createTemplateFromFile('index');
  }
  template.appName = APP.STORE_NAME;
  template.appVersion = APP.VERSION;
  template.bootTime = nowStr_();
  return template.evaluate()
    .setTitle(APP.STORE_NAME + ' – Quản lý cửa hàng tạp hóa')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

function include(filename) {
  return htmlFile_(filename).getContent();
}

/**
 * Các trang giao diện được tải theo yêu cầu (lazy-load) sau khi trang Tổng quan hiển thị,
 * giúp HTML ban đầu nhẹ hơn nhiều và giảm thời gian tải lần đầu.
 */
var UI_LAZY_PAGES_ = ['pos', 'invoices', 'products', 'purchases', 'inventory', 'suppliers', 'customers', 'reports', 'settings', 'guide'];

function getUiPages_(payload) {
  requireUser_();
  payload = payload || {};
  var names = (payload.names && payload.names.length) ? payload.names : UI_LAZY_PAGES_;
  var out = {};
  for (var i = 0; i < names.length; i++) {
    var n = String(names[i] || '');
    if (UI_LAZY_PAGES_.indexOf(n) < 0) continue;
    try { out[n] = htmlFile_('page-' + n).getContent(); } catch (e) { /* bỏ qua trang lỗi */ }
  }
  return out;
}

function getWebAppUrl() {
  try { return ScriptApp.getService().getUrl(); } catch (e) { return ''; }
}

/** Menu tiện ích trong Google Sheets. */
function onOpen() {
  try {
    SpreadsheetApp.getUi()
      .createMenu(APP.STORE_NAME)
      .addItem('Mở website quản lý', 'menuOpenWebApp')
      .addItem('Khởi tạo / kiểm tra hệ thống', 'menuSetup')
      .addSeparator()
      .addItem('Sao lưu ngay', 'menuBackup')
      .addToUi();
  } catch (e) { /* không phải spreadsheet container */ }
}

function menuOpenWebApp() {
  var url = getWebAppUrl();
  var html = '<div style="font-family:Arial;padding:16px;color:#454545">' +
    '<h3 style="color:#E88EAD">' + APP.STORE_NAME + '</h3>' +
    (url
      ? '<p>Bấm để mở website:</p><p><a href="' + url + '" target="_blank" style="color:#E88EAD">' + url + '</a></p>'
      : '<p>Chưa có bản triển khai Web App. Vào <b>Deploy → New deployment → Web app</b> để tạo.</p>') +
    '</div>';
  SpreadsheetApp.getUi().showModalDialog(HtmlService.createHtmlOutput(html).setWidth(420).setHeight(180), APP.STORE_NAME);
}

function menuSetup() {
  var info = isConfigured_() ? getSetupInfo_() : setupInitialize({ withDemo: true });
  SpreadsheetApp.getUi().alert(APP.STORE_NAME + ' đã sẵn sàng.\n\nGoogle Sheets: ' + info.sheetUrl +
    (info.driveUrl ? '\nThư mục Drive: ' + info.driveUrl : ''));
}

function menuBackup() {
  var result = createBackupNow();
  SpreadsheetApp.getUi().alert('Đã sao lưu: ' + result.backupName);
}

/** Chạy một lần từ editor để cấp quyền và khởi tạo. */
function firstTimeSetup() {
  var info = setupInitialize({ withDemo: true });
  Logger.log(JSON.stringify(info, null, 2));
  return info;
}
