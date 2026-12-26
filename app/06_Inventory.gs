/**
 * Quản lý kho: biến động tồn kho, điều chỉnh có lý do, lịch sử kho.
 *
 * Quy tắc bất biến: mọi thay đổi ton_kho đều phải đi qua changeStock_()
 * và tạo một dòng trong LICH_SU_KHO.
 */

function writeStockLedger_(entry) {
  var ma = nextId_('LSK', 'LICH_SU_KHO', 'ma_ls', 6);
  appendRow_('LICH_SU_KHO', {
    ma_ls: ma,
    thoi_gian: entry.thoi_gian || nowStr_(),
    ma_sp: entry.ma_sp,
    ten_sp: entry.ten_sp || '',
    loai: entry.loai || 'DIEU_CHINH',
    so_luong_thay_doi: toNumber_(entry.so_luong_thay_doi),
    ton_truoc: toNumber_(entry.ton_truoc),
    ton_sau: toNumber_(entry.ton_sau),
    tham_chieu: entry.tham_chieu || '',
    ly_do: entry.ly_do || '',
    nguoi_thuc_hien: entry.nguoi_thuc_hien || currentEmail_()
  });
  return ma;
}

function currentEmail_() {
  try {
    return Session.getActiveUser().getEmail() || Session.getEffectiveUser().getEmail() || '';
  } catch (e) {
    return '';
  }
}

/**
 * Thay đổi tồn kho một sản phẩm.
 * @param {string} maSp
 * @param {number} delta  số lượng thay đổi (+ nhập, - xuất)
 * @param {string} loai   NHAP | BAN | DIEU_CHINH | HUY_NHAP | HUY_BAN | NHAP_BAN_DAU
 * @param {string} thamChieu mã phiếu / hóa đơn liên quan
 * @param {string} lyDo
 * @param {string} email
 */
function changeStock_(maSp, delta, loai, thamChieu, lyDo, email, allowNegative) {
  var p = findRow_('SAN_PHAM', 'ma_sp', maSp);
  if (!p) throw appError_('NOT_FOUND', 'Sản phẩm không tồn tại: ' + maSp);
  var before = toNumber_(p.ton_kho);
  var change = toNumber_(delta);
  var after = before + change;
  if (after < 0 && !allowNegative) {
    throw appError_('INSUFFICIENT_STOCK',
      'Không đủ tồn kho cho "' + p.ten_sp + '". Hiện còn ' + before + ' ' + (p.don_vi_tinh || '') +
      ', cần ' + Math.abs(change) + '.',
      { ma_sp: maSp, ten_sp: p.ten_sp, ton_kho: before, can: Math.abs(change) });
  }
  updateRow_('SAN_PHAM', p._row, { ton_kho: after, ngay_cap_nhat: nowStr_() });
  syncStockRow_(p.ma_sp, p.ten_sp, after, toNumber_(p.ton_toi_thieu));
  writeStockLedger_({
    ma_sp: maSp,
    ten_sp: p.ten_sp,
    loai: loai,
    so_luong_thay_doi: change,
    ton_truoc: before,
    ton_sau: after,
    tham_chieu: thamChieu || '',
    ly_do: lyDo || '',
    nguoi_thuc_hien: email || currentEmail_()
  });
  return { ma_sp: maSp, ton_truoc: before, ton_sau: after, thay_doi: change };
}

/* ------------------------------------------------------------------ */
/* Tồn kho                                                             */
/* ------------------------------------------------------------------ */

function listInventory(params) {
  requireUser_();
  params = params || {};
  var q = String(params.q || '').trim();
  var onlyLow = !!params.sap_het;
  var products = readRows_('SAN_PHAM').filter(function (p) { return p.trang_thai !== 'NGUNG' || params.includeHidden; });
  var khoMap = {};
  readRows_('KHO').forEach(function (k) { khoMap[k.ma_sp] = k; });

  var items = products.map(function (p) {
    var k = khoMap[p.ma_sp] || {};
    var ton = toNumber_(p.ton_kho);
    var toiThieu = toNumber_(p.ton_toi_thieu);
    var giaNhap = toNumber_(p.gia_nhap);
    return {
      ma_sp: p.ma_sp,
      ten_sp: p.ten_sp,
      ma_danh_muc: p.ma_danh_muc,
      ten_danh_muc: p.ten_danh_muc,
      don_vi_tinh: p.don_vi_tinh,
      gia_nhap: giaNhap,
      gia_ban: toNumber_(p.gia_ban),
      ton_kho: ton,
      ton_toi_thieu: toiThieu,
      gia_tri_ton: round0_(ton * giaNhap),
      trang_thai: stockStatus_(ton, toiThieu),
      cap_nhat_luc: k.cap_nhat_luc || p.ngay_cap_nhat || ''
    };
  }).filter(function (it) {
    if (onlyLow && it.trang_thai === 'CON_HANG') return false;
    if (q && !(containsText_(it.ten_sp, q) || containsText_(it.ma_sp, q))) return false;
    return true;
  });

  items = sortRows_(items, params.sort || 'ten_sp', params.dir || 'asc');
  var paged = paginate_(items, params);
  paged.summary = {
    totalProducts: items.length,
    totalQuantity: sumBy_(items, 'ton_kho'),
    totalValue: sumBy_(items, 'gia_tri_ton'),
    lowStock: items.filter(function (i) { return i.trang_thai === 'SAP_HET'; }).length,
    outOfStock: items.filter(function (i) { return i.trang_thai === 'HET_HANG'; }).length
  };
  return paged;
}

function getLowStock() {
  requireUser_();
  var items = listInventory({ sap_het: true, pageSize: APP.MAX_PAGE_SIZE }).items;
  return { items: items, total: items.length };
}

function adjustStock(payload) {
  var user = requireAdmin_();
  payload = payload || {};
  var ma = String(payload.ma_sp || '');
  var reason = String(payload.ly_do || '').trim();
  assert_(ma, 'VALIDATION', 'Thiếu mã sản phẩm.');
  assert_(reason.length >= 3, 'VALIDATION', 'Vui lòng ghi rõ lý do điều chỉnh tồn kho (ít nhất 3 ký tự).');
  var mode = String(payload.mode || 'SET').toUpperCase();
  return withLock_(function () {
    var p = requireRow_('SAN_PHAM', 'ma_sp', ma, 'Sản phẩm');
    var before = toNumber_(p.ton_kho);
    var after;
    if (mode === 'DELTA') {
      after = before + toNumber_(payload.so_luong, 0);
    } else {
      after = toNumber_(payload.so_luong, before);
    }
    assert_(after >= 0, 'VALIDATION', 'Tồn kho sau điều chỉnh không được âm.');
    if (after === before) {
      throw appError_('NO_CHANGE', 'Tồn kho không thay đổi. Vui lòng nhập số lượng khác.');
    }
    var result = changeStock_(ma, after - before, 'DIEU_CHINH', 'DC-' + ma, reason, user.email);
    audit_('ADJUST_STOCK', ma, { truoc: before, sau: after, ly_do: reason });
    return result;
  });
}

function listStockLedger(params) {
  requireUser_();
  params = params || {};
  var q = String(params.q || '').trim();
  var ma = String(params.ma_sp || '').trim();
  var loai = String(params.loai || '').trim();
  var range = params.mode || params.from || params.to ? resolveRange_(params) : null;

  var items = readRows_('LICH_SU_KHO').filter(function (r) {
    if (ma && r.ma_sp !== ma) return false;
    if (loai && r.loai !== loai) return false;
    if (q && !(containsText_(r.ten_sp, q) || containsText_(r.ma_sp, q) || containsText_(r.tham_chieu, q) || containsText_(r.ly_do, q))) return false;
    if (range && !inRange_(String(r.thoi_gian).slice(0, 10), range.from, range.to)) return false;
    return true;
  }).map(function (r) {
    var o = stripInternal_(r);
    o.so_luong_thay_doi = toNumber_(o.so_luong_thay_doi);
    o.ton_truoc = toNumber_(o.ton_truoc);
    o.ton_sau = toNumber_(o.ton_sau);
    return o;
  });

  items.sort(function (a, b) {
    var byTime = String(b.thoi_gian).localeCompare(String(a.thoi_gian));
    if (byTime !== 0) return byTime;
    return String(b.ma_ls).localeCompare(String(a.ma_ls));
  });
  var paged = paginate_(items, params);
  paged.summary = {
    total: items.length,
    nhap: sumBy_(items.filter(function (i) { return i.so_luong_thay_doi > 0; }), 'so_luong_thay_doi'),
    xuat: Math.abs(sumBy_(items.filter(function (i) { return i.so_luong_thay_doi < 0; }), 'so_luong_thay_doi'))
  };
  return paged;
}
