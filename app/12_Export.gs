/**
 * Xuất báo cáo ra Excel (XLSX) hoặc PDF, lưu vào thư mục BAO_CAO trên Drive.
 */

function exportReport(payload) {
  requireUser_();
  payload = payload || {};
  var report = runReport(payload);
  var format = String(payload.format || 'xlsx').toLowerCase();
  if (['xlsx', 'pdf', 'csv'].indexOf(format) < 0) throw appError_('VALIDATION', 'Định dạng xuất không hợp lệ.');
  var baseName = 'PINKMART_' + report.type + '_' + report.range.from.replace(/-/g, '') + '_' + report.range.to.replace(/-/g, '');
  var blob = null;
  var actualFormat = format;

  if (format === 'pdf') {
    var html = buildReportHtml_(report);
    blob = Utilities.newBlob(html, 'text/html', baseName + '.html').getAs('application/pdf');
    blob.setName(baseName + '.pdf');
  } else if (format === 'xlsx') {
    try {
      blob = buildXlsxBlob_(report, baseName);
    } catch (e) {
      // Dự phòng: CSV mở được bằng Excel
      actualFormat = 'csv';
      blob = Utilities.newBlob(rowsToCsv_(report.columns, report.rows), 'text/csv', baseName + '.csv');
    }
  } else {
    blob = Utilities.newBlob(rowsToCsv_(report.columns, report.rows), 'text/csv', baseName + '.csv');
  }

  var fileName = blob.getName() || baseName;
  var folder = getDriveFolder_('BAO_CAO');
  var saved = folder.createFile(blob);
  var fileId = saved.getId();
  try { if (saved.setSharing) saved.setSharing(DriveApp.Access.PRIVATE, DriveApp.Permission.NONE); } catch (e) { /* ignore */ }

  audit_('EXPORT_REPORT', report.type, { format: actualFormat, file: fileName });

  return {
    fileName: fileName,
    mimeType: blob.getMimeType ? blob.getMimeType() : 'application/octet-stream',
    format: actualFormat,
    requestedFormat: format,
    base64: Utilities.base64Encode(blob.getBytes()),
    fileId: fileId,
    url: fileId ? 'https://drive.google.com/file/d/' + fileId + '/view' : '',
    report: {
      title: report.title, subtitle: report.subtitle, columns: report.columns,
      rows: report.rows, summary: report.summary
    }
  };
}

function buildXlsxBlob_(report, baseName) {
  var ss = SpreadsheetApp.create(baseName);
  var sh = ss.getSheets()[0];
  sh.setName('Bao cao');
  var headers = report.columns.map(function (c) { return c.label; });
  var values = [headers];
  report.rows.forEach(function (row) {
    values.push(report.columns.map(function (c) {
      var v = row[c.key];
      if (c.type === 'money' || c.type === 'number') return v === '' || v === null || v === undefined ? '' : Number(v);
      return v === null || v === undefined ? '' : String(v);
    }));
  });
  sh.getRange(1, 1, values.length, headers.length).setValues(values);
  sh.getRange(1, 1, 1, headers.length).setFontWeight('bold').setBackground('#F8C8DC').setFontColor('#454545');
  try { sh.setFrozenRows(1); } catch (e) { /* ignore */ }
  sh.getRange(1, 1, 1, headers.length).setHorizontalAlignment('center');

  var sumRow = values.length + 2;
  sh.getRange(sumRow, 1, 1, 2).setValues([['Tổng hợp', '']]).setFontWeight('bold');
  (report.summary || []).forEach(function (s, i) {
    sh.getRange(sumRow + 1 + i, 1, 1, 2).setValues([[s.label, s.value]]);
  });

  var url = 'https://docs.google.com/spreadsheets/d/' + ss.getId() + '/export?format=xlsx';
  var resp = UrlFetchApp.fetch(url, {
    headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() },
    muteHttpExceptions: true
  });
  if (!resp || resp.getResponseCode() !== 200) {
    throw new Error('Không xuất được XLSX (mã ' + (resp ? resp.getResponseCode() : 'n/a') + ')');
  }
  var blob = resp.getBlob().setName(baseName + '.xlsx');
  try { DriveApp.getFileById(ss.getId()).setTrashed(true); } catch (e) { /* ignore */ }
  return blob;
}

function buildReportHtml_(report) {
  var shopName = getSetting_('TEN_CUA_HANG', APP.STORE_NAME);
  var shopAddr = getSetting_('DIA_CHI_CUA_HANG', '');
  var shopPhone = getSetting_('DIEN_THOAI_CUA_HANG', '');
  var isMoney = function (v) { return moneyVn_(toNumber_(v)); };
  var fmt = function (v, type) {
    if (v === null || v === undefined || v === '') return '';
    if (type === 'money') return moneyVn_(toNumber_(v));
    if (type === 'number') return String(v);
    if (type === 'percent') return String(v) + '%';
    return String(v);
  };
  var head = report.columns.map(function (c) {
    return '<th class="' + (c.type === 'money' || c.type === 'number' ? 'num' : '') + '">' + escapeHtml_(c.label) + '</th>';
  }).join('');
  var body = report.rows.length
    ? report.rows.map(function (row) {
      return '<tr>' + report.columns.map(function (c) {
        return '<td class="' + (c.type === 'money' || c.type === 'number' ? 'num' : '') + '">' + escapeHtml_(fmt(row[c.key], c.type)) + '</td>';
      }).join('') + '</tr>';
    }).join('')
    : '<tr><td colspan="' + report.columns.length + '" class="empty">Không có dữ liệu trong kỳ</td></tr>';
  var summary = (report.summary || []).map(function (s) {
    var val = s.type === 'money' ? isMoney(s.value) : (s.type === 'percent' ? s.value + '%' : String(s.value));
    return '<div class="sum-item"><span>' + escapeHtml_(s.label) + '</span><b>' + escapeHtml_(val) + '</b></div>';
  }).join('');

  return '<!DOCTYPE html><html lang="vi"><head><meta charset="utf-8"><style>' +
    '@page{size:A4;margin:14mm 10mm}' +
    'body{font-family:Arial,Helvetica,sans-serif;color:#454545;font-size:11px;margin:0}' +
    '.top{display:flex;justify-content:space-between;border-bottom:3px solid #F8C8DC;padding-bottom:8px;margin-bottom:10px}' +
    '.brand{font-size:20px;font-weight:bold;color:#E88EAD;letter-spacing:1px}' +
    '.muted{color:#777;font-size:10px}' +
    'h1{font-size:17px;margin:8px 0 2px;color:#454545}' +
    'h2{font-size:11px;margin:0 0 10px;color:#888;font-weight:normal}' +
    '.summary{display:flex;flex-wrap:wrap;gap:6px;margin:8px 0 12px}' +
    '.sum-item{background:#FFF0F5;border:1px solid #F8C8DC;border-radius:6px;padding:6px 10px;min-width:120px}' +
    '.sum-item span{display:block;font-size:9px;color:#888}.sum-item b{font-size:12px;color:#454545}' +
    'table{width:100%;border-collapse:collapse;margin-top:6px}' +
    'th{background:#F8C8DC;color:#454545;padding:6px 5px;text-align:left;font-size:10px;border:1px solid #EBD0DA}' +
    'td{padding:5px;border:1px solid #E5E5E5;vertical-align:top}' +
    'tr:nth-child(even) td{background:#FFF7FA}' +
    '.num{text-align:right;white-space:nowrap}.empty{text-align:center;color:#999;padding:16px}' +
    '.foot{margin-top:14px;display:flex;justify-content:space-between;font-size:9px;color:#888}' +
    '</style></head><body>' +
    '<div class="top"><div><div class="brand">' + escapeHtml_(shopName) + '</div>' +
    '<div class="muted">' + escapeHtml_(shopAddr) + (shopPhone ? ' · ĐT: ' + escapeHtml_(shopPhone) : '') + '</div></div>' +
    '<div style="text-align:right" class="muted">Ngày xuất: ' + escapeHtml_(formatDateVn_(todayStr_())) + '</div></div>' +
    '<h1>' + escapeHtml_(report.title) + '</h1><h2>' + escapeHtml_(report.subtitle) + '</h2>' +
    '<div class="summary">' + summary + '</div>' +
    '<table><thead><tr>' + head + '</tr></thead><tbody>' + body + '</tbody></table>' +
    '<div class="foot"><span>' + escapeHtml_(shopName) + ' – Quản lý cửa hàng tạp hóa</span><span>Lập bởi: ' + escapeHtml_(report.generatedBy || '') + '</span></div>' +
    '</body></html>';
}
