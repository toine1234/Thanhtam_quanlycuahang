/**
 * Danh mục, sản phẩm, nhà cung cấp, khách hàng.
 */

/* ------------------------------------------------------------------ */
/* Danh mục                                                            */
/* ------------------------------------------------------------------ */

function listCategories(params) {
  requireUser_();
  params = params || {};
  var cats = readRows_('DANH_MUC');
  var counts = {};
  readRows_('SAN_PHAM').forEach(function (p) {
    if (p.trang_thai === 'DANG_BAN') counts[p.ma_danh_muc] = (counts[p.ma_danh_muc] || 0) + 1;
  });
  var items = cats
    .filter(function (c) { return params.includeHidden || c.trang_thai !== 'NGUNG'; })
    .map(function (c) {
      var o = stripInternal_(c);
      o.so_san_pham = counts[c.ma_danh_muc] || 0;
      return o;
    });
  items.sort(function (a, b) { return toNumber_(a.thu_tu, 999) - toNumber_(b.thu_tu, 999); });
  return { items: items, total: items.length };
}

function saveCategory(payload) {
  requireUser_();
  payload = payload || {};
  var ten = String(payload.ten_danh_muc || '').trim();
  assert_(ten, 'VALIDATION', 'Vui lòng nhập tên danh mục.');
  return withLock_(function () {
    var ma = String(payload.ma_danh_muc || '').trim();
    var existing = ma ? findRow_('DANH_MUC', 'ma_danh_muc', ma) : null;
    if (existing) {
      updateRow_('DANH_MUC', existing._row, {
        ten_danh_muc: ten,
        mo_ta: payload.mo_ta || '',
        thu_tu: toNumber_(payload.thu_tu, 99),
        trang_thai: payload.trang_thai || 'HOAT_DONG'
      });
      // đồng bộ tên danh mục sang sản phẩm
      readRows_('SAN_PHAM').forEach(function (p) {
        if (p.ma_danh_muc === ma && p.ten_danh_muc !== ten) {
          updateRow_('SAN_PHAM', p._row, { ten_danh_muc: ten });
        }
      });
      audit_('UPDATE_CATEGORY', ma, { ten: ten });
      return stripInternal_(findRow_('DANH_MUC', 'ma_danh_muc', ma));
    }
    var newMa = nextId_('DM', 'DANH_MUC', 'ma_danh_muc', 2);
    appendRow_('DANH_MUC', {
      ma_danh_muc: newMa,
      ten_danh_muc: ten,
      mo_ta: payload.mo_ta || '',
      thu_tu: toNumber_(payload.thu_tu, 99),
      trang_thai: 'HOAT_DONG',
      ngay_tao: nowStr_()
    });
    audit_('CREATE_CATEGORY', newMa, { ten: ten });
    return { ma_danh_muc: newMa };
  });
}

function deleteCategory(payload) {
  requireAdmin_();
  payload = payload || {};
  var ma = String(payload.ma_danh_muc || '').trim();
  assert_(ma, 'VALIDATION', 'Thiếu mã danh mục.');
  var used = readRows_('SAN_PHAM').filter(function (p) { return p.ma_danh_muc === ma; });
  if (used.length) {
    throw appError_('CATEGORY_IN_USE',
      'Danh mục đang được ' + used.length + ' sản phẩm sử dụng. Hãy chuyển sản phẩm sang danh mục khác trước.');
  }
  return withLock_(function () {
    var row = findRow_('DANH_MUC', 'ma_danh_muc', ma);
    if (!row) throw appError_('NOT_FOUND', 'Danh mục không tồn tại.');
    getSheet_('DANH_MUC').deleteRow(row._row);
    invalidateCache_('DANH_MUC');
    audit_('DELETE_CATEGORY', ma, {});
    return { deleted: true };
  });
}

/* ------------------------------------------------------------------ */
/* Sản phẩm                                                            */
/* ------------------------------------------------------------------ */

function stockStatus_(ton, toiThieu) {
  var t = toNumber_(ton);
  if (t <= 0) return 'HET_HANG';
  if (t <= toNumber_(toiThieu)) return 'SAP_HET';
  return 'CON_HANG';
}

function productView_(p) {
  var o = stripInternal_(p);
  o.gia_nhap = toNumber_(o.gia_nhap);
  o.gia_ban = toNumber_(o.gia_ban);
  o.ton_kho = toNumber_(o.ton_kho);
  o.ton_toi_thieu = toNumber_(o.ton_toi_thieu);
  o.gia_tri_ton = round0_(o.ton_kho * o.gia_nhap);
  o.trang_thai_ton = stockStatus_(o.ton_kho, o.ton_toi_thieu);
  o.lai_gop = o.gia_ban - o.gia_nhap;
  return o;
}

function listProducts(params) {
  requireUser_();
  params = params || {};
  var rows = readRows_('SAN_PHAM');
  var q = String(params.q || params.search || '').trim();
  var cat = String(params.ma_danh_muc || '').trim();
  var status = String(params.trang_thai || '').trim();
  var onlyLow = !!params.sap_het;

  var items = rows.filter(function (p) {
    if (!params.includeHidden && p.trang_thai === 'NGUNG' && status !== 'NGUNG') return false;
    if (cat && p.ma_danh_muc !== cat) return false;
    if (status && p.trang_thai !== status) return false;
    if (onlyLow && stockStatus_(p.ton_kho, p.ton_toi_thieu) === 'CON_HANG') return false;
    if (q && !(containsText_(p.ten_sp, q) || containsText_(p.ma_sp, q))) return false;
    return true;
  }).map(productView_);

  items = sortRows_(items, params.sort || 'ten_sp', params.dir || 'asc');
  var paged = paginate_(items, params);
  paged.items = paged.items;
  paged.summary = {
    totalProducts: items.length,
    totalStock: sumBy_(items, 'ton_kho'),
    totalValue: sumBy_(items, 'gia_tri_ton'),
    lowStock: items.filter(function (p) { return p.trang_thai_ton !== 'CON_HANG'; }).length
  };
  return paged;
}

function getProduct(payload) {
  requireUser_();
  var ma = String((payload && payload.ma_sp) || '');
  var p = requireRow_('SAN_PHAM', 'ma_sp', ma, 'Sản phẩm');
  return productView_(p);
}

/** Tìm nhanh sản phẩm trùng / gần trùng tên để cảnh báo trước khi thêm mới. */
function findProductMatch(payload) {
  requireUser_();
  payload = payload || {};
  var ten = String(payload.ten_sp || '').trim();
  if (!ten) return { found: false };
  var match = findMatchingProductInfo_(ten, readRows_('SAN_PHAM'), { includeHidden: false, unit: payload.don_vi_tinh || '' });
  if (!match) return { found: false };
  return { found: true, score: Math.round(match.score * 100), product: productView_(match.product) };
}

function saveProduct(payload) {
  var user = requireUser_();
  payload = payload || {};
  var ten = String(payload.ten_sp || '').trim();
  assert_(ten, 'VALIDATION', 'Vui lòng nhập tên sản phẩm.');
  var giaBan = round0_(toNumber_(payload.gia_ban, 0));
  var giaNhap = round0_(toNumber_(payload.gia_nhap, 0));
  assert_(giaBan > 0, 'VALIDATION', 'Giá bán phải lớn hơn 0.');
  assert_(giaNhap >= 0, 'VALIDATION', 'Giá nhập không hợp lệ.');
  var maDanhMuc = String(payload.ma_danh_muc || '').trim();
  var cat = maDanhMuc ? findRow_('DANH_MUC', 'ma_danh_muc', maDanhMuc) : null;
  if (maDanhMuc && !cat) throw appError_('VALIDATION', 'Danh mục không tồn tại.');
  var maNcc = String(payload.ma_ncc || '').trim();
  var ncc = maNcc ? findRow_('NHA_CUNG_CAP', 'ma_ncc', maNcc) : null;
  var donVi = String(payload.don_vi_tinh || 'Cái').trim();
  var tonToiThieu = round0_(toNumber_(payload.ton_toi_thieu, settingNumber_('TON_TOI_THIEU_MAC_DINH', 5)));

  return withLock_(function () {
    var ma = String(payload.ma_sp || '').trim();
    var existing = ma ? findRow_('SAN_PHAM', 'ma_sp', ma) : null;
    if (existing) {
      updateRow_('SAN_PHAM', existing._row, {
        ten_sp: ten,
        ma_danh_muc: maDanhMuc,
        ten_danh_muc: cat ? cat.ten_danh_muc : '',
        don_vi_tinh: donVi,
        gia_nhap: giaNhap,
        gia_ban: giaBan,
        ton_toi_thieu: tonToiThieu,
        ma_ncc: maNcc,
        ten_ncc: ncc ? ncc.ten_ncc : '',
        ghi_chu: payload.ghi_chu || '',
        trang_thai: payload.trang_thai || existing.trang_thai || 'DANG_BAN',
        ngay_cap_nhat: nowStr_()
      });
      syncStockRow_(existing.ma_sp, existing.ten_sp, toNumber_(existing.ton_kho), tonToiThieu);
      audit_('UPDATE_PRODUCT', ma, { ten: ten, gia_ban: giaBan, gia_nhap: giaNhap });
      return getProduct({ ma_sp: ma });
    }

    var tonBanDau = round0_(toNumber_(payload.ton_kho, 0));
    if (tonBanDau < 0) tonBanDau = 0;

    // Thêm mới thủ công: nếu trùng / gần trùng tên sản phẩm đang kinh doanh thì cộng dồn tồn kho
    // vào sản phẩm đó thay vì tạo dòng trùng. Người dùng có thể buộc tạo mới bằng "tao_moi_rieng".
    var forceNew = payload.tao_moi_rieng === true || payload.tao_moi_rieng === 'true' || payload.tao_moi_rieng === 1;
    if (!forceNew) {
      var match = findMatchingProductInfo_(ten, readRows_('SAN_PHAM'), { includeHidden: false, unit: donVi });
      if (match) {
        var ex = match.product;
        var tonTruoc = toNumber_(ex.ton_kho);
        if (tonBanDau > 0) {
          changeStock_(ex.ma_sp, tonBanDau, 'NHAP', ex.ma_sp,
            'Cộng dồn tồn kho khi thêm sản phẩm trùng tên: ' + ten, user.email);
        }
        var mergePatch = { ngay_cap_nhat: nowStr_() };
        if (giaNhap > 0) mergePatch.gia_nhap = giaNhap;
        if (!(toNumber_(ex.gia_ban) > 0)) mergePatch.gia_ban = giaBan;
        if (!ex.don_vi_tinh && donVi) mergePatch.don_vi_tinh = donVi;
        if (!ex.ma_danh_muc && maDanhMuc) { mergePatch.ma_danh_muc = maDanhMuc; mergePatch.ten_danh_muc = cat ? cat.ten_danh_muc : ''; }
        if (!ex.ma_ncc && maNcc) { mergePatch.ma_ncc = maNcc; mergePatch.ten_ncc = ncc ? ncc.ten_ncc : ''; }
        if (!ex.ghi_chu && payload.ghi_chu) mergePatch.ghi_chu = payload.ghi_chu;
        updateRow_('SAN_PHAM', ex._row, mergePatch);
        syncStockRow_(ex.ma_sp, ex.ten_sp, toNumber_(findRow_('SAN_PHAM', 'ma_sp', ex.ma_sp).ton_kho), toNumber_(ex.ton_toi_thieu));
        audit_('MERGE_PRODUCT', ex.ma_sp, {
          ten: ex.ten_sp, ten_nhap: ten, added: tonBanDau, ton_truoc: tonTruoc,
          ton_sau: tonTruoc + tonBanDau, score: Math.round(match.score * 100)
        });
        var mergedView = getProduct({ ma_sp: ex.ma_sp });
        mergedView.merged = true;
        mergedView.added_stock = tonBanDau;
        mergedView.stock_before = tonTruoc;
        mergedView.match_score = Math.round(match.score * 100);
        mergedView.merged_from_name = ten;
        return mergedView;
      }
    }

    var newMa = nextId_('SP', 'SAN_PHAM', 'ma_sp', 4);
    appendRow_('SAN_PHAM', {
      ma_sp: newMa,
      ten_sp: ten,
      ma_danh_muc: maDanhMuc,
      ten_danh_muc: cat ? cat.ten_danh_muc : '',
      don_vi_tinh: donVi,
      gia_nhap: giaNhap,
      gia_ban: giaBan,
      ton_kho: tonBanDau,
      ton_toi_thieu: tonToiThieu,
      ma_ncc: maNcc,
      ten_ncc: ncc ? ncc.ten_ncc : '',
      trang_thai: 'DANG_BAN',
      ghi_chu: payload.ghi_chu || '',
      ngay_tao: nowStr_(),
      ngay_cap_nhat: nowStr_()
    });
    syncStockRow_(newMa, ten, tonBanDau, tonToiThieu);
    if (tonBanDau > 0) {
      writeStockLedger_({
        ma_sp: newMa, ten_sp: ten, loai: 'NHAP_BAN_DAU', so_luong_thay_doi: tonBanDau,
        ton_truoc: 0, ton_sau: tonBanDau, tham_chieu: newMa, ly_do: 'Tồn kho khi tạo sản phẩm'
      });
    }
    audit_('CREATE_PRODUCT', newMa, { ten: ten, ton: tonBanDau });
    var createdView = getProduct({ ma_sp: newMa });
    createdView.merged = false;
    return createdView;
  });
}

function setProductStatus(payload) {
  requireAdmin_();
  payload = payload || {};
  var ma = String(payload.ma_sp || '');
  var status = String(payload.trang_thai || '');
  assert_(['DANG_BAN', 'NGUNG'].indexOf(status) >= 0, 'VALIDATION', 'Trạng thái không hợp lệ.');
  return withLock_(function () {
    var p = requireRow_('SAN_PHAM', 'ma_sp', ma, 'Sản phẩm');
    updateRow_('SAN_PHAM', p._row, { trang_thai: status, ngay_cap_nhat: nowStr_() });
    syncStockRow_(p.ma_sp, p.ten_sp, toNumber_(p.ton_kho), toNumber_(p.ton_toi_thieu));
    audit_(status === 'NGUNG' ? 'ARCHIVE_PRODUCT' : 'RESTORE_PRODUCT', ma, {});
    return { ma_sp: ma, trang_thai: status };
  });
}

function deleteProduct(payload) {
  requireAdmin_();
  var ma = String((payload && payload.ma_sp) || '');
  return withLock_(function () {
    var p = requireRow_('SAN_PHAM', 'ma_sp', ma, 'Sản phẩm');
    var usedSale = readRows_('CHI_TIET_BAN').some(function (r) { return r.ma_sp === ma; });
    var usedPurchase = readRows_('CHI_TIET_NHAP').some(function (r) { return r.ma_sp === ma; });
    if (usedSale || usedPurchase) {
      throw appError_('PRODUCT_IN_USE',
        'Sản phẩm đã phát sinh giao dịch nên không thể xóa. Hãy dùng chức năng "Ngừng kinh doanh" để giữ lịch sử.');
    }
    getSheet_('SAN_PHAM').deleteRow(p._row);
    invalidateCache_('SAN_PHAM');
    var kho = findRow_('KHO', 'ma_sp', ma);
    if (kho) { getSheet_('KHO').deleteRow(kho._row); invalidateCache_('KHO'); }
    audit_('DELETE_PRODUCT', ma, { ten: p.ten_sp });
    return { deleted: true };
  });
}

function syncStockRow_(maSp, tenSp, ton, toiThieu) {
  var row = findRow_('KHO', 'ma_sp', maSp);
  var p = findRow_('SAN_PHAM', 'ma_sp', maSp);
  var giaTri = round0_(ton * toNumber_(p ? p.gia_nhap : 0));
  var status = stockStatus_(ton, toiThieu);
  var patch = {
    ten_sp: tenSp, ton_kho: ton, ton_toi_thieu: toiThieu,
    gia_tri_ton: giaTri, trang_thai: status, cap_nhat_luc: nowStr_()
  };
  if (row) updateRow_('KHO', row._row, patch);
  else appendRow_('KHO', {
    ma_sp: maSp, ten_sp: tenSp, ton_kho: ton, ton_toi_thieu: toiThieu,
    gia_tri_ton: giaTri, trang_thai: status, cap_nhat_luc: nowStr_()
  });
}

/* ------------------------------------------------------------------ */
/* Nhà cung cấp                                                        */
/* ------------------------------------------------------------------ */

function supplierStats_() {
  var stats = {};
  readRows_('NHAP_HANG').forEach(function (p) {
    if (p.trang_thai === 'HUY') return;
    var s = stats[p.ma_ncc] || (stats[p.ma_ncc] = { count: 0, total: 0 });
    s.count += 1;
    s.total += toNumber_(p.tong_tien);
  });
  return stats;
}

function listSuppliers(params) {
  requireUser_();
  params = params || {};
  var q = String(params.q || '').trim();
  var stats = supplierStats_();
  var items = readRows_('NHA_CUNG_CAP').filter(function (s) {
    if (!params.includeHidden && s.trang_thai === 'NGUNG') return false;
    if (q && !(containsText_(s.ten_ncc, q) || containsText_(s.dien_thoai, q) || containsText_(s.ma_ncc, q) || containsText_(s.ma_so_thue, q))) return false;
    return true;
  }).map(function (s) {
    var o = stripInternal_(s);
    var st = stats[s.ma_ncc] || { count: 0, total: 0 };
    o.so_phieu_nhap = st.count;
    o.tong_tien_nhap = st.total;
    o.cong_no = toNumber_(o.cong_no);
    return o;
  });
  items = sortRows_(items, params.sort || 'ten_ncc', params.dir || 'asc');
  var paged = paginate_(items, params);
  paged.summary = {
    total: items.length,
    debt: sumBy_(items, 'cong_no')
  };
  return paged;
}

function saveSupplier(payload) {
  requireUser_();
  payload = payload || {};
  var ten = String(payload.ten_ncc || '').trim();
  assert_(ten, 'VALIDATION', 'Vui lòng nhập tên nhà cung cấp.');
  return withLock_(function () {
    var ma = String(payload.ma_ncc || '').trim();
    var existing = ma ? findRow_('NHA_CUNG_CAP', 'ma_ncc', ma) : null;
    if (existing) {
      updateRow_('NHA_CUNG_CAP', existing._row, {
        ten_ncc: ten,
        dien_thoai: payload.dien_thoai || '',
        dia_chi: payload.dia_chi || '',
        ma_so_thue: payload.ma_so_thue || '',
        nguoi_lien_he: payload.nguoi_lien_he || '',
        ghi_chu: payload.ghi_chu || '',
        trang_thai: payload.trang_thai || existing.trang_thai || 'HOAT_DONG',
        ngay_cap_nhat: nowStr_()
      });
      // đồng bộ tên NCC sang sản phẩm / phiếu nhập
      readRows_('SAN_PHAM').forEach(function (p) {
        if (p.ma_ncc === ma && p.ten_ncc !== ten) updateRow_('SAN_PHAM', p._row, { ten_ncc: ten });
      });
      audit_('UPDATE_SUPPLIER', ma, { ten: ten });
      return stripInternal_(findRow_('NHA_CUNG_CAP', 'ma_ncc', ma));
    }
    var newMa = nextId_('NCC', 'NHA_CUNG_CAP', 'ma_ncc', 3);
    appendRow_('NHA_CUNG_CAP', {
      ma_ncc: newMa, ten_ncc: ten, dien_thoai: payload.dien_thoai || '',
      dia_chi: payload.dia_chi || '', ma_so_thue: payload.ma_so_thue || '',
      nguoi_lien_he: payload.nguoi_lien_he || '', cong_no: 0, ghi_chu: payload.ghi_chu || '',
      trang_thai: 'HOAT_DONG', ngay_tao: nowStr_(), ngay_cap_nhat: nowStr_()
    });
    audit_('CREATE_SUPPLIER', newMa, { ten: ten });
    return stripInternal_(findRow_('NHA_CUNG_CAP', 'ma_ncc', newMa));
  });
}

function deleteSupplier(payload) {
  requireAdmin_();
  var ma = String((payload && payload.ma_ncc) || '');
  return withLock_(function () {
    var s = requireRow_('NHA_CUNG_CAP', 'ma_ncc', ma, 'Nhà cung cấp');
    var used = readRows_('NHAP_HANG').some(function (p) { return p.ma_ncc === ma; });
    if (used) throw appError_('SUPPLIER_IN_USE', 'Nhà cung cấp đã có phiếu nhập. Hãy chuyển sang trạng thái ngừng sử dụng.');
    getSheet_('NHA_CUNG_CAP').deleteRow(s._row);
    invalidateCache_('NHA_CUNG_CAP');
    audit_('DELETE_SUPPLIER', ma, { ten: s.ten_ncc });
    return { deleted: true };
  });
}

function getSupplierDetail(payload) {
  requireUser_();
  var ma = String((payload && payload.ma_ncc) || '');
  var s = requireRow_('NHA_CUNG_CAP', 'ma_ncc', ma, 'Nhà cung cấp');
  var purchases = readRows_('NHAP_HANG').filter(function (p) { return p.ma_ncc === ma; }).map(stripInternal_);
  purchases.sort(compareDateDesc_);
  var invoices = readRows_('HOA_DON_PDF').filter(function (i) {
    return i.ma_ncc === ma || (s.ma_so_thue && String(i.ma_so_thue_nban) === String(s.ma_so_thue));
  }).map(stripInternal_);
  invoices.sort(compareDateDesc_);
  return {
    supplier: stripInternal_(s),
    purchases: purchases,
    invoices: invoices,
    stats: {
      purchaseCount: purchases.filter(function (p) { return p.trang_thai !== 'HUY'; }).length,
      purchaseTotal: sumBy_(purchases.filter(function (p) { return p.trang_thai !== 'HUY'; }), 'tong_tien'),
      debt: toNumber_(s.cong_no),
      invoiceCount: invoices.length
    }
  };
}

/* ------------------------------------------------------------------ */
/* Khách hàng                                                          */
/* ------------------------------------------------------------------ */

function listCustomers(params) {
  requireUser_();
  params = params || {};
  var q = String(params.q || '').trim();
  var items = readRows_('KHACH_HANG').filter(function (c) {
    if (!params.includeHidden && c.trang_thai === 'NGUNG') return false;
    if (q && !(containsText_(c.ten_kh, q) || containsText_(c.dien_thoai, q) || containsText_(c.ma_kh, q))) return false;
    return true;
  }).map(function (c) {
    var o = stripInternal_(c);
    o.so_lan_mua = toNumber_(o.so_lan_mua);
    o.tong_tien_mua = toNumber_(o.tong_tien_mua);
    o.cong_no = toNumber_(o.cong_no);
    return o;
  });
  items = sortRows_(items, params.sort || 'ten_kh', params.dir || 'asc');
  var paged = paginate_(items, params);
  paged.summary = {
    total: items.length,
    debt: sumBy_(items, 'cong_no'),
    revenue: sumBy_(items, 'tong_tien_mua')
  };
  return paged;
}

function saveCustomer(payload) {
  requireUser_();
  payload = payload || {};
  var ten = String(payload.ten_kh || '').trim();
  assert_(ten, 'VALIDATION', 'Vui lòng nhập tên khách hàng.');
  return withLock_(function () {
    var ma = String(payload.ma_kh || '').trim();
    var existing = ma ? findRow_('KHACH_HANG', 'ma_kh', ma) : null;
    if (existing) {
      updateRow_('KHACH_HANG', existing._row, {
        ten_kh: ten,
        dien_thoai: payload.dien_thoai || '',
        dia_chi: payload.dia_chi || '',
        ghi_chu: payload.ghi_chu || '',
        trang_thai: payload.trang_thai || existing.trang_thai || 'HOAT_DONG',
        ngay_cap_nhat: nowStr_()
      });
      audit_('UPDATE_CUSTOMER', ma, { ten: ten });
      return stripInternal_(findRow_('KHACH_HANG', 'ma_kh', ma));
    }
    var newMa = nextId_('KH', 'KHACH_HANG', 'ma_kh', 4);
    appendRow_('KHACH_HANG', {
      ma_kh: newMa, ten_kh: ten, dien_thoai: payload.dien_thoai || '',
      dia_chi: payload.dia_chi || '', so_lan_mua: 0, tong_tien_mua: 0, cong_no: 0,
      ghi_chu: payload.ghi_chu || '', trang_thai: 'HOAT_DONG',
      ngay_tao: nowStr_(), ngay_cap_nhat: nowStr_()
    });
    audit_('CREATE_CUSTOMER', newMa, { ten: ten });
    return stripInternal_(findRow_('KHACH_HANG', 'ma_kh', newMa));
  });
}

function deleteCustomer(payload) {
  requireAdmin_();
  var ma = String((payload && payload.ma_kh) || '');
  return withLock_(function () {
    var c = requireRow_('KHACH_HANG', 'ma_kh', ma, 'Khách hàng');
    var used = readRows_('BAN_HANG').some(function (h) { return h.ma_kh === ma; });
    if (used) throw appError_('CUSTOMER_IN_USE', 'Khách hàng đã có lịch sử mua hàng. Hãy chuyển sang trạng thái ngừng sử dụng.');
    getSheet_('KHACH_HANG').deleteRow(c._row);
    invalidateCache_('KHACH_HANG');
    audit_('DELETE_CUSTOMER', ma, { ten: c.ten_kh });
    return { deleted: true };
  });
}

function getCustomerDetail(payload) {
  requireUser_();
  var ma = String((payload && payload.ma_kh) || '');
  var c = requireRow_('KHACH_HANG', 'ma_kh', ma, 'Khách hàng');
  var sales = readRows_('BAN_HANG').filter(function (h) { return h.ma_kh === ma; }).map(stripInternal_);
  sales.sort(compareDateDesc_);
  return {
    customer: stripInternal_(c),
    sales: sales,
    stats: {
      count: sales.filter(function (h) { return h.trang_thai !== 'HUY'; }).length,
      revenue: sumBy_(sales.filter(function (h) { return h.trang_thai !== 'HUY'; }), 'thanh_toan'),
      debt: toNumber_(c.cong_no)
    }
  };
}

/** Tìm nhanh khách hàng theo số điện thoại (dùng ở màn hình bán hàng). */
function findCustomerByPhone(payload) {
  requireUser_();
  var phone = String((payload && payload.dien_thoai) || '').replace(/[^\d]/g, '');
  if (!phone) return null;
  var rows = readRows_('KHACH_HANG');
  for (var i = 0; i < rows.length; i++) {
    var p = String(rows[i].dien_thoai || '').replace(/[^\d]/g, '');
    if (p && p === phone) return stripInternal_(rows[i]);
  }
  return null;
}
