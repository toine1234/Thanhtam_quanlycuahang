/**
 * QUẢN LÝ HÓA ĐƠN ĐIỆN TỬ PDF
 *
 * - Lưu file PDF gốc lên Google Drive (thư mục HOA_DON_DAU_VAO / HOA_DON_DAU_RA)
 * - Lưu fileId + link xem vào sheet HOA_DON_PDF
 * - Kiểm tra trùng số/ký hiệu trước khi lưu
 * - Trích xuất dữ liệu: ưu tiên XML gốc, sau đó text layer/OCR của PDF
 * - Không tự suy đoán: chỉ điền trường đọc được, trả về danh sách trường thiếu
 */

var INVOICE_TYPES = ['DAU_VAO', 'DAU_RA'];
var INVOICE_STATUS = ['HOAT_DONG', 'NGUNG'];

/* ------------------------------------------------------------------ */
/* Danh sách & chi tiết                                                */
/* ------------------------------------------------------------------ */

function listInvoices(params) {
  requireUser_();
  params = params || {};
  var q = String(params.q || '').trim();
  var loai = String(params.loai || '').trim();
  var status = String(params.trang_thai || '').trim();
  var month = String(params.thang || '').trim(); // yyyy-MM
  var year = String(params.nam || '').trim();
  var range = (params.mode || params.from || params.to) ? resolveRange_(params) : null;

  var items = readRows_('HOA_DON_PDF').filter(function (i) {
    if (loai && i.loai !== loai) return false;
    if (status && i.trang_thai !== status) return false;
    if (month && String(i.ngay_lap).slice(0, 7) !== month) return false;
    if (year && String(i.ngay_lap).slice(0, 4) !== year) return false;
    if (range && !inRange_(i.ngay_lap, range.from, range.to)) return false;
    if (q && !(containsText_(i.so_hoa_don, q) || containsText_(i.ten_nha_cung_cap, q) ||
               containsText_(i.ma_hoa_don_noi_bo, q) || containsText_(i.ma_so_thue_nban, q) ||
               containsText_(i.ghi_chu, q) || containsText_(i.chi_tiet, q))) return false;
    return true;
  }).map(function (i) {
    var o = stripInternal_(i);
    ['tong_tien_truoc_thue', 'tien_thue', 'tong_tien_thanh_toan', 'do_tin_cay'].forEach(function (k) {
      o[k] = toNumber_(o[k]);
    });
    o.items = parseInvoiceItems_(i.chi_tiet);
    o.so_mat_hang = o.items.length;
    delete o.chi_tiet;
    o.co_file = !!o.file_id;
    o.preview_url = o.file_id ? 'https://drive.google.com/file/d/' + o.file_id + '/preview' : '';
    return o;
  });

  items.sort(compareDateDesc_);
  var paged = paginate_(items, params);
  var active = items.filter(function (i) { return i.trang_thai !== 'NGUNG'; });
  paged.summary = {
    count: items.length,
    inputCount: active.filter(function (i) { return i.loai === 'DAU_VAO'; }).length,
    outputCount: active.filter(function (i) { return i.loai === 'DAU_RA'; }).length,
    inputTotal: sumBy_(active.filter(function (i) { return i.loai === 'DAU_VAO'; }), 'tong_tien_thanh_toan'),
    outputTotal: sumBy_(active.filter(function (i) { return i.loai === 'DAU_RA'; }), 'tong_tien_thanh_toan'),
    taxTotal: sumBy_(active, 'tien_thue'),
    missingFile: items.filter(function (i) { return !i.co_file; }).length
  };
  return paged;
}

function getInvoice(payload) {
  requireUser_();
  var ma = String((payload && payload.ma_hoa_don_noi_bo) || '');
  var row = requireRow_('HOA_DON_PDF', 'ma_hoa_don_noi_bo', ma, 'Hóa đơn');
  var o = stripInternal_(row);
  ['tong_tien_truoc_thue', 'tien_thue', 'tong_tien_thanh_toan', 'do_tin_cay'].forEach(function (k) {
    o[k] = toNumber_(o[k]);
  });
  o.items = parseInvoiceItems_(o.chi_tiet);
  o.so_mat_hang = o.items.length;
  delete o.chi_tiet;
  o.preview_url = o.file_id ? 'https://drive.google.com/file/d/' + o.file_id + '/preview' : '';
  o.download_url = o.file_id ? 'https://drive.google.com/uc?export=download&id=' + o.file_id : '';
  return o;
}

/* ------------------------------------------------------------------ */
/* Upload                                                              */
/* ------------------------------------------------------------------ */

function uploadInvoice(payload) {
  var user = requireUser_();
  return withLock_(function () {
    return saveInvoiceInternal_(payload, user.email, user);
  });
}

function saveInvoiceInternal_(payload, email, user) {
  payload = payload || {};
  var meta = payload.meta || {};
  var loai = String(payload.loai || meta.loai || 'DAU_VAO').toUpperCase();
  if (INVOICE_TYPES.indexOf(loai) < 0) throw appError_('VALIDATION', 'Loại hóa đơn không hợp lệ.');

  var base64 = String(payload.base64 || '').replace(/^data:[^;]+;base64,/, '');
  assert_(base64, 'VALIDATION', 'Không nhận được nội dung file PDF.');
  var bytes = Utilities.base64Decode(base64);
  var maxMb = settingNumber_('MAX_PDF_MB', 10);
  var maxBytes = maxMb * 1024 * 1024;
  if (bytes.length > maxBytes) {
    throw appError_('FILE_TOO_LARGE', 'File vượt quá giới hạn ' + maxMb + 'MB. Vui lòng nén hoặc tách file.');
  }
  var mime = String(payload.mimeType || 'application/pdf');
  if (mime !== 'application/pdf') throw appError_('INVALID_FILE', 'Chỉ chấp nhận file PDF.');

  var soHoaDon = String(meta.so_hoa_don || '').trim();
  assert_(soHoaDon, 'VALIDATION', 'Vui lòng nhập số hóa đơn trước khi lưu.');
  var ngayLap = toIsoDate_(meta.ngay_lap) || todayStr_();

  var normalized = {
    loai: loai,
    mau_so: String(meta.mau_so || '').trim(),
    ky_hieu: String(meta.ky_hieu || '').trim(),
    so_hoa_don: soHoaDon,
    ngay_lap: ngayLap,
    ma_so_thue_nban: String(meta.ma_so_thue_nban || '').trim(),
    ten_nha_cung_cap: String(meta.ten_nha_cung_cap || '').trim(),
    ma_ncc: String(meta.ma_ncc || '').trim(),
    tong_tien_truoc_thue: round0_(toNumber_(meta.tong_tien_truoc_thue, 0)),
    tien_thue: round0_(toNumber_(meta.tien_thue, 0)),
    tong_tien_thanh_toan: round0_(toNumber_(meta.tong_tien_thanh_toan, 0)),
    ghi_chu: String(meta.ghi_chu || '').trim()
  };
  if (normalized.tong_tien_thanh_toan === 0) {
    normalized.tong_tien_thanh_toan = normalized.tong_tien_truoc_thue + normalized.tien_thue;
  }

  // Danh sách hàng hóa đọc được từ hóa đơn (tên hàng, ĐVT, số lượng, đơn giá, thành tiền)
  var items = normalizeInvoiceItems_(payload.items !== undefined ? payload.items : meta.items);
  var wantPurchase = payload.createPurchase === true || payload.createPurchase === 'true' || payload.createPurchase === 1;
  var purchasePlan = null;
  if (wantPurchase) {
    if (loai !== 'DAU_VAO') throw appError_('VALIDATION', 'Chỉ hóa đơn đầu vào mới tạo được phiếu nhập hàng.');
    if (!items.length) throw appError_('VALIDATION', 'Chưa có dòng hàng hóa nào để tạo phiếu nhập. Hãy kiểm tra lại danh sách sản phẩm trên hóa đơn.');
    purchasePlan = planInvoicePurchase_(normalized, items);
    if (purchasePlan.supplier && !normalized.ma_ncc) normalized.ma_ncc = purchasePlan.supplier.ma_ncc;
  }

  var duplicate = findDuplicateInvoice_(normalized, loai);
  if (duplicate) {
    if (!payload.allowDuplicate) {
      throw appError_('DUPLICATE_INVOICE',
        'Hóa đơn số ' + soHoaDon + ' (ký hiệu ' + (normalized.ky_hieu || '—') + ') đã tồn tại trong hệ thống với mã ' +
        duplicate.ma_hoa_don_noi_bo + '. Kiểm tra lại trước khi lưu.',
        { existing: stripInternal_(duplicate) });
    }
    if (user && !user.isAdmin) {
      throw appError_('FORBIDDEN_ADMIN', 'Chỉ quản trị viên mới được lưu thêm hóa đơn trùng. Vui lòng kiểm tra và sửa số/ký hiệu hóa đơn.');
    }
  }

  var folder = getInvoiceMonthFolder_(loai, ngayLap);
  var fileName = buildInvoiceFileName_(normalized);
  fileName = ensureUniqueFileName_(folder, fileName);

  var blob = Utilities.newBlob(bytes, 'application/pdf', fileName);
  var file = folder.createFile(blob);
  try {
    if (file.setSharing) file.setSharing(DriveApp.Access.PRIVATE, DriveApp.Permission.NONE);
  } catch (e) { /* Drive có thể chặn; file vẫn mặc định riêng tư */ }

  var fileId = file.getId();
  var fileUrl = 'https://drive.google.com/file/d/' + fileId + '/view';
  var maNoiBo = nextId_('HDPDF', 'HOA_DON_PDF', 'ma_hoa_don_noi_bo', 6);

  appendRow_('HOA_DON_PDF', {
    ma_hoa_don_noi_bo: maNoiBo,
    loai: loai,
    mau_so: normalized.mau_so,
    ky_hieu: normalized.ky_hieu,
    so_hoa_don: normalized.so_hoa_don,
    ngay_lap: normalized.ngay_lap,
    ma_so_thue_nban: normalized.ma_so_thue_nban,
    ten_nha_cung_cap: normalized.ten_nha_cung_cap,
    ma_ncc: normalized.ma_ncc,
    tong_tien_truoc_thue: normalized.tong_tien_truoc_thue,
    tien_thue: normalized.tien_thue,
    tong_tien_thanh_toan: normalized.tong_tien_thanh_toan,
    trang_thai: 'HOAT_DONG',
    file_id: fileId,
    file_url: fileUrl,
    ten_file: fileName,
    nguon_trich_xuat: payload.nguonTrichXuat || meta.nguon_trich_xuat || 'NHAP_TAY',
    do_tin_cay: toNumber_(meta.do_tin_cay, 0),
    ghi_chu: normalized.ghi_chu,
    nguoi_tao: email || currentEmail_(),
    ngay_tao: nowStr_(),
    ngay_cap_nhat: nowStr_(),
    chi_tiet: items.length ? JSON.stringify(items) : '',
    ma_phieu_nhap: ''
  });

  audit_('UPLOAD_INVOICE', maNoiBo, {
    so_hoa_don: soHoaDon, loai: loai, file: fileName, duplicate: !!duplicate, items: items.length
  });

  // Tạo phiếu nhập hàng (cộng tồn kho, cập nhật giá nhập gần nhất, ghi công nợ NCC nếu trả thiếu)
  var stockSummary = null;
  if (purchasePlan) {
    var purchase = executeInvoicePurchase_(purchasePlan, normalized, maNoiBo, email, payload.da_thanh_toan);
    stockSummary = purchase.stock_summary;
    updateByKey_('HOA_DON_PDF', 'ma_hoa_don_noi_bo', maNoiBo, {
      ma_phieu_nhap: purchase.ma_phieu,
      ma_ncc: normalized.ma_ncc || ''
    });
    audit_('CREATE_PURCHASE_FROM_INVOICE', maNoiBo, {
      ma_phieu: purchase.ma_phieu, items: purchasePlan.lines.length, total: purchase.tong_tien
    });
  }
  var savedInvoice = getInvoice({ ma_hoa_don_noi_bo: maNoiBo });
  if (stockSummary) savedInvoice.stock_summary = stockSummary;
  return savedInvoice;
}

function buildInvoiceFileName_(meta) {
  var d = String(meta.ngay_lap || todayStr_()).replace(/-/g, '');
  var ncc = meta.ma_ncc || meta.ma_so_thue_nban || 'NCC';
  var so = meta.so_hoa_don || '000';
  var prefix = meta.loai === 'DAU_RA' ? 'HD' : 'HD';
  var name = prefix + '_' + d + '_' + ncc + '_' + so;
  name = normalizeText_(name).toUpperCase().replace(/[^A-Z0-9_-]+/g, '');
  if (!/\.pdf$/i.test(name)) name += '.pdf';
  return name;
}

function ensureUniqueFileName_(folder, fileName) {
  var base = fileName.replace(/\.pdf$/i, '');
  var candidate = fileName;
  var n = 2;
  while (folder.getFilesByName(candidate).hasNext()) {
    candidate = base + '_' + n + '.pdf';
    n++;
    if (n > 500) break;
  }
  return candidate;
}

function findDuplicateInvoice_(meta, loai, excludeId) {
  var so = normalizeInvoiceNumber_(meta.so_hoa_don);
  if (!so) return null;
  var ky = normalizeInvoiceSymbol_(meta.ky_hieu);
  var mau = String(meta.mau_so || '').replace(/\s+/g, '');
  var rows = readRows_('HOA_DON_PDF');
  for (var i = 0; i < rows.length; i++) {
    var r = rows[i];
    if (excludeId && r.ma_hoa_don_noi_bo === excludeId) continue;
    if (r.trang_thai === 'NGUNG') continue;
    if (String(r.loai) !== String(loai)) continue;
    if (normalizeInvoiceNumber_(r.so_hoa_don) !== so) continue;
    if (ky && normalizeInvoiceSymbol_(r.ky_hieu) !== ky) continue;
    var rMau = String(r.mau_so || '').replace(/\s+/g, '');
    if (mau && rMau && rMau !== mau) continue;
    return r;
  }
  return null;
}

function checkInvoiceDuplicate(payload) {
  requireUser_();
  payload = payload || {};
  var dup = findDuplicateInvoice_(payload, payload.loai || 'DAU_VAO', payload.excludeId);
  return dup ? { duplicate: true, invoice: stripInternal_(dup) } : { duplicate: false };
}

/* ------------------------------------------------------------------ */
/* Cập nhật / ngừng sử dụng                                            */
/* ------------------------------------------------------------------ */

function updateInvoice(payload) {
  var user = requireUser_();
  payload = payload || {};
  var ma = String(payload.ma_hoa_don_noi_bo || '');
  return withLock_(function () {
    var row = requireRow_('HOA_DON_PDF', 'ma_hoa_don_noi_bo', ma, 'Hóa đơn');
    var patch = { ngay_cap_nhat: nowStr_() };
    var fields = ['mau_so', 'ky_hieu', 'so_hoa_don', 'ten_nha_cung_cap', 'ma_ncc', 'ma_so_thue_nban', 'ghi_chu', 'trang_thai'];
    fields.forEach(function (f) {
      if (payload[f] !== undefined) patch[f] = String(payload[f] || '').trim();
    });
    if (payload.ngay_lap !== undefined) patch.ngay_lap = toIsoDate_(payload.ngay_lap);
    ['tong_tien_truoc_thue', 'tien_thue', 'tong_tien_thanh_toan'].forEach(function (f) {
      if (payload[f] !== undefined) patch[f] = round0_(toNumber_(payload[f], 0));
    });
    if (patch.trang_thai && INVOICE_STATUS.indexOf(patch.trang_thai) < 0) {
      throw appError_('VALIDATION', 'Trạng thái hóa đơn không hợp lệ.');
    }
    if (patch.trang_thai && patch.trang_thai !== row.trang_thai && !user.isAdmin) {
      throw appError_('FORBIDDEN_ADMIN', 'Chỉ quản trị viên mới được thay đổi trạng thái hóa đơn.');
    }

    if (patch.so_hoa_don && (patch.so_hoa_don !== row.so_hoa_don || (patch.ky_hieu && patch.ky_hieu !== row.ky_hieu))) {
      var dup = findDuplicateInvoice_({
        so_hoa_don: patch.so_hoa_don,
        ky_hieu: patch.ky_hieu !== undefined ? patch.ky_hieu : row.ky_hieu,
        mau_so: patch.mau_so !== undefined ? patch.mau_so : row.mau_so
      }, row.loai, ma);
      if (dup) {
        throw appError_('DUPLICATE_INVOICE',
          'Số hóa đơn ' + patch.so_hoa_don + ' đã tồn tại (mã ' + dup.ma_hoa_don_noi_bo + ').');
      }
    }
    if (payload.trang_thai === undefined) delete patch.trang_thai;

    var oldItems = parseInvoiceItems_(row.chi_tiet);
    var itemsForSave = payload.items !== undefined ? normalizeInvoiceItems_(payload.items) : oldItems.slice();
    var itemsChanged = JSON.stringify(oldItems) !== JSON.stringify(itemsForSave);
    if (payload.items !== undefined) patch.chi_tiet = itemsForSave.length ? JSON.stringify(itemsForSave) : '';
    else delete patch.chi_tiet;

    var wantPurchase = payload.createPurchase === true || payload.createPurchase === 'true' || payload.createPurchase === 1;
    var wantSync = payload.syncPurchase === true || payload.syncPurchase === 'true' || payload.syncPurchase === 1;
    var plan = null;
    var syncExisting = false;
    var merged = {
      so_hoa_don: patch.so_hoa_don !== undefined ? patch.so_hoa_don : row.so_hoa_don,
      ky_hieu: patch.ky_hieu !== undefined ? patch.ky_hieu : row.ky_hieu,
      mau_so: patch.mau_so !== undefined ? patch.mau_so : row.mau_so,
      ngay_lap: patch.ngay_lap !== undefined ? patch.ngay_lap : row.ngay_lap,
      ma_ncc: patch.ma_ncc !== undefined ? patch.ma_ncc : row.ma_ncc,
      ma_so_thue_nban: patch.ma_so_thue_nban !== undefined ? patch.ma_so_thue_nban : row.ma_so_thue_nban,
      ten_nha_cung_cap: patch.ten_nha_cung_cap !== undefined ? patch.ten_nha_cung_cap : row.ten_nha_cung_cap
    };
    function adoptPlanSupplier_() {
      if (plan && plan.supplier && !merged.ma_ncc) {
        merged.ma_ncc = plan.supplier.ma_ncc;
        patch.ma_ncc = merged.ma_ncc;
      }
    }
    if (wantPurchase) {
      if (row.loai !== 'DAU_VAO') throw appError_('VALIDATION', 'Chỉ hóa đơn đầu vào mới tạo được phiếu nhập hàng.');
      if (row.ma_phieu_nhap) throw appError_('PURCHASE_EXISTS', 'Hóa đơn này đã tạo phiếu nhập ' + row.ma_phieu_nhap + ' trước đó.');
      if (row.trang_thai === 'NGUNG' || patch.trang_thai === 'NGUNG') {
        throw appError_('VALIDATION', 'Hóa đơn đang ngừng sử dụng. Hãy kích hoạt lại trước khi tạo phiếu nhập.');
      }
      if (!itemsForSave.length) throw appError_('VALIDATION', 'Chưa có dòng hàng hóa nào để tạo phiếu nhập.');
      plan = planInvoicePurchase_(merged, itemsForSave);
      adoptPlanSupplier_();
    } else if (wantSync && itemsChanged) {
      if (row.loai !== 'DAU_VAO') throw appError_('VALIDATION', 'Chỉ hóa đơn đầu vào mới đồng bộ được tồn kho.');
      if (row.trang_thai === 'NGUNG' || patch.trang_thai === 'NGUNG') {
        throw appError_('VALIDATION', 'Hóa đơn đang ngừng sử dụng. Hãy kích hoạt lại trước khi cập nhật tồn kho.');
      }
      if (row.ma_phieu_nhap) {
        if (!itemsForSave.length) {
          throw appError_('VALIDATION', 'Hóa đơn đã nhập kho cần giữ lại ít nhất một dòng hàng hóa. Hãy thêm dòng hoặc hủy phiếu nhập trước.');
        }
        var linked = findRow_('NHAP_HANG', 'ma_phieu', row.ma_phieu_nhap);
        if (!linked) throw appError_('NOT_FOUND', 'Không tìm thấy phiếu nhập ' + row.ma_phieu_nhap + ' đã liên kết với hóa đơn.');
        if (linked.trang_thai === 'HUY') {
          throw appError_('PURCHASE_CANCELLED',
            'Phiếu nhập ' + row.ma_phieu_nhap + ' đã bị hủy nên không thể đồng bộ tồn kho. Hãy liên hệ quản trị viên để xử lý.');
        }
        plan = planInvoicePurchase_(merged, itemsForSave);
        adoptPlanSupplier_();
        syncExisting = true;
      } else if (itemsForSave.length) {
        // Hóa đơn chưa nhập kho: tự tạo phiếu nhập khi người dùng thêm/sửa hàng hóa
        plan = planInvoicePurchase_(merged, itemsForSave);
        adoptPlanSupplier_();
      }
    }

    var stockSummary = null;
    if (plan && syncExisting) {
      var synced = syncInvoicePurchase_(row.ma_phieu_nhap, plan, merged, ma, user.email);
      stockSummary = synced.stock_summary;
    }
    updateRow_('HOA_DON_PDF', row._row, patch);
    if (plan && !syncExisting) {
      var purchase = executeInvoicePurchase_(plan, merged, ma, user.email, payload.da_thanh_toan);
      stockSummary = purchase.stock_summary;
      updateByKey_('HOA_DON_PDF', 'ma_hoa_don_noi_bo', ma, { ma_phieu_nhap: purchase.ma_phieu, ma_ncc: merged.ma_ncc || '' });
      audit_('CREATE_PURCHASE_FROM_INVOICE', ma, { ma_phieu: purchase.ma_phieu, items: plan.lines.length, total: purchase.tong_tien });
    } else if (plan && syncExisting) {
      audit_('SYNC_PURCHASE_FROM_INVOICE', ma, { ma_phieu: row.ma_phieu_nhap, items: plan.lines.length, total: stockSummary ? stockSummary.total : 0 });
    }
    audit_('UPDATE_INVOICE', ma, { fields: Object.keys(patch), items: itemsForSave.length });
    var out = getInvoice({ ma_hoa_don_noi_bo: ma });
    if (stockSummary) out.stock_summary = stockSummary;
    return out;
  });
}

function setInvoiceStatus(payload) {
  requireAdmin_();
  payload = payload || {};
  var ma = String(payload.ma_hoa_don_noi_bo || '');
  var status = String(payload.trang_thai || '');
  assert_(INVOICE_STATUS.indexOf(status) >= 0, 'VALIDATION', 'Trạng thái không hợp lệ.');
  return withLock_(function () {
    var row = requireRow_('HOA_DON_PDF', 'ma_hoa_don_noi_bo', ma, 'Hóa đơn');
    updateRow_('HOA_DON_PDF', row._row, {
      trang_thai: status,
      ghi_chu: payload.ly_do ? appendNote_(row.ghi_chu, (status === 'NGUNG' ? 'Ngừng sử dụng: ' : 'Kích hoạt lại: ') + payload.ly_do) : row.ghi_chu,
      ngay_cap_nhat: nowStr_()
    });
    audit_(status === 'NGUNG' ? 'ARCHIVE_INVOICE' : 'RESTORE_INVOICE', ma, { ly_do: payload.ly_do || '' });
    return getInvoice({ ma_hoa_don_noi_bo: ma });
  });
}

/**
 * Xóa liên kết file trên hệ thống nhưng KHÔNG xóa file gốc trong Drive.
 * Dùng khi file bị thay thế hoặc gắn nhầm.
 */
function unlinkInvoiceFile(payload) {
  requireAdmin_();
  var ma = String((payload && payload.ma_hoa_don_noi_bo) || '');
  return withLock_(function () {
    var row = requireRow_('HOA_DON_PDF', 'ma_hoa_don_noi_bo', ma, 'Hóa đơn');
    if (!row.file_id) throw appError_('NO_FILE_LINKED', 'Hóa đơn này không còn liên kết file để xóa.');
    var oldFile = row.ten_file || row.file_id;
    updateRow_('HOA_DON_PDF', row._row, {
      file_id: '',
      file_url: '',
      trang_thai: 'NGUNG',
      ghi_chu: appendNote_(row.ghi_chu, 'Đã xóa liên kết file (' + oldFile + '); file gốc vẫn được giữ trong Drive.'),
      ngay_cap_nhat: nowStr_()
    });
    audit_('UNLINK_INVOICE', ma, { old_file: oldFile });
    return getInvoice({ ma_hoa_don_noi_bo: ma });
  });
}

/* ------------------------------------------------------------------ */
/* Trích xuất dữ liệu                                                  */
/* ------------------------------------------------------------------ */

var INVOICE_FIELD_LABELS = {
  so_hoa_don: 'Số hóa đơn',
  ngay_lap: 'Ngày lập',
  ten_nha_cung_cap: 'Tên nhà cung cấp',
  ma_so_thue_nban: 'Mã số thuế',
  tong_tien_truoc_thue: 'Tổng tiền trước thuế',
  tien_thue: 'Thuế GTGT',
  tong_tien_thanh_toan: 'Tổng tiền thanh toán',
  mau_so: 'Mẫu số',
  ky_hieu: 'Ký hiệu'
};

function extractInvoice(payload) {
  requireUser_();
  payload = payload || {};

  if (payload.xml && String(payload.xml).trim()) {
    return extractFromXml_(String(payload.xml));
  }

  var base64 = String(payload.base64 || '').replace(/^data:[^;]+;base64,/, '');
  var blob = null;
  if (base64) {
    blob = Utilities.newBlob(Utilities.base64Decode(base64), payload.mimeType || 'application/pdf', payload.fileName || 'invoice.pdf');
  } else if (payload.fileId) {
    try {
      blob = DriveApp.getFileById(payload.fileId).getBlob();
    } catch (e) {
      throw appError_('FILE_NOT_FOUND', 'Không tìm thấy file trên Drive hoặc bạn không có quyền truy cập.');
    }
  } else {
    throw appError_('VALIDATION', 'Thiếu file PDF hoặc dữ liệu XML để đọc.');
  }
  return extractFromPdf_(blob);
}

/* ------------------------------------------------------------------ */
/* Đọc hóa đơn từ XML gốc                                              */
/* ------------------------------------------------------------------ */

function xmlNormTag_(name) {
  var s = String(name || '');
  var c = s.lastIndexOf(':');
  if (c >= 0) s = s.slice(c + 1);
  return s.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function extractFromXml_(xmlText) {
  var doc;
  try {
    doc = XmlService.parse(xmlText);
  } catch (e) {
    throw appError_('INVALID_XML', 'File XML không hợp lệ hoặc bị lỗi cấu trúc.');
  }
  var root = doc.getRootElement();
  var all = [];
  collectXmlElements_(root, all);

  function norm(s) { return xmlNormTag_(s); }
  function textOf(el) { try { return String(el.getText() || '').trim(); } catch (e) { return ''; } }
  function findText(candidates) {
    var set = {};
    candidates.forEach(function (c) { set[norm(c)] = true; });
    for (var i = 0; i < all.length; i++) {
      if (set[norm(all[i].getName())]) {
        var t = textOf(all[i]);
        if (t) return t;
      }
    }
    return '';
  }

  // Ưu tiên khối người bán nếu có
  var sellerBlock = null;
  var sellerNames = ['nban', 'nguoiban', 'seller', 'nguoicungcap', 'nhacungcap'];
  for (var i = 0; i < all.length; i++) {
    if (sellerNames.indexOf(norm(all[i].getName())) >= 0) { sellerBlock = all[i]; break; }
  }
  var sellerChildren = [];
  if (sellerBlock) collectXmlElements_(sellerBlock, sellerChildren);
  function findSellerText(candidates) {
    if (sellerChildren.length) {
      var set = {};
      candidates.forEach(function (c) { set[norm(c)] = true; });
      for (var k = 0; k < sellerChildren.length; k++) {
        if (set[norm(sellerChildren[k].getName())]) {
          var t = textOf(sellerChildren[k]);
          if (t) return t;
        }
      }
    }
    return findText(candidates);
  }

  var fields = {};
  fields.so_hoa_don = findText(['SoHoaDon', 'InvoiceNo', 'InvoiceNumber', 'SoHD', 'SoHoaDonDienTu']);
  fields.mau_so = findText(['MauSo', 'MauSoHoaDon', 'InvoiceTemplate', 'TemplateCode', 'KHMSHDon']);
  fields.ky_hieu = findText(['KyHieu', 'KyHieuHoaDon', 'InvoiceSeries', 'SerialNo', 'KyHieuMauSo', 'KHHDon']);
  var ngayRaw = findText(['NgayLap', 'NgayHoaDon', 'NLap', 'InvoiceDate', 'NgayLapHoaDon', 'NgayKy']);
  fields.ngay_lap = ngayRaw ? toIsoDate_(ngayRaw) : '';
  fields.ten_nha_cung_cap = findSellerText(['TenNguoiBan', 'TenNhaCungCap', 'TenDonVi', 'SellerName', 'Ten']);
  fields.ma_so_thue_nban = findSellerText(['MST', 'MaSoThue', 'TaxCode', 'MSTNguoiBan', 'MaSoThueNguoiBan']);
  fields.tong_tien_truoc_thue = parseMoneyText_(findText(['TongTienChuaThue', 'TongTienHang', 'TongTienTruocThue', 'TotalAmountWithoutTax', 'TgTienHang', 'TongCongTienHang']));
  fields.tien_thue = parseMoneyText_(findText(['TienThueGTGT', 'TongTienThue', 'TaxAmount', 'TienThue', 'TongThue', 'TgTThue']));
  fields.tong_tien_thanh_toan = parseMoneyText_(findText(['TongTienThanhToan', 'TongCong', 'TongTien', 'TotalAmount', 'TongTienSauThue', 'TgTTTBSo']));

  var items = extractItemsFromXml_(all);
  return finalizeExtraction_(fields, 'XML', '', items, []);
}

function collectXmlElements_(element, out) {
  out.push(element);
  var children = element.getChildren();
  for (var i = 0; i < children.length; i++) collectXmlElements_(children[i], out);
}

/** Đọc danh sách hàng hóa từ XML hóa đơn điện tử (HHDVu / ChiTiet / MatHang...). */
function extractItemsFromXml_(all) {
  var ITEM_TAGS = ['hhdvu', 'hhdv', 'chitiethoadon', 'chitiethd', 'mathang', 'hanghoa', 'sanpham', 'item', 'lineitem', 'productline', 'detailitem', 'chitiet'];
  var out = [];
  for (var idx = 0; idx < all.length; idx++) {
    var el = all[idx];
    var tag = xmlNormTag_(el.getName());
    if (ITEM_TAGS.indexOf(tag) < 0) continue;

    // Bỏ qua nút cha bao quanh một nút hàng hóa khác (tránh đọc trùng)
    var descendants = [];
    collectXmlElements_(el, descendants);
    var hasNestedItem = false;
    for (var d = 1; d < descendants.length; d++) {
      var dt = xmlNormTag_(descendants[d].getName());
      if (ITEM_TAGS.indexOf(dt) >= 0) { hasNestedItem = true; break; }
    }
    if (hasNestedItem) continue;

    var map = {};
    for (var k = 1; k < descendants.length; k++) {
      var nameKey = xmlNormTag_(descendants[k].getName());
      var t = '';
      try { t = String(descendants[k].getText() || '').trim(); } catch (e) { t = ''; }
      if (!t) continue;
      if (map[nameKey] === undefined) map[nameKey] = t;
    }
    function pick(cands) {
      for (var c = 0; c < cands.length; c++) {
        if (map[cands[c]] !== undefined && String(map[cands[c]]).trim() !== '') return String(map[cands[c]]).trim();
      }
      return '';
    }
    var ten = pick(['ten', 'tenhang', 'tenhhdvu', 'tenhanghoa', 'tensanpham', 'tenmathang', 'tendichvu', 'tenvattu', 'tengoi', 'productname', 'itemname', 'name']);
    if (!ten) continue;
    var ma = pick(['ma', 'mahang', 'masp', 'mahanghoa', 'code', 'sku', 'productcode']);
    var dvt = pick(['dvtinh', 'donvitinh', 'dvt', 'donvi', 'unit', 'unitname']);
    var qtyRaw = pick(['sluong', 'soluong', 'soluongban', 'quantity', 'qty', 'sl']);
    var priceRaw = pick(['dgia', 'dongia', 'giaban', 'unitprice', 'price', 'gia']);
    var amountRaw = pick(['thtien', 'thanhtien', 'thanhtoan', 'amount', 'linetotal', 'total', 'tongtien', 'tien', 'giatri']);
    var taxRaw = pick(['tsuat', 'thuesuat', 'taxrate', 'vat', 'vatrate', 'thue', 'thuegtgt']);
    var qty = parseQtyValue_(qtyRaw);
    if (qty === null || qty <= 0) continue; // dòng không có số lượng (vd: dòng tổng) thì bỏ qua
    var priceNum = parseMoneyText_(priceRaw);
    var amountNum = parseMoneyText_(amountRaw);
    var price = priceNum === null ? 0 : round0_(priceNum);
    var amount = amountNum === null ? round0_(qty * price) : round0_(amountNum);
    if (price < 0) price = 0;
    out.push({
      ten_hang: ten,
      ma_hang: ma,
      don_vi_tinh: dvt,
      so_luong: qty,
      don_gia: price,
      thanh_tien: amount,
      thue_suat: taxRaw,
      ma_sp: ''
    });
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Đọc hóa đơn từ PDF (text layer / OCR)                               */
/* ------------------------------------------------------------------ */

/** Xuất nội dung text của Google Docs tạm (kết quả OCR/chuyển đổi PDF) qua Drive API v3. */
function exportDriveDocText_(fileId) {
  var text = '';
  if (!fileId) return text;
  try {
    var resp = UrlFetchApp.fetch(
      'https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(fileId) + '/export?mimeType=' + encodeURIComponent('text/plain'),
      {
        headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() },
        muteHttpExceptions: true
      }
    );
    if (resp.getResponseCode() >= 200 && resp.getResponseCode() < 300) {
      text = String(resp.getContentText() || '');
    }
  } catch (e) { /* thử cách dự phòng bên dưới */ }
  if (!text || !text.trim()) {
    // Dự phòng cho môi trường local/mock hoặc tài khoản không gọi được Drive API v3.
    try { text = DriveApp.getFileById(fileId).getAs('text/plain').getDataAsString(); } catch (e2) { /* ignore */ }
  }
  return String(text || '');
}

function extractFromPdf_(blob) {
  if (!settingBool_('OCR_ENABLED', true)) {
    throw appError_('OCR_DISABLED', 'Tính năng đọc dữ liệu PDF đang tắt trong Cài đặt. Bạn có thể nhập thông tin hóa đơn bằng tay.');
  }

  // 1) Đọc text layer trực tiếp trong script (không gọi mạng, không bị giới hạn OCR của Drive).
  var localText = '';
  var localParsed = null;
  try {
    var bytes = blob.getBytes();
    if (bytes && bytes.length) localText = extractPdfTextLocal_(bytes);
    if (localText && localText.trim()) {
      localParsed = parseInvoiceText_(localText, 'PDF_TEXT');
      if ((localParsed.found && localParsed.found.length) || (localParsed.items && localParsed.items.length)) {
        return localParsed;
      }
    }
  } catch (eLocal) {
    localText = '';
    localParsed = null;
  }

  // 2) PDF không có text layer (hoặc text layer không nhận dạng được) → dự phòng OCR/chuyển đổi của Drive.
  var text = '';
  var docId = '';
  try {
    // Tạo tài liệu Google Docs tạm từ PDF (bật OCR + convert) để lấy text layer/OCR.
    var docFile = Drive.Files.insert(
      { title: APP.STORE_NAME + '_OCR_' + new Date().getTime() + '_' + Math.floor(Math.random() * 100000), mimeType: 'application/pdf' },
      blob,
      { ocr: true, convert: true }
    );
    docId = docFile && docFile.id;
    if (!docId) throw new Error('Drive không trả về mã tài liệu tạm.');
    text = exportDriveDocText_(docId);
    if (!text || !text.trim()) throw new Error('Tài liệu tạm không có nội dung text (PDF có thể là ảnh scan không nhận dạng được).');
  } catch (e) {
    if (localParsed && ((localParsed.found && localParsed.found.length) || (localParsed.items && localParsed.items.length))) return localParsed;
    throw appError_('OCR_UNAVAILABLE',
      'Không đọc được nội dung PDF. PDF có thể là ảnh scan (không có lớp văn bản) và dịch vụ OCR của Google tạm thời quá tải, hoặc file bị lỗi. ' +
      'Hãy thử lại sau ít phút, hoặc nhập thông tin hóa đơn bằng tay / dán XML gốc. Chi tiết: ' + e);
  } finally {
    if (docId) { try { DriveApp.getFileById(docId).setTrashed(true); } catch (e3) { /* ignore */ } }
  }
  return parseInvoiceText_(text, 'PDF_TEXT');
}

function normalizeInvoiceNumber_(s) {
  return String(s || '').replace(/\s+/g, '').toUpperCase();
}

function normalizeInvoiceSymbol_(s) {
  return String(s || '').replace(/\s+/g, '').toUpperCase();
}

function looksLikeInvoiceNumber_(tok, allowSingle) {
  var t = normalizeInvoiceNumber_(tok);
  var minLen = allowSingle ? 1 : 2;
  if (!t || t.length < minLen || t.length > 30) return false;
  if (!/\d/.test(t)) return false;
  if (!/^[A-Z0-9][A-Z0-9\-\/]*$/.test(t)) return false;
  if (/^\d{1,2}[\/.\-]\d{1,2}[\/.\-]\d{2,4}$/.test(t)) return false;
  return true;
}

/** Đọc số hóa đơn từ text OCR/PDF: hỗ trợ "Số: 123", "Số (No.): 123", "Số hoá đơn (No):123" và kiểu OCR "123Số:". */
function findInvoiceNumberFromLines_(lines) {
  for (var i = 0; i < lines.length; i++) {
    var raw = String(lines[i] || '');
    var n = normalizeText_(raw);
    // Bỏ "mẫu số" để không nhầm với nhãn số hóa đơn.
    n = n.replace(/\bmau\s*so\s*:?/g, ' ');
    var reAfter = /(?:so\s*hoa\s*don(?:\s*dien\s*tu)?|so\s*hdon|so\s*hd|invoice\s*no\.?|so)\s*(?:\(\s*no\.?\s*\)|no\.?)?\s*[:#]\s*([a-z0-9][a-z0-9\-\/]{0,29})/g;
    var m;
    while ((m = reAfter.exec(n)) !== null) {
      if (looksLikeInvoiceNumber_(m[1], true)) return normalizeInvoiceNumber_(m[1]);
    }
    // Kiểu OCR đặt số trước nhãn: "32293341 GIÁ TRỊ GIA TĂNGSố:" hoặc "32293341Số:".
    var mRev = n.match(/^([a-z0-9][a-z0-9\-\/]{1,29})\s*[^:]{0,55}?so\s*:/);
    if (mRev && looksLikeInvoiceNumber_(mRev[1])) return normalizeInvoiceNumber_(mRev[1]);
    // Một số mẫu PDF đặt "Số:" và số trên dòng kế tiếp.
    if (/(?:^|\s)so\s*(?:\(\s*no\.?\s*\))?\s*:?\s*$/.test(n)) {
      for (var j = i + 1; j < lines.length && j <= i + 2; j++) {
        var next = normalizeText_(lines[j]).trim();
        if (!next) continue;
        if (looksLikeInvoiceNumber_(next.split(/\s+/)[0], true)) return normalizeInvoiceNumber_(next.split(/\s+/)[0]);
        break;
      }
    }
  }
  return '';
}

/** Đọc ký hiệu hóa đơn ("1K26TAC", "C26TAA", "1/26E"...) mà không cắt mất ký tự đầu. */
function findInvoiceSymbolFromText_(text) {
  var raw = String(text || '');
  var colon = raw.indexOf(':');
  var part = colon >= 0 ? raw.slice(colon + 1) : raw;
  var tokens = part.trim().split(/\s+/).filter(Boolean);
  function cleanTok(t) { return String(t || '').replace(/^[^A-Za-z0-9\/-]+|[^A-Za-z0-9\/-]+$/g, '').toUpperCase(); }
  for (var i = 0; i < tokens.length; i++) {
    for (var k = 1; k <= 2 && i + k <= tokens.length; k++) {
      var compact = '';
      for (var t = 0; t < k; t++) compact += cleanTok(tokens[i + t]);
      compact = compact.replace(/\s+/g, '');
      if (/^[A-Z0-9][A-Z0-9\/-]{2,15}$/.test(compact) && /[A-Z]/.test(compact) && /\d/.test(compact)) return compact;
    }
  }
  return '';
}

function isoDateFromDmy_(d, m, y) {
  var day = Number(d), month = Number(m), year = Number(y);
  if (!(day >= 1 && day <= 31 && month >= 1 && month <= 12 && year >= 1900 && year <= 2200)) return '';
  return year + '-' + pad2_(month) + '-' + pad2_(day);
}

function extractInvoiceDateFromLines_(lines, flatNorm) {
  // "Ngày (Date) 21 tháng (month) 12 năm (year) 2026" / "Ngày 21 tháng 12 năm 2026"
  var mText = String(flatNorm || '').match(/ngay\s*(?:\([^)]*\))?\s*:?\s*(\d{1,2})\s*thang\s*(?:\([^)]*\))?\s*:?\s*(\d{1,2})\s*nam\s*(?:\([^)]*\))?\s*:?\s*(\d{4})/);
  if (mText) {
    var isoText = isoDateFromDmy_(mText[1], mText[2], mText[3]);
    if (isoText) return isoText;
  }
  var best = '', bestScore = -1;
  for (var i = 0; i < lines.length; i++) {
    var line = String(lines[i] || '');
    var n = normalizeText_(line);
    if (/han\s*thanh\s*toan|ngay\s*giao|ngay\s*thanh\s*toan|ngay\s*den\s*han/.test(n)) continue;
    var score = -1;
    if (/ngay\s*lap|ngay\s*hoa\s*don|ngay\s*xuat\s*hoa\s*don/.test(n)) score = 3;
    else if (/ngay\s*[/.\-]\s*thang\s*[/.\-]\s*nam/.test(n)) score = 3;
    else if (/(^|\s)ngay\s*:/.test(n)) score = 2;
    else if (/(^|\s)ngay\s+\d{1,2}\s*[\/.\-]/.test(n)) score = 2;
    else if (/(^|\s)ngay\s*(?:\([^)]*\))?\s*:?\s*\d{1,2}\s*thang/.test(n)) score = 3;
    else if (/ky\s*ngay|ngay\s*ky/.test(n)) score = 1;
    if (score < 0 || score <= bestScore) continue;
    var m = line.match(/(\d{1,2})\s*[\/.\-]\s*(\d{1,2})\s*[\/.\-]\s*(\d{4})/);
    if (!m) continue;
    var iso = isoDateFromDmy_(m[1], m[2], m[3]);
    if (iso) { best = iso; bestScore = score; }
  }
  return best;
}

function stripTrailingAddress_(s) {
  var raw = String(s || '').trim();
  var n = normalizeText_(raw);
  var m = n.match(/\s+(?:dia\s*chi|d\/c|dc|address)\s*:?/);
  if (m && m.index > 0) raw = raw.slice(0, m.index);
  return raw.replace(/[\s,;:\-]+$/g, '').trim();
}

function lineMoneyList_(line) {
  if (!line) return [];
  var out = [];
  var matches = String(line).match(/\d[\d.,]*%?/g) || [];
  for (var i = 0; i < matches.length; i++) {
    if (/%$/.test(matches[i])) continue; // "8%", "0%" không phải số tiền
    var n = parseMoneyText_(matches[i]);
    if (n !== null && n >= 0) out.push(n);
  }
  return out;
}

function lineLastMoney_(line) {
  var list = lineMoneyList_(line);
  return list.length ? list[list.length - 1] : null;
}

/** Tìm số tiền của nhãn tổng tiền: đọc cùng dòng hoặc khối số liệu ngay sau nhãn (bảng tổng hợp thuế). */
function findMoneyByLabels_(lines, normLines, labels, excludeWords) {
  for (var i = 0; i < lines.length; i++) {
    var n = normLines[i] || '';
    var matched = false;
    for (var l = 0; l < labels.length; l++) {
      if (n.indexOf(labels[l]) >= 0) { matched = true; break; }
    }
    if (!matched) continue;
    var excluded = false;
    for (var e = 0; excludeWords && e < excludeWords.length; e++) {
      if (n.indexOf(excludeWords[e]) >= 0) { excluded = true; break; }
    }
    if (excluded) continue;
    var same = lineLastMoney_(lines[i]);
    if (same !== null) return same;
    var found = null, scanned = false;
    for (var j = i + 1; j < lines.length && j <= i + 18; j++) {
      var c = cleanItemLine_(lines[j]);
      if (!c) continue;
      if (!isAllNumericLine_(c)) break;
      var v = lineLastMoney_(c);
      if (v !== null) { found = v; scanned = true; }
    }
    if (scanned && found !== null) return found;
  }
  return null;
}

function parseInvoiceText_(rawText, source) {
  var text = String(rawText || '').replace(/\u00a0/g, ' ');
  var lines = text.split(/\r?\n/).map(function (l) { return l.trim(); }).filter(function (l) { return l.length > 0; });
  var normLines = lines.map(function (l) { return normalizeText_(l); });
  var flat = lines.join(' ');
  var flatNorm = normalizeText_(flat);
  var fields = {};

  function findLine(keywords) {
    for (var i = 0; i < lines.length; i++) {
      var n = normLines[i];
      for (var k = 0; k < keywords.length; k++) {
        if (n.indexOf(normalizeText_(keywords[k])) >= 0) return lines[i];
      }
    }
    return '';
  }

  // Số hóa đơn
  var so = findInvoiceNumberFromLines_(lines);
  if (!so) {
    var mSo = flatNorm.match(/(?:so\s*hoa\s*don(?:\s*dien\s*tu)?|so\s*hdon|so\s*hd|invoice\s*no\.?|so)\s*[:#]\s*([a-z0-9][a-z0-9\-\/]{1,29})/);
    if (mSo && looksLikeInvoiceNumber_(mSo[1])) so = normalizeInvoiceNumber_(mSo[1]);
  }
  if (so) fields.so_hoa_don = so;

  // Ngày lập (ưu tiên "Ngày lập"/"Ngày:"; bỏ qua "Hạn thanh toán", "Ngày giao"…)
  var dateIso = extractInvoiceDateFromLines_(lines, flatNorm);
  if (dateIso) fields.ngay_lap = dateIso;

  // Nhà cung cấp / người bán
  var sellerLine = findLine(['Tên người bán', 'Tên đơn vị bán', 'Nhà cung cấp', 'Đơn vị bán hàng', 'Seller']);
  if (sellerLine) {
    var idxLine = lines.indexOf(sellerLine);
    var seller = '';
    // Ưu tiên ô có nhãn "Đơn vị bán hàng (Seller): <tên>" (kể cả khi tên nằm ở ô bên trái của bảng 2 cột).
    var sellerCells = sellerLine.split(/\t+/);
    for (var sc = 0; sc < sellerCells.length && !seller; sc++) {
      var cell = String(sellerCells[sc] || '').trim();
      if (!cell) continue;
      var cellColon = cell.indexOf(':');
      var cellVal = cellColon >= 0 ? cell.slice(cellColon + 1).trim() : cell;
      var cellNorm = normalizeText_(cellVal);
      if (!cellVal) continue;
      if (cellColon < 0 && (cellNorm === 'don vi ban hang' || cellNorm === 'ten nguoi ban' || cellNorm === 'nha cung cap' ||
          /^(don vi ban hang|ten nguoi ban|nha cung cap)\s*\(/.test(cellNorm) || cellNorm === 'seller')) continue;
      if (/^(ten nguoi ban|ten don vi ban|nha cung cap|don vi ban hang|seller)\b/.test(cellNorm) && cellColon < 0) continue;
      seller = cellVal;
    }
    // Một số mẫu đặt tên NCC ở dòng ngay sau nhãn (không cùng dòng).
    if (!seller) {
      var nextSeller = String(lines[idxLine + 1] || '').trim();
      if (nextSeller && !/^(dia\s*chi|address|ma\s*so\s*thue|mst|dien\s*thoai|tel)\b/.test(normalizeText_(nextSeller))) {
        seller = nextSeller;
      }
    }
    seller = seller.replace(/^[:\-\s]+/, '').trim();
    if (seller && normalizeText_(seller) !== normalizeText_(sellerLine)) {
      fields.ten_nha_cung_cap = seller;
    }
  }
  if (!fields.ten_nha_cung_cap) {
    // Mẫu hóa đơn điện tử phổ biến: tên người bán nằm ngay trên tiêu đề "HÓA ĐƠN".
    for (var hi = 1; hi < lines.length; hi++) {
      var hn = normLines[hi];
      if (!/^hoa\s*don(?:\s|$)/.test(hn)) continue;
      for (var hp = hi - 1; hp >= 0 && hp >= hi - 3; hp--) {
        var cand = stripTrailingAddress_(lines[hp]);
        if (cand && cand.length >= 3 && !/^hoa\s*don$/.test(normalizeText_(cand))) {
          fields.ten_nha_cung_cap = cand;
          break;
        }
      }
      if (fields.ten_nha_cung_cap) break;
    }
  }
  if (!fields.ten_nha_cung_cap) {
    var cnLine = findLine(['Tên CN']);
    if (cnLine) {
      var cnIdx = lines.indexOf(cnLine);
      // Bảng 2 cột (Bách Hóa Xanh): ô trái là "Tên CN: ...", ô phải là nhãn người mua → chỉ lấy ô trái.
      var cnFirstCell = String(cnLine).split(/\t+/)[0];
      var cnColon = cnFirstCell.indexOf(':');
      var cn = cnColon >= 0 ? cnFirstCell.slice(cnColon + 1).trim() : '';
      if (cn) {
        // Tên CN có thể xuống dòng, vẫn nằm ở ô trái của các dòng kế tiếp.
        for (var cnNext = cnIdx + 1; cnNext < lines.length && cnNext <= cnIdx + 3; cnNext++) {
          var contCell = String(lines[cnNext] || '').split(/\t+/)[0].trim();
          if (!contCell || contCell.indexOf(':') >= 0) break;
          if (/^(ten don|ma so|dia chi|dien thoai|hinh thuc|so tai khoan|ghi chu|ngay |ho ten)/.test(normalizeText_(contCell))) break;
          cn += ' ' + contCell;
        }
        fields.ten_nha_cung_cap = cn.replace(/\s+/g, ' ').trim();
      }
    }
  }

  // Mã số thuế (ưu tiên dòng có "người bán"; mẫu phổ biến ghi MST người bán trước MST người mua)
  var mstLine = findLine(['Mã số thuế người bán', 'MST người bán']);
  if (!mstLine) mstLine = findLine(['Mã số thuế', 'MST']);
  if (mstLine) {
    // Một số mẫu in MST cách từng chữ số ("0 3 1 8 3 3 5 3 0 4") → gộp các chữ số đứng cạnh nhau.
    var mstSource = mstLine;
    var mstColon = mstSource.indexOf(':');
    if (mstColon >= 0) mstSource = mstSource.slice(mstColon + 1);
    mstSource = mstSource.replace(/(\d)[ \t]+(?=\d)/g, '$1');
    var mst = mstSource.match(/(\d{8,14}(?:-\d{2,5})?)/);
    if (mst) fields.ma_so_thue_nban = mst[1];
  }

  // Mẫu số / ký hiệu
  var mauLine = findLine(['Mẫu số']);
  if (mauLine) {
    var mMau = mauLine.match(/(\d{1,2}\s*\/\s*\d{4})/);
    if (mMau) fields.mau_so = mMau[1].replace(/\s/g, '');
  }
  var kyLine = findLine(['Ký hiệu']);
  if (kyLine) {
    var kySym = findInvoiceSymbolFromText_(kyLine);
    if (kySym) fields.ky_hieu = kySym;
  }

  // Tiền (hỗ trợ cả bảng tổng hợp thuế có nhãn và khối số liệu ở các dòng kế tiếp)
  var preTax = findMoneyByLabels_(lines, normLines,
    ['tong cong tien hang hoa', 'tong tien hang hoa', 'tong tien hang', 'cong tien hang', 'tong tien truoc thue', 'tong tien chua thue', 'tien hang truoc thue', 'tien hang'], []);
  if (preTax !== null) fields.tong_tien_truoc_thue = preTax;
  var taxVal = findMoneyByLabels_(lines, normLines,
    ['tong tien thue gtgt', 'tien thue gtgt', 'thue gtgt', 'tien thue', 'tong thue gtgt', 'thue gtg'],
    ['chua thue', 'truoc thue', 'sub total', 'muc thue']);
  if (taxVal !== null) fields.tien_thue = taxVal;
  var totalVal = findMoneyByLabels_(lines, normLines,
    ['tong cong tien thanh toan', 'tong tien thanh toan', 'tong tien phai thanh toan', 'tong thanh toan', 'tien thanh toan', 'tong cong'],
    ['tien hang', 'truoc thue', 'chua thue', 'thue gtgt', 'tien thue', 'muc thue', 'sub total', 'kct']);
  // Dòng "Tổng cộng (Grand total amount): <trước thuế> <thuế> <tổng>" (mẫu Lotte/NVPT) chứa cả 3 số.
  for (var gi = 0; gi < normLines.length; gi++) {
    if (!/tong\s*cong\s*\(grand total/.test(normLines[gi])) continue;
    var grandNums = lineMoneyList_(lines[gi]);
    if (grandNums.length >= 3) {
      if (preTax === null) { preTax = grandNums[grandNums.length - 3]; fields.tong_tien_truoc_thue = preTax; }
      if (taxVal === null) { taxVal = grandNums[grandNums.length - 2]; fields.tien_thue = taxVal; }
      if (totalVal === null) { totalVal = grandNums[grandNums.length - 1]; }
    } else if (grandNums.length >= 1 && totalVal === null) {
      totalVal = grandNums[grandNums.length - 1];
    }
    break;
  }
  if (totalVal !== null) fields.tong_tien_thanh_toan = totalVal;

  // Danh sách hàng hóa (tên hàng, ĐVT, số lượng, đơn giá, thành tiền)
  var parsedItems = parseItemsFromText_(lines);
  // Mẫu easyinvoice chỉ ghi thuế suất GTGT ở cấp hóa đơn → điền cho dòng hàng còn trống thuế suất.
  var invoiceVatRate = '';
  for (var vri = 0; vri < normLines.length; vri++) {
    var mRate = normLines[vri].match(/thue\s*suat\s*gtgt[^:]*:\s*(\d{1,2}(?:[.,]\d+)?\s*%)/);
    if (mRate) { invoiceVatRate = mRate[1].replace(/\s+/g, ''); break; }
  }
  if (invoiceVatRate && parsedItems.items && parsedItems.items.length) {
    for (var vii = 0; vii < parsedItems.items.length; vii++) {
      if (!parsedItems.items[vii].thue_suat) parsedItems.items[vii].thue_suat = invoiceVatRate;
    }
  }
  var itemWarnings = [];
  if (parsedItems.hadHeader && !parsedItems.items.length) {
    itemWarnings.push('Có bảng hàng hóa trên hóa đơn nhưng chưa đọc tự động được dòng nào. Bạn có thể bấm "Thêm dòng" để nhập tay hoặc dán XML gốc.');
  }

  return finalizeExtraction_(fields, source, text, parsedItems.items, itemWarnings);
}

/* ------------------------------------------------------------------ */
/* Bóc bảng hàng hóa từ text PDF                                       */
/* ------------------------------------------------------------------ */

var UNIT_WORDS_ = (function () {
  var map = {};
  ('goi lon chai hop loc cay banh quyen bao kg thung ket bo chiec cai ly phan to dia cuon tui hu khay vi binh can lit l ml g met doi ram tap bich boc thanh mieng vien nam xap chuc tram ngan phuy lot set combo pair pack bottle box bag roll piece pcs unit suat ong nhanh trai cu qua con thung phong keo bịch hũ hủ vỉ lốc lan tuyp').split(/\s+/).forEach(function (w) { map[w] = true; });
  return map;
})();

function parseQtyValue_(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number') return isFinite(value) ? value : null;
  var s = String(value).trim().replace(/\s/g, '').replace(/[^\d.,-]/g, '');
  if (!s || !/\d/.test(s)) return null;
  // Số thập phân ngắn kiểu 1,5 hoặc 1.5 → 1.5; còn 1.000 là phân cách nghìn
  if (/^-?\d+[.,]\d{1,2}$/.test(s)) return parseFloat(s.replace(',', '.'));
  return parseMoneyText_(s);
}

function isNumericToken_(tok) {
  return /^[-–]?\d[\d.,]*%?$/.test(String(tok || '').trim());
}

function parseNumToken_(tok) {
  var s = String(tok || '').replace(/[%–]/g, function (c) { return c === '–' ? '-' : ''; }).trim();
  if (!s) return null;
  return parseMoneyText_(s);
}

function amountsMatch_(q, p, a) {
  if (!(q > 0) || p < 0 || a < 0) return false;
  if (q > 10000000 || p > 1000000000000) return false;
  var calc = q * p;
  return Math.abs(calc - a) <= Math.max(1, Math.abs(a) * 0.002);
}

/** Tìm bộ ba (số lượng, đơn giá, thành tiền) thỏa qty × price ≈ amount trong dãy token số. */
function findAmountTriple_(tokens) {
  var nums = [];
  var pctRaw = '';
  tokens.forEach(function (tok, idx) {
    if (!isNumericToken_(tok)) return;
    var isPct = /%/.test(tok);
    var val = parseNumToken_(tok);
    if (isPct) {
      if (!pctRaw && val !== null) pctRaw = String(val).replace(/\.0+$/, '') + '%';
      return;
    }
    if (val !== null) nums.push({ idx: idx, value: val });
  });
  for (var span = 2; span <= 5; span++) {
    for (var i = 0; i + span < nums.length; i++) {
      for (var j = i + 1; j < i + span; j++) {
        for (var k = j + 1; k <= i + span && k < nums.length; k++) {
          var q = nums[i].value, p = nums[j].value, a = nums[k].value;
          if (amountsMatch_(q, p, a)) {
            return { qty: q, price: p, amount: a, qtyIdx: nums[i].idx, pct: pctRaw };
          }
        }
      }
    }
  }
  return null;
}

function cleanItemLine_(raw) {
  var s = String(raw || '').replace(/\u00a0/g, ' ').replace(/^[\s?•·]+/, '').replace(/[ \t]+/g, ' ').trim();
  // "5.000 đ" / "38.000 VNĐ" → bỏ ký hiệu tiền tệ dính sau số
  s = s.replace(/(\d)\s*(?:₫|đ|vnđ|vnd)(?=\s|$)/gi, '$1');
  return s.trim();
}

function splitNameUnit_(tokens) {
  var arr = tokens.slice();
  var unit = '';
  var tax = '';
  // Tách thuế suất bị dính cuối tên hàng: "... Túi 8 %", "... Kg 5%", "... Lần KCT"
  if (arr.length >= 2 && arr[arr.length - 1] === '%' && /^\d{1,2}(?:[.,]\d+)?$/.test(arr[arr.length - 2])) {
    tax = arr[arr.length - 2].replace(',', '.') + '%';
    arr.splice(arr.length - 2, 2);
  } else if (arr.length >= 1) {
    var lastTok = arr[arr.length - 1];
    if (/^(?:kct|kkt)$/i.test(lastTok)) { tax = lastTok.toUpperCase(); arr.pop(); }
    else if (/^\d{1,2}(?:[.,]\d+)?%$/.test(lastTok)) { tax = lastTok.replace(',', '.'); arr.pop(); }
  }
  if (arr.length >= 2) {
    var last = arr[arr.length - 1];
    var key = normalizeText_(last).replace(/[^a-z0-9]/g, '');
    if (key && key.length <= 8 && UNIT_WORDS_[key]) {
      unit = last;
      arr.pop();
    }
  }
  return { name: arr.join(' ').replace(/\s+/g, ' ').trim(), unit: unit, tax: tax };
}

function stripRowIndex_(tokens) {
  var arr = tokens.slice();
  while (arr.length && /^\(?\d{1,3}[.)]?$/.test(arr[0])) arr.shift();
  if (arr.length && /^\d{1,3}[.)][^\d]/.test(arr[0])) arr[0] = arr[0].replace(/^\d{1,3}[.)]/, '');
  return arr;
}

/** Đọc 1 dòng hàng hóa kiểu "1 Tên hàng Gói 10 3.800 38.000". */
function parseInlineItemRow_(rawLine) {
  var line = cleanItemLine_(rawLine);
  if (!line || line.length > 400) return null;
  var tokens = line.split(/\s+/).filter(Boolean);
  if (tokens.length < 5) return null;

  var end = tokens.length;
  while (end > 0 && isNumericToken_(tokens[end - 1])) end--;
  var trailing = tokens.slice(end);
  if (trailing.length < 3) return null;

  var triple = findAmountTriple_(trailing);
  if (!triple) return null;

  var nameTokens = stripRowIndex_(tokens.slice(0, end + triple.qtyIdx));
  if (!nameTokens.length) return null;
  var nu = splitNameUnit_(nameTokens);
  if (!nu.name) return null;
  var amount = round0_(triple.amount);
  if (!amount) amount = round0_(triple.qty * triple.price);
  return {
    ten_hang: nu.name,
    don_vi_tinh: nu.unit,
    so_luong: triple.qty,
    don_gia: round0_(triple.price),
    thanh_tien: amount,
    thue_suat: nu.tax || triple.pct || '',
    ma_sp: ''
  };
}

function parseItemRowsInline_(bodyLines) {
  var items = [];
  bodyLines.forEach(function (raw) {
    var parsed = parseInlineItemRow_(raw);
    if (parsed) items.push(parsed);
  });
  return items;
}

function isAllNumericLine_(line) {
  var toks = String(line || '').trim().split(/\s+/).filter(Boolean);
  if (!toks.length) return false;
  for (var i = 0; i < toks.length; i++) if (!isNumericToken_(toks[i])) return false;
  return true;
}

function parseSplitGroup_(group) {
  // group: các dòng sau số thứ tự, ví dụ ["Mì Hảo Hảo", "Gói", "10", "3.800", "38.000"]
  if (!group || group.length < 2) return null;
  var firstNumLine = -1;
  for (var i = 0; i < group.length; i++) {
    if (isAllNumericLine_(group[i])) { firstNumLine = i; break; }
  }
  if (firstNumLine <= 0) return null;
  var numTokens = [];
  for (var j = firstNumLine; j < group.length && isAllNumericLine_(group[j]); j++) {
    numTokens = numTokens.concat(group[j].trim().split(/\s+/));
  }
  var triple = findAmountTriple_(numTokens);
  if (!triple) return null;
  var textTokens = stripRowIndex_(group.slice(0, firstNumLine).join(' ').trim().split(/\s+/));
  if (!textTokens.length) return null;
  var nu = splitNameUnit_(textTokens);
  if (!nu.name) return null;
  var amount = round0_(triple.amount);
  if (!amount) amount = round0_(triple.qty * triple.price);
  return {
    ten_hang: nu.name,
    don_vi_tinh: nu.unit,
    so_luong: triple.qty,
    don_gia: round0_(triple.price),
    thanh_tien: amount,
    thue_suat: nu.tax || triple.pct || '',
    ma_sp: ''
  };
}

/** Phương án dự phòng khi Google Docs tách mỗi ô bảng thành một dòng riêng. */
function parseItemRowsSplit_(bodyLines) {
  var cleaned = [];
  bodyLines.forEach(function (l) { var c = cleanItemLine_(l); if (c) cleaned.push(c); });
  var items = [];
  var i = 0;
  while (i < cleaned.length) {
    var t = cleaned[i].trim();
    if (/^\(?\d{1,3}[.)]?$/.test(t) && i + 2 < cleaned.length) {
      var group = [];
      var j = i + 1;
      while (j < cleaned.length && group.length < 8 && !/^\(?\d{1,3}[.)]?$/.test(cleaned[j].trim())) {
        group.push(cleaned[j].trim());
        j++;
      }
      var parsed = parseSplitGroup_(group);
      if (parsed) {
        items.push(parsed);
        i = j;
        continue;
      }
    }
    i++;
  }
  return items;
}

function isColumnarUnitWord_(token) {
  var key = normalizeText_(token).replace(/[^a-z0-9]/g, '');
  if (!key || key.length > 10) return false;
  if (UNIT_WORDS_[key]) return true;
  return ['lan', 'chai', 'lon', 'hop', 'goi', 'bao', 'bich', 'hu', 'vi', 'loc', 'kg', 'gam', 'lit', 'ml',
    'cai', 'chiec', 'cuon', 'tui', 'khay', 'ong', 'suat', 'phan', 'dia', 'thung', 'ket', 'bo', 'met',
    'vien', 'mieng', 'thanh', 'combo', 'set', 'pair', 'pack', 'bottle', 'box', 'bag', 'roll', 'piece',
    'pcs', 'unit', 'chuc'].indexOf(key) >= 0;
}

function isColumnarUnitLine_(c) {
  var toks = cleanItemLine_(c).split(/\s+/).filter(Boolean);
  if (!toks.length || toks.length > 3) return false;
  for (var i = 0; i < toks.length; i++) {
    if (!isColumnarUnitWord_(toks[i]) && !/^\d+$/.test(toks[i])) return false;
  }
  return true;
}

function normalizeColumnarTax_(c) {
  var n = normalizeText_(c).trim();
  if (/^(kct|kkt|khong chiu thue|khong ke khai)$/.test(n)) {
    if (n === 'kct') return 'KCT';
    if (n === 'kkt') return 'KKT';
    return String(c || '').replace(/\s+/g, ' ').trim();
  }
  if (/^(?:vat\s*)?\d+(?:[.,]\d+)?\s*%$/.test(n)) return String(c || '').replace(/\s+/g, '');
  return '';
}

function isColumnarStopLine_(n) {
  return /^(?:hang hoa|dich vu)\s*\/\s*(?:dich vu|hang hoa)?/.test(n) ||
    /^tong cong(?:\s|\(|:|$)/.test(n) ||
    /^(?:tong|cong) tien (?:hang|hang hoa|chua thue|truoc thue|thanh toan)\b/.test(n) ||
    /^(?:tien|tong tien|cong tien)\s+(?:hang|thue|thanh toan)\b/.test(n) ||
    /^tong tien (?:chua thue|truoc thue|thanh toan|phai thanh toan)\b/.test(n) ||
    /^so tien (?:bang chu|viet bang chu)\b/.test(n) ||
    /^thue (?:gtgt|suat gtgt)\b/.test(n);
}

function isColumnarHeaderNoise_(c, n) {
  if (!c) return true;
  if (/(ten hang|ten hang hoa|ten san pham|ten dich vu|\bstt\b|don vi tinh|thue suat|so luong|don gia|thanh tien|\(\s*%\s*\)|\bvat\b)/.test(n)) return true;
  if (/^[\d\s.,=x*()\/%+\-]+$/i.test(c)) return true;
  return false;
}

/**
 * Phương án dự phòng khi OCR/Google Docs đọc bảng theo cột dọc:
 * tên hàng (nhiều dòng) → ĐVT → thuế suất → số lượng → đơn giá → thành tiền.
 * Chỉ nhận khi số liệu khớp qty × price ≈ amount để tránh bịa dữ liệu.
 */
function parseItemRowsColumnar_(lines, normLines, headerIdx) {
  var bodyStart = -1;
  var maxScan = Math.min(lines.length, headerIdx + 40);
  for (var i = headerIdx + 1; i < maxScan; i++) {
    var c = cleanItemLine_(lines[i]);
    if (!c) continue;
    var n = normalizeText_(c);
    if (isColumnarStopLine_(n)) break;
    if (isColumnarHeaderNoise_(c, n)) continue;
    bodyStart = i;
    break;
  }
  if (bodyStart < 0) return [];

  var names = [], units = [], taxes = [], nums = [];
  var phase = 'name';
  for (var j = bodyStart; j < lines.length; j++) {
    var c2 = cleanItemLine_(lines[j]);
    if (!c2) continue;
    var n2 = normalizeText_(c2);
    if (isColumnarStopLine_(n2)) break;
    var toks = c2.split(/\s+/).filter(Boolean);
    if (toks.length === 1 && isNumericToken_(toks[0]) && !/%/.test(toks[0])) {
      var val = parseNumToken_(toks[0]);
      if (val !== null) { nums.push(val); phase = 'num'; }
      continue;
    }
    var tax = normalizeColumnarTax_(c2);
    if (tax) { taxes.push(tax); phase = 'tax'; continue; }
    if (isColumnarUnitLine_(c2)) { units.push(c2); phase = 'unit'; continue; }
    if (phase === 'name') names.push(c2);
  }

  var nItems = names.length;
  if (!nItems || nums.length !== nItems * 3) return [];
  if (units.length && units.length !== nItems) return [];
  if (taxes.length && taxes.length !== nItems) return [];

  var items = [];
  for (var k = 0; k < nItems; k++) {
    var qty = nums[k], price = nums[nItems + k], amount = nums[2 * nItems + k];
    if (!(qty > 0) || price < 0 || amount < 0) return [];
    if (!amountsMatch_(qty, price, amount)) return [];
    items.push({
      ten_hang: names[k],
      don_vi_tinh: units.length ? units[k] : '',
      so_luong: qty,
      don_gia: round0_(price),
      thanh_tien: round0_(amount),
      thue_suat: taxes.length ? taxes[k] : '',
      ma_sp: ''
    });
  }
  return items;
}

/* --- Bảng hàng hóa có cột chiết khấu / định dạng riêng của một số nhà phát hành --- */

function stripGuardianPromoNoise_(raw) {
  var s = String(raw || '').replace(/\u00a0/g, ' ').replace(/[ \t]+/g, ' ').trim();
  // Ghi chú khuyến mãi chen giữa tên hàng: "(Hàng khuyến mãi không thu tiền)-SAC" → "SAC"
  s = s.replace(/\(\s*hàng khuyến mãi không thu tiền\s*\)\s*[-–]?\s*/gi, '');
  // Chân trang của đơn vị phát hành: "- MST: 0101300842 - www.einvoice.vn)"
  if (/mst\s*:\s*\d+/i.test(s) && /einvoice\.vn/i.test(s)) return '';
  if (/^[-–]?\s*mst\s*:/i.test(s)) return '';
  return s.replace(/\s+/g, ' ').trim();
}

/** Dòng hàng hóa bảng Guardian/einvoice.vn: STT [Tên] ĐVT SL Đơn giá Chiết khấu Thành tiền Thuế suất Tiền thuế Cộng. */
function parseGuardianRowLine_(rawLine) {
  var line = String(rawLine || '').replace(/\u00a0/g, ' ').trim();
  if (!line || line.indexOf('\t') < 0) return null;
  var cells = line.split(/\t+/).map(function (c) { return String(c || '').trim(); });
  if (cells.length < 9) return null;
  var mIdx = cells[0].match(/^(\d{1,3})(?:\s+([\s\S]*))?$/);
  if (!mIdx) return null;
  var idx = parseInt(mIdx[1], 10);
  var inlineName = String(mIdx[2] || '').trim();
  var tail = cells.slice(cells.length - 8);
  if (cells.length > 9) {
    var extra = cells.slice(1, cells.length - 8);
    if (inlineName) extra.push(inlineName);
    inlineName = extra.join(' ').trim();
  }
  var unit = tail[0].trim();
  if (!unit || unit.length > 20 || /\d/.test(unit)) return null;
  if (!isNumericToken_(tail[1]) || /%/.test(tail[1])) return null;
  var qty = parseNumToken_(tail[1]);
  if (!(qty > 0)) return null;
  for (var n = 2; n <= 4; n++) {
    if (!isNumericToken_(tail[n]) || /%/.test(tail[n])) return null;
  }
  var price = parseNumToken_(tail[2]);
  var discount = parseNumToken_(tail[3]);
  var net = parseNumToken_(tail[4]);
  if (!(price >= 0) || !(discount >= 0) || !(net >= 0)) return null;
  var rate = normalizeColumnarTax_(tail[5]);
  if (!rate) return null;
  if (!isNumericToken_(tail[6]) || /%/.test(tail[6]) || !isNumericToken_(tail[7]) || /%/.test(tail[7])) return null;
  var taxAmt = parseNumToken_(tail[6]);
  var incl = parseNumToken_(tail[7]);
  // Đối chiếu số liệu in trên hóa đơn để tránh nhận nhầm dòng tiêu đề / dòng rác.
  var calcNet = qty * price - discount;
  if (Math.abs(calcNet - net) > Math.max(2, net * 0.005)) return null;
  if (Math.abs(net + taxAmt - incl) > Math.max(2, incl * 0.005)) return null;
  return {
    so_thu_tu: idx, inlineName: inlineName, don_vi_tinh: unit, so_luong: qty,
    don_gia: round0_(price), thanh_tien: round0_(net), thue_suat: rate
  };
}

/** Dòng hàng hóa bảng easyinvoice: STT [Tên] ĐVT SL Đơn giá Thành tiền (có thể tên nằm trên/dưới dòng số). */
function parseEasyInvoiceRowLine_(rawLine) {
  var line = String(rawLine || '').replace(/\u00a0/g, ' ').trim();
  if (!line) return null;
  var mIdx = line.match(/^(\d{1,3})(?:[\t ]+|$)/);
  if (!mIdx) return null;
  var rest = line.slice(mIdx[0].length);
  var tokens = rest.split(/\s+/).filter(Boolean);
  if (tokens.length < 4) return null;
  var end = tokens.length;
  while (end > 0 && isNumericToken_(tokens[end - 1]) && !/%/.test(tokens[end - 1])) end--;
  var numCount = tokens.length - end;
  if (numCount < 3) return null;
  // Chỉ lấy 3 số cuối cùng: Số lượng, Đơn giá, Thành tiền.
  var qtyIdx = tokens.length - 3;
  var qty = parseNumToken_(tokens[qtyIdx]);
  var price = parseNumToken_(tokens[qtyIdx + 1]);
  var amount = parseNumToken_(tokens[qtyIdx + 2]);
  if (!(qty > 0) || !(price >= 0) || !(amount >= 0)) return null;
  if (!amountsMatch_(qty, price, amount)) return null;
  var preTokens = tokens.slice(0, qtyIdx);
  if (!preTokens.length) return null;
  var unit = '';
  if (isColumnarUnitWord_(preTokens[preTokens.length - 1])) unit = preTokens.pop();
  var inlineName = preTokens.join(' ').trim();
  if (!unit && !inlineName) return null;
  return {
    so_thu_tu: parseInt(mIdx[1], 10), inlineName: inlineName, don_vi_tinh: unit,
    so_luong: qty, don_gia: round0_(price), thanh_tien: round0_(amount), rawAmount: amount, thue_suat: ''
  };
}

function isEasyInvoiceCodeToken_(s) {
  var t = String(s || '').trim();
  if (!t || /\s/.test(t) || t.length < 4 || t.length > 60) return false;
  if (/^\d[\d.,]*$/.test(t)) return false;
  if (!/^[A-Za-z0-9][A-Za-z0-9._\/-]*$/.test(t)) return false;
  if (t.indexOf('_') >= 0) return true;
  return /[A-Za-z]/.test(t) && /\d/.test(t) && t === t.toUpperCase();
}

function classifyEasyInvoiceTrail_(rawLine) {
  var line = String(rawLine || '').replace(/\u00a0/g, ' ').trim();
  if (!line) return { kind: 'ignore' };
  if (/^[-–]?\s*mst\s*:/i.test(line) || /einvoice\.vn/i.test(line)) return { kind: 'ignore' };
  var n = normalizeText_(line);
  if (/^\(\s*no\.?\s*\)/.test(n) || /^\(\s*1\s*\)\s*\(\s*2\s*\)/.test(n)) return { kind: 'ignore' };
  var cells = line.split(/\t+/).map(function (c) { return String(c || '').trim(); }).filter(Boolean);
  if (cells.length === 1) {
    var only = cells[0];
    if (/^\d[\d.,]*$/.test(only)) {
      var v = parseMoneyText_(only);
      if (v !== null) return { kind: 'discount', value: v };
    }
    if (isEasyInvoiceCodeToken_(only)) return { kind: 'code', code: only };
    return { kind: 'text', text: line.replace(/\s+/g, ' ') };
  }
  if (isEasyInvoiceCodeToken_(cells[0])) {
    var disc = 0;
    for (var i = 1; i < cells.length; i++) {
      if (!/^\d[\d.,]*$/.test(cells[i])) return { kind: 'text', text: line.replace(/\s+/g, ' ') };
      var dv = parseMoneyText_(cells[i]);
      if (dv === null) return { kind: 'text', text: line.replace(/\s+/g, ' ') };
      disc += dv;
    }
    return { kind: 'code', code: cells[0], discount: disc };
  }
  return { kind: 'text', text: line.replace(/\s+/g, ' ') };
}

function classifyGuardianTrail_(rawLine) {
  var cleaned = stripGuardianPromoNoise_(rawLine);
  if (!cleaned) return { kind: 'ignore' };
  return { kind: 'text', text: cleaned };
}

/**
 * Ghép các dòng tên hàng nằm trên/dưới dòng số liệu (bảng nhiều dòng) thành từng dòng hàng.
 * Quy ước: giữa 2 dòng số liệu, dòng cuối cùng là phần đầu tên của dòng kế tiếp;
 * các dòng trước đó là phần cuối tên của dòng trước.
 */
function parseItemsFromBlocks_(bodyLines, parseRowFn, classifyTrailFn, buildFn) {
  var rows = [];
  for (var i = 0; i < bodyLines.length; i++) {
    var r = parseRowFn(bodyLines[i]);
    if (r) {
      r._lineIdx = i;
      r.top = [];
      r.below = [];
      r.codes = [];
      r.extraDiscount = 0;
      rows.push(r);
    }
  }
  if (!rows.length) return [];
  var first = rows[0];
  for (var l = 0; l < first._lineIdx; l++) {
    var lead = classifyTrailFn(bodyLines[l]);
    if (lead && lead.kind === 'text' && lead.text) first.top.push(lead.text);
  }
  for (var k = 0; k < rows.length; k++) {
    var row = rows[k];
    var end = (k + 1 < rows.length) ? rows[k + 1]._lineIdx : bodyLines.length;
    var pending = [];
    for (var j = row._lineIdx + 1; j < end; j++) {
      var raw = String(bodyLines[j] || '').trim();
      if (!raw) continue;
      var tr = classifyTrailFn(raw);
      if (!tr || tr.kind === 'ignore') continue;
      if (tr.kind === 'discount') { row.extraDiscount += tr.value; continue; }
      if (tr.kind === 'code') {
        if (tr.code) row.codes.push(tr.code);
        if (tr.discount) row.extraDiscount += tr.discount;
        continue;
      }
      if (tr.kind === 'text' && tr.text) pending.push(tr.text);
    }
    var next = rows[k + 1];
    if (next && pending.length) next.top.push(pending.pop());
    for (var p = 0; p < pending.length; p++) row.below.push(pending[p]);
  }
  var items = [];
  for (var q = 0; q < rows.length; q++) {
    var item = buildFn(rows[q]);
    if (item) items.push(item);
  }
  return items;
}

function buildGuardianItem_(row) {
  var parts = [];
  var add = function (s) { s = stripGuardianPromoNoise_(s); if (s) parts.push(s); };
  for (var i = 0; i < row.top.length; i++) add(row.top[i]);
  if (row.inlineName) add(row.inlineName);
  for (var j = 0; j < row.below.length; j++) add(row.below[j]);
  var name = parts.join(' ').replace(/\s+/g, ' ').trim();
  if (!name) return null;
  return {
    ten_hang: name, don_vi_tinh: row.don_vi_tinh, so_luong: row.so_luong,
    don_gia: row.don_gia, thanh_tien: row.thanh_tien, thue_suat: row.thue_suat, ma_sp: ''
  };
}

function buildEasyInvoiceItem_(row) {
  var parts = [];
  var add = function (s) { s = String(s || '').replace(/\s+/g, ' ').trim(); if (s) parts.push(s); };
  for (var i = 0; i < row.top.length; i++) add(row.top[i]);
  if (row.inlineName) add(row.inlineName);
  for (var j = 0; j < row.below.length; j++) add(row.below[j]);
  var name = parts.join(' ').replace(/\s+/g, ' ').trim();
  if (!name) return null;
  var amount = row.rawAmount;
  if (row.extraDiscount > 0 && row.extraDiscount < amount) amount = row.rawAmount - row.extraDiscount;
  return {
    ten_hang: name, ma_hang: row.codes.join('; ').slice(0, 60), don_vi_tinh: row.don_vi_tinh,
    so_luong: row.so_luong, don_gia: row.don_gia, thanh_tien: round0_(amount),
    thue_suat: row.thue_suat, ma_sp: ''
  };
}

function collectDedicatedBody_(lines, normLines, start, specRe) {
  var bodyStart = -1;
  var maxLook = Math.min(lines.length, start + 20);
  for (var i = start + 1; i < maxLook; i++) {
    if (specRe.test(normLines[i])) { bodyStart = i + 1; break; }
  }
  if (bodyStart < 0) bodyStart = start + 1;
  var body = [];
  for (var k = bodyStart; k < lines.length; k++) {
    var nk = normLines[k];
    if (!nk) continue;
    if (isColumnarStopLine_(nk)) break;
    body.push(lines[k]);
  }
  return body;
}

function parseItemsFromText_(lines) {
  var normLines = lines.map(function (l) { return normalizeText_(l); });
  var nameHeaderRe = /(ten hang|ten hang hoa|ten san pham|ten dich vu|ten mathang|mo ta hang|noi dung hang|hang hoa,? dich vu)/;
  var qtyHeaderRe = /(so luong|sluong|don gia|thanh tien|dgia|thtien)/;
  var unitHeaderRe = /(don vi tinh|\bdvt\b|\bdon vi\b)/;
  var start = -1;
  var headerHasUnit = false;
  for (var i = 0; i < normLines.length; i++) {
    var n = normLines[i];
    var isNameHeader = nameHeaderRe.test(n);
    var isQtyHeader = n.indexOf('so luong') >= 0 && (n.indexOf('don gia') >= 0 || n.indexOf('thanh tien') >= 0);
    if (!isNameHeader && !isQtyHeader) continue;
    var joined = n;
    for (var look = 1; look <= 6 && i + look < normLines.length; look++) joined += ' ' + normLines[i + look];
    if (qtyHeaderRe.test(joined)) {
      start = i;
      headerHasUnit = unitHeaderRe.test(joined);
      break;
    }
  }
  if (start < 0) return { items: [], hadHeader: false };

  var headProbe = '';
  for (var hp = 0; hp <= 12 && start + hp < normLines.length; hp++) headProbe += ' ' + normLines[start + hp];

  // Bảng Guardian/einvoice.vn: có cột Chiết khấu, Thuế suất, Tiền thuế, Cộng và dòng quy ước cột A B C D E F...
  if (/\(description\)/.test(headProbe) && /amount incl vat/.test(headProbe)) {
    var gBody = collectDedicatedBody_(lines, normLines, start, /^a\s+b\s+c\s+d\s+e\s+f\b/);
    var gItems = parseItemsFromBlocks_(gBody, parseGuardianRowLine_, classifyGuardianTrail_, buildGuardianItem_);
    if (gItems.length) return { items: gItems, hadHeader: true, headerHasUnit: true };
  }
  // Bảng easyinvoice: cột Đơn vị tính, Số lượng, Đơn giá, Thành tiền; dòng quy ước (1) (2) (3) (4)...
  if (/\(name of goods,\s*services\)/.test(headProbe) && /\(unit price\)/.test(headProbe)) {
    var eBody = collectDedicatedBody_(lines, normLines, start, /^\(\s*1\s*\)\s*\(\s*2\s*\)/);
    var eItems = parseItemsFromBlocks_(eBody, parseEasyInvoiceRowLine_, classifyEasyInvoiceTrail_, buildEasyInvoiceItem_);
    if (eItems.length) return { items: eItems, hadHeader: true, headerHasUnit: true };
  }

  // Bỏ các dòng tiêu đề bảng phụ ngay sau dòng tiêu đề chính
  var j = start + 1;
  while (j < lines.length) {
    var nn = normLines[j].trim();
    if (!nn) { j++; continue; }
    var looksHeader = /(so luong|don gia|thanh tien|don vi tinh|\bdvt\b|\bstt\b|ten hang|thue suat|thue gtgt|vat)/.test(nn);
    var hasNumbersPair = /\d[\d.,]*\s+\d/.test(lines[j]);
    if (looksHeader && !hasNumbersPair) {
      if (unitHeaderRe.test(nn)) headerHasUnit = true;
      j++;
    } else break;
  }

  var stopKeywords = [
    'cong tien hang', 'cong tien hang hoa', 'tong tien hang', 'tong tien hang hoa', 'tong tien truoc thue',
    'tong cong tien thanh toan', 'tong cong', 'tong thanh toan', 'tien thue gtgt', 'thue gtgt',
    'so tien bang chu', 'tong so tien', 'tien chiet khau', 'chiet khau', 'tong tien thanh toan'
  ];
  var body = [];
  for (var k = j; k < lines.length; k++) {
    var nk = normLines[k];
    if (!nk) continue;
    var stop = false;
    for (var s = 0; s < stopKeywords.length; s++) {
      if (nk.indexOf(stopKeywords[s]) >= 0) { stop = true; break; }
    }
    if (stop) break;
    body.push(lines[k]);
  }

  var items = parseItemRowsInline_(body);
  if (!items.length) items = parseItemRowsSplit_(body);
  if (!items.length) items = parseItemRowsColumnar_(lines, normLines, start);
  return { items: items, hadHeader: true, headerHasUnit: headerHasUnit };
}

/* ------------------------------------------------------------------ */
/* Chuẩn hóa kết quả trích xuất & danh sách hàng hóa                   */
/* ------------------------------------------------------------------ */

function formatMoneyVn_(n) {
  var v = Math.round(toNumber_(n, 0));
  return String(v).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

function normalizeInvoiceItems_(items) {
  if (!Array.isArray(items)) return [];
  var out = [];
  items.forEach(function (it) {
    if (!it) return;
    var ten = String(it.ten_hang !== undefined ? it.ten_hang : (it.ten || '')).trim();
    if (!ten) return;
    var dvt = String(it.don_vi_tinh !== undefined ? it.don_vi_tinh : (it.dvt || '')).trim();
    var qty = toNumber_(it.so_luong, 0);
    if (!isFinite(qty)) qty = 0;
    qty = Math.round(qty * 10000) / 10000;
    var price = round0_(toNumber_(it.don_gia, 0));
    if (!isFinite(price) || price < 0) price = 0;
    var hasAmount = it.thanh_tien !== undefined && it.thanh_tien !== null && it.thanh_tien !== '';
    var amount = hasAmount ? round0_(toNumber_(it.thanh_tien, 0)) : round0_(qty * price);
    if (!isFinite(amount) || amount < 0) amount = 0;
    var row = {
      ten_hang: ten.slice(0, 300),
      don_vi_tinh: dvt.slice(0, 40),
      so_luong: qty,
      don_gia: price,
      thanh_tien: amount,
      thue_suat: String(it.thue_suat || '').trim().slice(0, 20),
      ma_sp: String(it.ma_sp || '').trim()
    };
    var maHang = String(it.ma_hang || '').trim();
    if (maHang) row.ma_hang = maHang.slice(0, 60);
    out.push(row);
  });
  return out;
}

function parseInvoiceItems_(stored) {
  if (!stored) return [];
  if (Array.isArray(stored)) return normalizeInvoiceItems_(stored);
  try {
    var parsed = JSON.parse(String(stored));
    return normalizeInvoiceItems_(parsed);
  } catch (e) {
    return [];
  }
}

function finalizeExtraction_(fields, source, rawText, items, itemWarnings) {
  var cleaned = {};
  Object.keys(fields).forEach(function (k) {
    var v = fields[k];
    if (v === null || v === undefined) return;
    if (typeof v === 'string') v = v.trim();
    if (v === '' || (typeof v === 'number' && isNaN(v))) return;
    cleaned[k] = v;
  });

  items = normalizeInvoiceItems_(items || []);
  var warnings = (itemWarnings || []).slice();

  // Đối chiếu tổng thành tiền hàng hóa với tiền trước thuế (chỉ cảnh báo, không tự sửa số đã đọc)
  if (items.length) {
    var itemsTotal = 0;
    items.forEach(function (it) { itemsTotal += toNumber_(it.thanh_tien, 0); });
    itemsTotal = round0_(itemsTotal);
    if (cleaned.tong_tien_truoc_thue === undefined || cleaned.tong_tien_truoc_thue === '') {
      cleaned.tong_tien_truoc_thue = itemsTotal;
    } else if (Math.abs(round0_(toNumber_(cleaned.tong_tien_truoc_thue)) - itemsTotal) > 1) {
      warnings.push('Tổng thành tiền hàng hóa (' + formatMoneyVn_(itemsTotal) + ' đ) không khớp Tiền trước thuế (' +
        formatMoneyVn_(toNumber_(cleaned.tong_tien_truoc_thue)) + ' đ). Vui lòng kiểm tra lại.');
    }
  }

  var core = ['so_hoa_don', 'ngay_lap', 'ten_nha_cung_cap', 'ma_so_thue_nban', 'tong_tien_truoc_thue', 'tien_thue', 'tong_tien_thanh_toan'];
  var found = core.filter(function (k) { return cleaned[k] !== undefined && cleaned[k] !== ''; });
  var missing = core.filter(function (k) { return cleaned[k] === undefined || cleaned[k] === ''; });

  if (cleaned.tong_tien_truoc_thue !== undefined && cleaned.tien_thue !== undefined && cleaned.tong_tien_thanh_toan !== undefined) {
    var expected = toNumber_(cleaned.tong_tien_truoc_thue) + toNumber_(cleaned.tien_thue);
    if (Math.abs(expected - toNumber_(cleaned.tong_tien_thanh_toan)) > 1) {
      warnings.push('Tổng thanh toán không khớp với tiền trước thuế + thuế GTGT. Vui lòng kiểm tra lại.');
    }
  }
  if (missing.length) {
    warnings.push('Không đọc được: ' + missing.map(function (k) { return INVOICE_FIELD_LABELS[k] || k; }).join(', ') + '. Vui lòng nhập bổ sung.');
  }
  if (cleaned.ngay_lap && !/^\d{4}-\d{2}-\d{2}$/.test(cleaned.ngay_lap)) {
    warnings.push('Ngày lập chưa đúng định dạng, vui lòng kiểm tra lại.');
  }

  return {
    fields: cleaned,
    missing: missing,
    found: found,
    source: source,
    confidence: Math.round((found.length / core.length) * 100),
    warnings: warnings,
    rawTextPreview: rawText ? String(rawText).slice(0, 1200) : '',
    items: items,
    itemsCount: items.length
  };
}

/* ------------------------------------------------------------------ */
/* Tạo phiếu nhập hàng từ hóa đơn đầu vào                              */
/* ------------------------------------------------------------------ */

function normNameKey_(s) {
  return normalizeText_(s).replace(/[^a-z0-9]+/g, ' ').trim();
}

function digitsOnly_(s) {
  return String(s || '').replace(/\D+/g, '');
}

/** Tìm nhà cung cấp theo mã đã chọn, MST hoặc tên trùng khớp (không tự đoán nếu không khớp). */
function resolveSupplierForInvoice_(meta) {
  var suppliers = readRows_('NHA_CUNG_CAP');
  var ma = String(meta.ma_ncc || '').trim();
  if (ma) {
    for (var i = 0; i < suppliers.length; i++) if (suppliers[i].ma_ncc === ma) return suppliers[i];
    throw appError_('VALIDATION', 'Nhà cung cấp đã chọn không tồn tại: ' + ma);
  }
  var mst = digitsOnly_(meta.ma_so_thue_nban);
  if (mst.length >= 8) {
    for (var j = 0; j < suppliers.length; j++) {
      if (digitsOnly_(suppliers[j].ma_so_thue) === mst) return suppliers[j];
    }
  }
  var nameKey = normNameKey_(meta.ten_nha_cung_cap);
  if (nameKey.length >= 4) {
    for (var k = 0; k < suppliers.length; k++) {
      if (normNameKey_(suppliers[k].ten_ncc) === nameKey) return suppliers[k];
    }
  }
  return null;
}

/**
 * Lập kế hoạch nhập hàng từ danh sách hàng hóa trên hóa đơn:
 *  - Khớp sản phẩm có sẵn theo mã (nếu có) hoặc tên trùng khớp;
 *  - Chưa có thì tạo sản phẩm mới (giá bán tạm bằng giá nhập, người dùng cập nhật sau);
 *  - Gộp các dòng trùng sản phẩm; kiểm tra số lượng/đơn giá trước khi ghi dữ liệu.
 */
function mergePlannedLine_(line, qty, price) {
  line.so_luong += qty;
  line.thanh_tien = round0_(line.thanh_tien + qty * price);
  line._merged_count = (line._merged_count || 0) + 1;
}

var INVOICE_SKIP_REASON_LABELS_ = {
  DISCOUNT: 'Chiết khấu / giảm giá / khuyến mãi',
  FEE: 'Phí giao hàng / vận chuyển / dịch vụ',
  GIFT: 'Hàng tặng / quà tặng',
  ZERO_PRICE: 'Đơn giá 0đ (hàng tặng / miễn phí)'
};

/**
 * Nhận diện dòng hàng hóa KHÔNG liên quan đến tồn kho (phí giao hàng, hàng tặng, chiết khấu...).
 * Trả về {reason, ly_do} nếu cần tự động bỏ qua khi tạo phiếu nhập, null nếu là hàng hóa bình thường.
 */
function invoiceItemSkipInfo_(it) {
  var ten = String(it && it.ten_hang !== undefined ? it.ten_hang : '').trim();
  if (!ten) return null;
  var n = normalizeText_(ten).replace(/[^a-z0-9]+/g, ' ').trim();
  var reason = '';
  if (/\b(chiet khau|giam gia|khuyen mai|voucher|coupon|promo|uu dai|giam tru)\b/.test(n)) {
    reason = 'DISCOUNT';
  } else if (/\b(phi giao|phi van chuyen|phi van don|phi ship|phi dong goi|phi dong hang|phi boc|phi lap dat|phi dich vu|phi thu ho|phi khac|phi bao quan|phi luu kho|phi kiem dem|phi hang|phi ncc|phi thanh toan|phi chuyen khoan|phi quan ly|phi nen tang|phi ho tro|phi sua chua|phi bao tri|phi ve sinh|phi gui xe|phi do xe|phi tra hang|phi nhap hang|phi xuat hang|phi in an|phi chung tu|phi cod|cuoc giao|cuoc van chuyen|cuoc ship|van chuyen|chuyen phat|giao hang|ship|lap dat|boc xep|boc vac|phu thu|thu ho|dich vu)\b/.test(n)) {
    reason = 'FEE';
  } else if (/\b(hang tang|qua tang|tang kem|tang mien phi|hang bieu|qua bieu|hang cho khong|san pham tang|qua khuyen mai)\b/.test(n) ||
             /(^| )tang (?!luc\b|can\b|cuong\b|nhiet\b|ap\b|sang\b|toc\b|de khang\b|sinh luc\b)/.test(n)) {
    reason = 'GIFT';
  } else {
    var price = round0_(toNumber_(it.don_gia, 0));
    var amount = round0_(toNumber_(it.thanh_tien, 0));
    if (price <= 0 && amount <= 0) reason = 'ZERO_PRICE';
  }
  if (!reason) return null;
  return { reason: reason, ly_do: INVOICE_SKIP_REASON_LABELS_[reason] || reason };
}

function planInvoicePurchase_(meta, items) {
  var supplier = resolveSupplierForInvoice_(meta);
  var products = readRows_('SAN_PHAM');
  var byMa = {};
  products.forEach(function (p) { byMa[p.ma_sp] = p; });

  var lines = [];
  var skipped = [];
  var lineIndex = {}; // ma_sp có sẵn -> vị trí dòng
  var newEntries = []; // dòng sản phẩm mới: { idx, info } để gộp các dòng mới gần trùng tên

  items.forEach(function (it, idx) {
    var ten = String(it.ten_hang || '').trim();
    // Tự động bỏ qua các dòng không liên quan (phí giao hàng, hàng tặng, chiết khấu, đơn giá 0đ...)
    var skipInfo = invoiceItemSkipInfo_(it);
    if (skipInfo) {
      skipped.push({
        index: idx + 1,
        ten_hang: ten,
        don_vi_tinh: String(it.don_vi_tinh || '').trim(),
        so_luong: toNumber_(it.so_luong, 0),
        thanh_tien: round0_(toNumber_(it.thanh_tien, 0)),
        reason: skipInfo.reason,
        ly_do: skipInfo.ly_do
      });
      return;
    }
    var maSp = String(it.ma_sp || '').trim();
    var prod = (maSp && byMa[maSp]) ? byMa[maSp] : null;
    var matchScore = prod ? 1 : 0;
    if (!prod && ten) {
      var match = findMatchingProductInfo_(ten, products, { includeHidden: false, unit: it.don_vi_tinh || '' });
      if (match) { prod = match.product; matchScore = match.score; }
    }
    var label = prod ? prod.ten_sp : ten;
    if (!ten && !prod) {
      throw appError_('VALIDATION', 'Dòng ' + (idx + 1) + ' chưa có tên hàng hóa. Vui lòng nhập tên hoặc xóa dòng trống.');
    }
    var qtyNum = toNumber_(it.so_luong, 0);
    if (!(qtyNum > 0)) {
      throw appError_('VALIDATION', 'Dòng ' + (idx + 1) + ' ("' + label + '") chưa có số lượng hợp lệ.');
    }
    var qtyInt = Math.round(qtyNum);
    if (Math.abs(qtyNum - qtyInt) > 0.0001 || qtyInt <= 0) {
      throw appError_('VALIDATION', 'Dòng ' + (idx + 1) + ' ("' + label + '") có số lượng ' + qtyNum +
        ' chưa phải số nguyên. Kho đang quản lý theo đơn vị nguyên — vui lòng làm tròn số lượng hoặc bỏ chọn tạo phiếu nhập.');
    }
    var price = round0_(toNumber_(it.don_gia, 0));
    if (price < 0) throw appError_('VALIDATION', 'Dòng ' + (idx + 1) + ' ("' + label + '") có đơn giá không hợp lệ.');

    if (prod) {
      var key = prod.ma_sp;
      if (lineIndex[key] !== undefined) {
        mergePlannedLine_(lines[lineIndex[key]], qtyInt, price);
        return;
      }
      var line = {
        ma_sp: prod.ma_sp,
        ten_sp: prod.ten_sp,
        don_vi_tinh: prod.don_vi_tinh || it.don_vi_tinh || 'Cái',
        so_luong: qtyInt,
        don_gia: price,
        thanh_tien: round0_(qtyInt * price),
        _new: false,
        _matched_by: maSp ? 'ma_sp' : 'name',
        _match_score: matchScore,
        _merged_count: 0
      };
      lineIndex[key] = lines.length;
      lines.push(line);
      return;
    }

    // Sản phẩm chưa có: so khớp gần đúng với các dòng mới khác trong cùng hóa đơn để gộp
    var info = productNameInfo_(ten);
    for (var k = 0; k < newEntries.length; k++) {
      var ne = newEntries[k];
      if (!lines[ne.idx]._new) continue;
      var score = productNameMatchScoreInfo_(info, ne.info);
      if (score >= PRODUCT_MATCH_THRESHOLD_) {
        mergePlannedLine_(lines[ne.idx], qtyInt, price);
        return;
      }
    }
    var newLine = {
      ma_sp: '',
      ten_sp: ten,
      don_vi_tinh: it.don_vi_tinh || 'Cái',
      so_luong: qtyInt,
      don_gia: price,
      thanh_tien: round0_(qtyInt * price),
      _new: true,
      _matched_by: 'new',
      _match_score: 0,
      _merged_count: 0
    };
    newEntries.push({ idx: lines.length, info: info });
    lines.push(newLine);
  });

  if (!lines.length) {
    if (skipped.length) {
      throw appError_('VALIDATION', 'Không có mặt hàng nào phù hợp để nhập kho. Đã tự bỏ qua ' + skipped.length +
        ' dòng không liên quan (' + skipped.map(function (s) { return s.ten_hang; }).join(', ') + ').');
    }
    throw appError_('VALIDATION', 'Chưa có dòng hàng hóa nào để tạo phiếu nhập.');
  }
  lines.forEach(function (l) {
    if (l.so_luong > 0) l.don_gia = round0_(l.thanh_tien / l.so_luong);
  });
  return { lines: lines, supplier: supplier, skipped: skipped };
}

function createProductFromInvoice_(line, supplier, invoiceRef, soHoaDon) {
  var ma = nextId_('SP', 'SAN_PHAM', 'ma_sp', 4);
  var ten = String(line.ten_sp || '').trim();
  var price = round0_(toNumber_(line.don_gia, 0));
  var minStock = round0_(toNumber_(settingNumber_('TON_TOI_THIEU_MAC_DINH', 5), 5));
  appendRow_('SAN_PHAM', {
    ma_sp: ma,
    ten_sp: ten,
    ma_danh_muc: '',
    ten_danh_muc: '',
    don_vi_tinh: line.don_vi_tinh || 'Cái',
    gia_nhap: price,
    // Chưa biết giá bán: tạm đặt bằng giá nhập, chủ cửa hàng cập nhật lại trong trang Sản phẩm
    gia_ban: price,
    ton_kho: 0,
    ton_toi_thieu: minStock,
    ma_ncc: supplier ? supplier.ma_ncc : '',
    ten_ncc: supplier ? supplier.ten_ncc : '',
    trang_thai: 'DANG_BAN',
    ghi_chu: 'Tạo tự động từ hóa đơn ' + (soHoaDon || '') + ' (' + invoiceRef + '). Vui lòng cập nhật giá bán.',
    ngay_tao: nowStr_(),
    ngay_cap_nhat: nowStr_()
  });
  syncStockRow_(ma, ten, 0, minStock);
  audit_('CREATE_PRODUCT', ma, { ten: ten, from_invoice: invoiceRef, so_hoa_don: soHoaDon || '', auto_created: true });
  return { ma_sp: ma, ten_sp: ten };
}

/** Tạo các sản phẩm mới trong kế hoạch nhập hàng (nếu có) và trả về danh sách đã tạo. */
function materializePurchasePlan_(plan, meta, invoiceRef) {
  var created = [];
  plan.lines.forEach(function (line) {
    if (line._new) {
      var c = createProductFromInvoice_(line, plan.supplier, invoiceRef, meta.so_hoa_don);
      line.ma_sp = c.ma_sp;
      line.ten_sp = c.ten_sp;
      line._new = false;
      line._created = true;
      created.push(c);
    }
  });
  return created;
}

function buildStockSummary_(plan, purchase, action, createdCount) {
  var lines = plan.lines.map(function (l) {
    return {
      ma_sp: l.ma_sp,
      ten_sp: l.ten_sp,
      so_luong: l.so_luong,
      don_gia: l.don_gia,
      thanh_tien: round0_(l.thanh_tien),
      created: !!l._created,
      merged: (l._merged_count || 0) > 0,
      match_score: l._match_score ? Math.round(l._match_score * 100) : 0
    };
  });
  var skipped = (plan.skipped || []).slice();
  return {
    action: action,
    ma_phieu: purchase.ma_phieu,
    items: lines.length,
    created: createdCount || 0,
    merged: lines.some(function (l) { return l.merged; }),
    merged_lines: lines.filter(function (l) { return l.merged; }).length,
    skipped_count: skipped.length,
    skipped: skipped,
    unchanged: false,
    total: toNumber_(purchase.tong_tien),
    lines: lines
  };
}

function executeInvoicePurchase_(plan, meta, invoiceRef, email, paid) {
  var created = materializePurchasePlan_(plan, meta, invoiceRef);
  var payload = {
    ngay_nhap: meta.ngay_lap || todayStr_(),
    ma_ncc: plan.supplier ? plan.supplier.ma_ncc : '',
    items: plan.lines.map(function (l) { return { ma_sp: l.ma_sp, so_luong: l.so_luong, don_gia: l.don_gia }; }),
    ghi_chu: 'Nhập từ hóa đơn ' + (meta.so_hoa_don || '') +
      (meta.ky_hieu ? ' (ký hiệu ' + meta.ky_hieu + ')' : '') + ' — ' + invoiceRef
  };
  if (paid !== undefined && paid !== null && paid !== '') payload.da_thanh_toan = round0_(toNumber_(paid, 0));
  var res = createPurchaseInternal_(payload, email || currentEmail_());
  var purchase = res.purchase;
  purchase.stock_summary = buildStockSummary_(plan, purchase, 'CREATE', created.length);
  return purchase;
}

/** Kiểm tra các dòng nhập kho mới có giống hệt phiếu nhập hiện tại không (tránh churn tồn kho). */
function purchaseLinesSame_(oldItems, lines) {
  if (oldItems.length !== lines.length) return false;
  var used = {};
  for (var i = 0; i < lines.length; i++) {
    var l = lines[i];
    if (l._new) return false;
    var found = false;
    for (var j = 0; j < oldItems.length; j++) {
      if (used[j]) continue;
      var oi = oldItems[j];
      if (String(oi.ma_sp) === String(l.ma_sp) &&
          Math.abs(toNumber_(oi.so_luong) - toNumber_(l.so_luong)) < 0.0001 &&
          Math.abs(toNumber_(oi.don_gia) - toNumber_(l.don_gia)) < 0.5) {
        used[j] = true; found = true; break;
      }
    }
    if (!found) return false;
  }
  return true;
}

/** Đồng bộ lại phiếu nhập đã liên kết khi người dùng sửa / thêm dòng hàng hóa trên hóa đơn. */
function syncInvoicePurchase_(maPhieu, plan, meta, invoiceRef, email) {
  var header = requireRow_('NHAP_HANG', 'ma_phieu', maPhieu, 'Phiếu nhập');
  var newSupplierId = plan.supplier ? plan.supplier.ma_ncc : header.ma_ncc;
  var sameSupplier = String(header.ma_ncc || '') === String(newSupplierId || '');
  var oldItems = findRows_('CHI_TIET_NHAP', 'ma_phieu', maPhieu);
  // Hàng hóa nhập kho & nhà cung cấp không đổi (ví dụ chỉ xóa dòng phí giao hàng / hàng tặng) → giữ nguyên phiếu nhập
  if (sameSupplier && purchaseLinesSame_(oldItems, plan.lines)) {
    var unchangedPurchase = getPurchase({ ma_phieu: maPhieu }).purchase;
    unchangedPurchase.stock_summary = buildStockSummary_(plan, unchangedPurchase, 'SYNC', 0);
    unchangedPurchase.stock_summary.unchanged = true;
    return unchangedPurchase;
  }
  assertPurchaseReversible_(maPhieu);
  var created = materializePurchasePlan_(plan, meta, invoiceRef);
  var payload = {
    ma_phieu: maPhieu,
    ma_ncc: newSupplierId || header.ma_ncc,
    items: plan.lines.map(function (l) { return { ma_sp: l.ma_sp, so_luong: l.so_luong, don_gia: l.don_gia }; }),
    ghi_chu: header.ghi_chu
  };
  var res = updatePurchaseInternal_(payload, email || currentEmail_(), {
    source: 'INVOICE', reason: 'Đồng bộ theo hóa đơn ' + invoiceRef
  });
  res.purchase.stock_summary = buildStockSummary_(plan, res.purchase, 'SYNC', created.length);
  return res.purchase;
}
