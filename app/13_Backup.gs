/**
 * Sao lưu dữ liệu định kỳ lên Google Drive (thư mục BACKUP).
 * - Sao lưu bản Google Sheets (bản sao đầy đủ, có thể mở lại)
 * - Xuất thêm JSON toàn bộ dữ liệu để phục hồi/đối chiếu
 * - Tự dọn bản sao lưu cũ hơn 30 ngày
 */

var BACKUP_KEEP_DAYS = 30;

function dailyBackup() {
  if (!isConfigured_()) return { skipped: true, reason: 'Chưa khởi tạo hệ thống' };
  if (!settingBool_('AUTO_BACKUP', true)) return { skipped: true, reason: 'Đã tắt tự động sao lưu' };
  return doBackup_(false);
}

function createBackupNow() {
  requireAdmin_();
  return doBackup_(true);
}

function doBackup_(manual) {
  var props = PropertiesService.getScriptProperties();
  var sheetId = props.getProperty(APP.PROP.SHEET_ID);
  if (!sheetId) throw appError_('SETUP_REQUIRED', 'Chưa có Google Sheets để sao lưu.');
  var folder = getDriveFolder_('BACKUP');
  var stamp = fmtDate_(new Date(), 'yyyyMMdd_HHmmss');
  var baseName = 'PINKMART_BACKUP_' + stamp;
  var files = [];

  // 1) Bản sao Google Sheets
  var copy = DriveApp.getFileById(sheetId).makeCopy(baseName, folder);
  files.push({ type: 'sheet', fileId: copy.getId(), name: copy.getName(), url: 'https://drive.google.com/file/d/' + copy.getId() + '/view' });

  // 2) Bản JSON toàn bộ dữ liệu
  var data = {};
  APP.SHEET_ORDER.forEach(function (name) {
    try { data[name] = stripInternalList_(readRows_(name)); } catch (e) { data[name] = []; }
  });
  var json = JSON.stringify({
    app: APP.NAME,
    version: APP.VERSION,
    exportedAt: nowStr_(),
    sheetId: sheetId,
    data: data
  }, null, 2);
  var jsonBlob = Utilities.newBlob(json, 'application/json', baseName + '.json');
  var jsonFile = folder.createFile(jsonBlob);
  files.push({ type: 'json', fileId: jsonFile.getId(), name: jsonFile.getName(), url: 'https://drive.google.com/file/d/' + jsonFile.getId() + '/view' });

  var removed = pruneBackups_(folder, BACKUP_KEEP_DAYS);
  props.setProperty(APP.PROP.LAST_BACKUP, nowStr_());

  var notify = getSetting_('BACKUP_EMAIL', '');
  if (notify) {
    try {
      MailApp.sendEmail(notify, '[' + APP.STORE_NAME + '] Sao lưu dữ liệu ' + nowStr_(),
        'Đã sao lưu dữ liệu ' + APP.STORE_NAME + '.\nThư mục: ' + folder.getUrl() + '\nBản sao: ' + copy.getName() +
        '\nDữ liệu JSON: ' + jsonFile.getName() + (removed ? '\nĐã dọn ' + removed + ' bản sao lưu cũ.' : ''));
    } catch (e) { /* không chặn sao lưu */ }
  }

  audit_('BACKUP', baseName, { manual: !!manual, removed: removed });
  return {
    ok: true,
    backupName: baseName,
    folderUrl: folder.getUrl ? folder.getUrl() : '',
    files: files,
    removedOld: removed,
    at: nowStr_()
  };
}

function pruneBackups_(folder, keepDays) {
  var removed = 0;
  try {
    var cutoff = new Date().getTime() - keepDays * 86400000;
    var files = folder.getFiles();
    while (files.hasNext()) {
      var f = files.next();
      var name = f.getName();
      if (name.indexOf('PINKMART_BACKUP_') !== 0) continue;
      var created = null;
      try { created = f.getDateCreated().getTime(); } catch (e) { created = null; }
      if (created !== null && created < cutoff) {
        f.setTrashed(true);
        removed++;
      }
    }
  } catch (e) { /* ignore */ }
  return removed;
}

function getBackupStatus() {
  var user = requireUser_();
  var props = PropertiesService.getScriptProperties();
  var folder = null;
  try { folder = getDriveFolder_('BACKUP'); } catch (e) { folder = null; }
  var recent = [];
  if (folder) {
    try {
      var files = folder.getFiles();
      while (files.hasNext() && recent.length < 10) {
        var f = files.next();
        if (f.getName().indexOf('PINKMART_BACKUP_') !== 0) continue;
        recent.push({
          name: f.getName(),
          url: 'https://drive.google.com/file/d/' + f.getId() + '/view',
          createdAt: f.getDateCreated ? fmtDate_(f.getDateCreated(), 'yyyy-MM-dd HH:mm') : ''
        });
      }
    } catch (e) { /* ignore */ }
  }
  recent.sort(function (a, b) { return String(b.createdAt).localeCompare(String(a.createdAt)); });
  return {
    lastBackup: props.getProperty(APP.PROP.LAST_BACKUP) || '',
    autoBackup: settingBool_('AUTO_BACKUP', true),
    folderUrl: folder && folder.getUrl ? folder.getUrl() : '',
    recent: recent,
    keepDays: BACKUP_KEEP_DAYS,
    canRun: user.isAdmin
  };
}
