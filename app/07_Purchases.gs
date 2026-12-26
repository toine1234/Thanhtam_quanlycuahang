/**
 * Nhập hàng: tạo phiếu, cộng tồn kho, cập nhật giá nhập gần nhất,
 * chỉnh sửa có kiểm soát và hủy phiếu (hoàn tồn).
 */

function createPurchase(payload) {
  var user = requireUser_();
  return withLock_(function () {
    return createPurchaseInternal_(payload, user.email);
  });
}

function createPurchaseInternal_(payload, email) {
  payload = payload || {};
  var ngayNhap = toIsoDate_(payload.ngay_nhap) || todayStr_();
  var maNcc = String(payload.ma_ncc || '').trim();
  var supplier = maNcc ? findRow_('NHA_CUNG_CAP', 'ma_ncc', maNcc) : null;
  if (maNcc && !supplier) throw appError_('VALIDATION', 'Nhà cung cấp không tồn tại.');

  var lines = normalizePurchaseLines_(payload.items);
  assert_(lines.length > 0, 'VALIDATION', 'Phiếu nhập phải có ít nhất một sản phẩm.');

  var total = 0;
  lines.forEach(function (l) { total += l.thanh_tien; });
  var paid = payload.da_thanh_toan === undefined || payload.da_thanh_toan === null || payload.da_thanh_toan === ''
    ? total : round0_(toNumber_(payload.da_thanh_toan, 0));
  assert_(paid >= 0, 'VALIDATION', 'Số tiền đã thanh toán không hợp lệ.');
  if (paid > total) paid = total;
  var debt = total - paid;

  var maPhieu = nextDailyId_('PN', 'NHAP_HANG', 'ma_phieu', ngayNhap);
  appendRow_('NHAP_HANG', {
    ma_phieu: maPhieu,
    ngay_nhap: ngayNhap,
    ma_ncc: maNcc,
    ten_ncc: supplier ? supplier.ten_ncc : '',
    tong_tien: total,
    da_thanh_toan: paid,
    cong_no: debt,
    trang_thai: 'HOAN_TAT',
    ghi_chu: payload.ghi_chu || '',
    nguoi_tao: email || currentEmail_(),
    ngay_tao: nowStr_(),
    ngay_cap_nhat: nowStr_()
  });

  lines.forEach(function (l) {
    appendRow_('CHI_TIET_NHAP', {
      ma_ct: nextId_('CTN', 'CHI_TIET_NHAP', 'ma_ct', 6),
      ma_phieu: maPhieu,
      ma_sp: l.ma_sp,
      ten_sp: l.ten_sp,
      so_luong: l.so_luong,
      don_gia: l.don_gia,
      thanh_tien: l.thanh_tien
    });
    changeStock_(l.ma_sp, l.so_luong, 'NHAP', maPhieu,
      'Nhập hàng' + (supplier ? ' từ ' + supplier.ten_ncc : ''), email);
    // Cập nhật giá nhập gần nhất
    var p = findRow_('SAN_PHAM', 'ma_sp', l.ma_sp);
    if (p) updateRow_('SAN_PHAM', p._row, { gia_nhap: l.don_gia, ngay_cap_nhat: nowStr_() });
  });

  if (supplier && debt > 0) {
    updateRow_('NHA_CUNG_CAP', supplier._row, {
      cong_no: toNumber_(supplier.cong_no) + debt,
      ngay_cap_nhat: nowStr_()
    });
  }

  audit_('CREATE_PURCHASE', maPhieu, { total: total, paid: paid, items: lines.length });
  return getPurchase({ ma_phieu: maPhieu });
}

function normalizePurchaseLines_(items) {
  assert_(Array.isArray(items), 'VALIDATION', 'Danh sách sản phẩm nhập không hợp lệ.');
  var lines = [];
  var seen = {};
  items.forEach(function (it) {
    var ma = String(it.ma_sp || '').trim();
    if (!ma) return;
    if (seen[ma]) throw appError_('DUPLICATE_ITEM', 'Sản phẩm bị trùng trong phiếu nhập. Hãy gộp số lượng.');
    seen[ma] = true;
    var p = findRow_('SAN_PHAM', 'ma_sp', ma);
    if (!p) throw appError_('NOT_FOUND', 'Sản phẩm không tồn tại: ' + ma);
    var qty = round0_(toNumber_(it.so_luong, 0));
    assert_(qty > 0, 'VALIDATION', 'Số lượng nhập của "' + p.ten_sp + '" phải lớn hơn 0.');
    var price = round0_(toNumber_(it.don_gia, toNumber_(p.gia_nhap)));
    assert_(price >= 0, 'VALIDATION', 'Đơn giá nhập của "' + p.ten_sp + '" không hợp lệ.');
    lines.push({
      ma_sp: ma,
      ten_sp: p.ten_sp,
      so_luong: qty,
      don_gia: price,
      thanh_tien: round0_(qty * price)
    });
  });
  return lines;
}

function listPurchases(params) {
  requireUser_();
  params = params || {};
  var q = String(params.q || '').trim();
  var maNcc = String(params.ma_ncc || '').trim();
  var status = String(params.trang_thai || '').trim();
  var range = (params.mode || params.from || params.to) ? resolveRange_(params) : null;

  var detailCount = {};
  readRows_('CHI_TIET_NHAP').forEach(function (d) {
    detailCount[d.ma_phieu] = (detailCount[d.ma_phieu] || 0) + 1;
  });

  var items = readRows_('NHAP_HANG').filter(function (p) {
    if (maNcc && p.ma_ncc !== maNcc) return false;
    if (status && p.trang_thai !== status) return false;
    if (range && !inRange_(p.ngay_nhap, range.from, range.to)) return false;
    if (q && !(containsText_(p.ma_phieu, q) || containsText_(p.ten_ncc, q) || containsText_(p.ghi_chu, q))) return false;
    return true;
  }).map(function (p) {
    var o = stripInternal_(p);
    o.tong_tien = toNumber_(o.tong_tien);
    o.da_thanh_toan = toNumber_(o.da_thanh_toan);
    o.cong_no = toNumber_(o.cong_no);
    o.so_mat_hang = detailCount[p.ma_phieu] || 0;
    return o;
  });

  items.sort(compareDateDesc_);
  var paged = paginate_(items, params);
  var active = items.filter(function (i) { return i.trang_thai !== 'HUY'; });
  paged.summary = {
    total: items.length,
    totalValue: sumBy_(active, 'tong_tien'),
    paid: sumBy_(active, 'da_thanh_toan'),
    debt: sumBy_(active, 'cong_no')
  };
  return paged;
}

function getPurchase(payload) {
  requireUser_();
  var ma = String((payload && payload.ma_phieu) || '');
  var header = requireRow_('NHAP_HANG', 'ma_phieu', ma, 'Phiếu nhập');
  var items = findRows_('CHI_TIET_NHAP', 'ma_phieu', ma).map(function (d) {
    var o = stripInternal_(d);
    o.so_luong = toNumber_(o.so_luong);
    o.don_gia = toNumber_(o.don_gia);
    o.thanh_tien = toNumber_(o.thanh_tien);
    return o;
  });
  var supplier = header.ma_ncc ? findRow_('NHA_CUNG_CAP', 'ma_ncc', header.ma_ncc) : null;
  var h = stripInternal_(header);
  h.tong_tien = toNumber_(h.tong_tien);
  h.da_thanh_toan = toNumber_(h.da_thanh_toan);
  h.cong_no = toNumber_(h.cong_no);
  return {
    purchase: h,
    items: items,
    supplier: supplier ? stripInternal_(supplier) : null
  };
}

function cancelPurchase(payload) {
  var user = requireAdmin_();
  payload = payload || {};
  var ma = String(payload.ma_phieu || '');
  var reason = String(payload.ly_do || '').trim();
  assert_(reason.length >= 3, 'VALIDATION', 'Vui lòng ghi lý do hủy phiếu nhập.');
  return withLock_(function () {
    var header = requireRow_('NHAP_HANG', 'ma_phieu', ma, 'Phiếu nhập');
    if (header.trang_thai === 'HUY') throw appError_('ALREADY_CANCELLED', 'Phiếu nhập này đã được hủy trước đó.');
    var items = findRows_('CHI_TIET_NHAP', 'ma_phieu', ma);

    // Kiểm tra đủ tồn kho để hoàn ngược
    items.forEach(function (it) {
      var p = requireRow_('SAN_PHAM', 'ma_sp', it.ma_sp, 'Sản phẩm');
      if (toNumber_(p.ton_kho) < toNumber_(it.so_luong)) {
        throw appError_('INSUFFICIENT_STOCK',
          'Không thể hủy: sản phẩm "' + p.ten_sp + '" đã bán/điều chỉnh, tồn hiện tại (' +
          toNumber_(p.ton_kho) + ') nhỏ hơn số lượng nhập (' + toNumber_(it.so_luong) + ').');
      }
    });

    items.forEach(function (it) {
      changeStock_(it.ma_sp, -toNumber_(it.so_luong), 'HUY_NHAP', ma, 'Hủy phiếu nhập: ' + reason, user.email);
    });

    if (header.ma_ncc && toNumber_(header.cong_no) > 0) {
      var sup = findRow_('NHA_CUNG_CAP', 'ma_ncc', header.ma_ncc);
      if (sup) {
        updateRow_('NHA_CUNG_CAP', sup._row, {
          cong_no: Math.max(0, toNumber_(sup.cong_no) - toNumber_(header.cong_no)),
          ngay_cap_nhat: nowStr_()
        });
      }
    }

    updateRow_('NHAP_HANG', header._row, {
      trang_thai: 'HUY',
      ghi_chu: appendNote_(header.ghi_chu, 'Hủy: ' + reason),
      ngay_cap_nhat: nowStr_()
    });
    audit_('CANCEL_PURCHASE', ma, { ly_do: reason });
    return getPurchase({ ma_phieu: ma });
  });
}

function updatePurchase(payload) {
  var user = requireAdmin_();
  return withLock_(function () {
    return updatePurchaseInternal_(payload, user.email, { source: 'PURCHASE' });
  });
}

/** Kiểm tra phiếu nhập cũ còn đủ tồn kho để hoàn ngược trước khi sửa. */
function assertPurchaseReversible_(maPhieu) {
  var oldItems = findRows_('CHI_TIET_NHAP', 'ma_phieu', maPhieu);
  oldItems.forEach(function (it) {
    var p = requireRow_('SAN_PHAM', 'ma_sp', it.ma_sp, 'Sản phẩm');
    if (toNumber_(p.ton_kho) < toNumber_(it.so_luong)) {
      throw appError_('INSUFFICIENT_STOCK',
        'Không thể sửa: sản phẩm "' + p.ten_sp + '" đã bán, không đủ tồn để hoàn ngược phiếu cũ.');
    }
  });
  return oldItems;
}

/** Ghi đè nội dung phiếu nhập (đã ở trong khóa). Dùng chung cho sửa phiếu & đồng bộ từ hóa đơn. */
function updatePurchaseInternal_(payload, email, opts) {
  payload = payload || {};
  opts = opts || {};
  var ma = String(payload.ma_phieu || '');
  var header = requireRow_('NHAP_HANG', 'ma_phieu', ma, 'Phiếu nhập');
  if (header.trang_thai === 'HUY') throw appError_('CANCELLED', 'Không thể sửa phiếu đã hủy.');

  var oldItems = assertPurchaseReversible_(ma);
  var newLines = normalizePurchaseLines_(payload.items);
  assert_(newLines.length > 0, 'VALIDATION', 'Phiếu nhập phải có ít nhất một sản phẩm.');

  // Hoàn ngược phiếu cũ
  oldItems.forEach(function (it) {
    changeStock_(it.ma_sp, -toNumber_(it.so_luong), 'SUA_NHAP', ma,
      opts.reason || 'Hoàn ngược để sửa phiếu nhập', email);
  });

  // Xóa chi tiết cũ, ghi chi tiết mới
  deleteRowsByKey_('CHI_TIET_NHAP', 'ma_phieu', ma);

  var ngayNhap = toIsoDate_(payload.ngay_nhap) || header.ngay_nhap;
  var maNcc = payload.ma_ncc !== undefined ? String(payload.ma_ncc || '') : header.ma_ncc;
  var supplier = maNcc ? findRow_('NHA_CUNG_CAP', 'ma_ncc', maNcc) : null;
  var total = 0;
  newLines.forEach(function (l) { total += l.thanh_tien; });
  var paid = payload.da_thanh_toan === undefined || payload.da_thanh_toan === null || payload.da_thanh_toan === ''
    ? Math.min(toNumber_(header.da_thanh_toan), total)
    : Math.min(round0_(toNumber_(payload.da_thanh_toan, 0)), total);
  var newDebt = total - paid;
  var oldDebt = toNumber_(header.cong_no);

  newLines.forEach(function (l) {
    appendRow_('CHI_TIET_NHAP', {
      ma_ct: nextId_('CTN', 'CHI_TIET_NHAP', 'ma_ct', 6),
      ma_phieu: ma, ma_sp: l.ma_sp, ten_sp: l.ten_sp,
      so_luong: l.so_luong, don_gia: l.don_gia, thanh_tien: l.thanh_tien
    });
    changeStock_(l.ma_sp, l.so_luong, 'NHAP', ma, opts.reason || 'Sửa phiếu nhập', email);
    var p = findRow_('SAN_PHAM', 'ma_sp', l.ma_sp);
    if (p) updateRow_('SAN_PHAM', p._row, { gia_nhap: l.don_gia, ngay_cap_nhat: nowStr_() });
  });

  // Điều chỉnh công nợ nhà cung cấp theo chênh lệch (xử lý cả khi đổi nhà cung cấp)
  var oldSupplier = header.ma_ncc ? findRow_('NHA_CUNG_CAP', 'ma_ncc', header.ma_ncc) : null;
  if (oldSupplier && oldSupplier.ma_ncc !== maNcc) {
    updateRow_('NHA_CUNG_CAP', oldSupplier._row, {
      cong_no: Math.max(0, toNumber_(oldSupplier.cong_no) - oldDebt),
      ngay_cap_nhat: nowStr_()
    });
  }
  if (supplier) {
    var baseDebt = (oldSupplier && oldSupplier.ma_ncc === maNcc)
      ? toNumber_(oldSupplier.cong_no) - oldDebt
      : toNumber_(supplier.cong_no);
    updateRow_('NHA_CUNG_CAP', supplier._row, {
      cong_no: Math.max(0, baseDebt + newDebt),
      ngay_cap_nhat: nowStr_()
    });
  }

  updateRow_('NHAP_HANG', header._row, {
    ngay_nhap: ngayNhap,
    ma_ncc: maNcc,
    ten_ncc: supplier ? supplier.ten_ncc : '',
    tong_tien: total,
    da_thanh_toan: paid,
    cong_no: newDebt,
    ghi_chu: payload.ghi_chu !== undefined ? payload.ghi_chu : header.ghi_chu,
    ngay_cap_nhat: nowStr_()
  });

  audit_('UPDATE_PURCHASE', ma, { oldTotal: header.tong_tien, newTotal: total, items: newLines.length, source: opts.source || '' });
  return getPurchase({ ma_phieu: ma });
}

function appendNote_(oldNote, newNote) {
  var a = String(oldNote || '').trim();
  var b = String(newNote || '').trim();
  if (!a) return b;
  if (!b) return a;
  return a + ' | ' + b;
}
