/**
 * Chi phí hoạt động – dùng để tính lợi nhuận ước tính.
 */

function listExpenses(params) {
  requireUser_();
  params = params || {};
  var q = String(params.q || '').trim();
  var range = (params.mode || params.from || params.to) ? resolveRange_(params) : null;
  var items = readRows_('CHI_PHI').filter(function (c) {
    if (range && !inRange_(c.ngay, range.from, range.to)) return false;
    if (q && !(containsText_(c.loai_chi_phi, q) || containsText_(c.mo_ta, q) || containsText_(c.ghi_chu, q))) return false;
    return true;
  }).map(function (c) {
    var o = stripInternal_(c);
    o.so_tien = toNumber_(o.so_tien);
    return o;
  });
  items.sort(compareDateDesc_);
  var paged = paginate_(items, params);
  paged.summary = { total: items.length, amount: sumBy_(items, 'so_tien') };
  return paged;
}

function saveExpense(payload) {
  requireUser_();
  payload = payload || {};
  var ngay = toIsoDate_(payload.ngay) || todayStr_();
  var loai = String(payload.loai_chi_phi || '').trim();
  var soTien = round0_(toNumber_(payload.so_tien, 0));
  assert_(loai, 'VALIDATION', 'Vui lòng nhập loại chi phí.');
  assert_(soTien > 0, 'VALIDATION', 'Số tiền chi phí phải lớn hơn 0.');
  return withLock_(function () {
    var ma = String(payload.ma_chi_phi || '').trim();
    var existing = ma ? findRow_('CHI_PHI', 'ma_chi_phi', ma) : null;
    if (existing) {
      updateRow_('CHI_PHI', existing._row, {
        ngay: ngay,
        loai_chi_phi: loai,
        mo_ta: payload.mo_ta || '',
        so_tien: soTien,
        phuong_thuc: payload.phuong_thuc || 'TIEN_MAT',
        ghi_chu: payload.ghi_chu || ''
      });
      audit_('UPDATE_EXPENSE', ma, { so_tien: soTien });
      return stripInternal_(findRow_('CHI_PHI', 'ma_chi_phi', ma));
    }
    var newMa = nextId_('CP', 'CHI_PHI', 'ma_chi_phi', 4);
    appendRow_('CHI_PHI', {
      ma_chi_phi: newMa, ngay: ngay, loai_chi_phi: loai, mo_ta: payload.mo_ta || '',
      so_tien: soTien, phuong_thuc: payload.phuong_thuc || 'TIEN_MAT',
      ghi_chu: payload.ghi_chu || '', nguoi_tao: currentEmail_(), ngay_tao: nowStr_()
    });
    audit_('CREATE_EXPENSE', newMa, { so_tien: soTien, loai: loai });
    return stripInternal_(findRow_('CHI_PHI', 'ma_chi_phi', newMa));
  });
}

function deleteExpense(payload) {
  requireAdmin_();
  var ma = String((payload && payload.ma_chi_phi) || '');
  return withLock_(function () {
    var row = requireRow_('CHI_PHI', 'ma_chi_phi', ma, 'Chi phí');
    getSheet_('CHI_PHI').deleteRow(row._row);
    invalidateCache_('CHI_PHI');
    audit_('DELETE_EXPENSE', ma, { so_tien: row.so_tien });
    return { deleted: true };
  });
}
