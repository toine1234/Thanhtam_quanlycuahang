/**
 * Bán hàng (POS): tạo hóa đơn, trừ tồn kho, cập nhật doanh thu & công nợ khách hàng.
 */

var PAYMENT_METHODS = ['TIEN_MAT', 'CHUYEN_KHOAN', 'KHAC'];

function createSale(payload) {
  var user = requireUser_();
  return withLock_(function () {
    return createSaleInternal_(payload, user.email);
  });
}

function createSaleInternal_(payload, email, options) {
  payload = payload || {};
  options = options || {};
  var user = getUser_();
  var isAdmin = user.isAdmin || options.demo;
  var ngayBan = toIsoDate_(payload.ngay_ban) || todayStr_();
  var lines = normalizeSaleLines_(payload.items, isAdmin);
  assert_(lines.length > 0, 'VALIDATION', 'Giỏ hàng đang trống. Vui lòng chọn sản phẩm.');

  var allowOversell = !!payload.allowOversell && isAdmin && (options.demo || settingBool_('CHO_PHEP_BAN_VUOT_TON', false));
  var problems = [];
  lines.forEach(function (l) {
    var p = requireRow_('SAN_PHAM', 'ma_sp', l.ma_sp, 'Sản phẩm');
    if (p.trang_thai === 'NGUNG' && !options.demo) {
      problems.push('"' + p.ten_sp + '" đã ngừng kinh doanh.');
    }
    if (toNumber_(p.ton_kho) < l.so_luong && !allowOversell) {
      problems.push('"' + p.ten_sp + '" chỉ còn ' + toNumber_(p.ton_kho) + ' ' + (p.don_vi_tinh || '') + '.');
    }
  });
  if (problems.length) {
    throw appError_('INSUFFICIENT_STOCK',
      'Không thể bán vì tồn kho không đủ: ' + problems.join(' '),
      { problems: problems, canOversell: user.isAdmin });
  }

  var subtotal = 0;
  lines.forEach(function (l) { subtotal += l.thanh_tien; });
  var discount = round0_(toNumber_(payload.giam_gia, 0));
  assert_(discount >= 0, 'VALIDATION', 'Giảm giá không hợp lệ.');
  if (discount > subtotal) discount = subtotal;
  var total = subtotal - discount;

  // Khách hàng
  var customer = null;
  var maKh = String(payload.ma_kh || '').trim();
  if (maKh) {
    customer = findRow_('KHACH_HANG', 'ma_kh', maKh);
    if (!customer) throw appError_('VALIDATION', 'Khách hàng không tồn tại.');
  } else if (String(payload.ten_kh || '').trim()) {
    customer = createCustomerInternal_(payload.ten_kh, payload.dien_thoai || '', payload.dia_chi || '', email);
  }

  var paid = payload.thanh_toan === undefined || payload.thanh_toan === null || payload.thanh_toan === ''
    ? total : round0_(toNumber_(payload.thanh_toan, 0));
  assert_(paid >= 0, 'VALIDATION', 'Số tiền thanh toán không hợp lệ.');
  if (paid > total) paid = total;
  var debt = total - paid;
  if (debt > 0 && !customer) {
    throw appError_('CUSTOMER_REQUIRED', 'Đơn hàng còn nợ ' + debt + 'đ nhưng chưa chọn khách hàng. Vui lòng chọn khách hàng hoặc thu đủ tiền.');
  }

  var method = String(payload.phuong_thuc || 'TIEN_MAT').toUpperCase();
  if (PAYMENT_METHODS.indexOf(method) < 0) method = 'TIEN_MAT';

  var given = method === 'TIEN_MAT'
    ? round0_(toNumber_(payload.tien_khach_dua, paid))
    : paid;
  if (given < paid) given = paid;
  var change = Math.max(0, given - paid);

  var maHoaDon = nextDailyId_('HD', 'BAN_HANG', 'ma_hoa_don', ngayBan);
  appendRow_('BAN_HANG', {
    ma_hoa_don: maHoaDon,
    ngay_ban: ngayBan,
    ma_kh: customer ? customer.ma_kh : '',
    ten_kh: customer ? customer.ten_kh : '',
    tong_tien: subtotal,
    giam_gia: discount,
    thanh_toan: paid,
    cong_no: debt,
    phuong_thuc: method,
    tien_khach_dua: given,
    tien_thua: change,
    trang_thai: 'HOAN_TAT',
    ghi_chu: payload.ghi_chu || '',
    nguoi_tao: email || currentEmail_(),
    ngay_tao: nowStr_(),
    ngay_cap_nhat: nowStr_()
  });

  lines.forEach(function (l) {
    appendRow_('CHI_TIET_BAN', {
      ma_ct: nextId_('CTB', 'CHI_TIET_BAN', 'ma_ct', 6),
      ma_hoa_don: maHoaDon,
      ma_sp: l.ma_sp,
      ten_sp: l.ten_sp,
      so_luong: l.so_luong,
      don_gia: l.don_gia,
      gia_von: l.gia_von,
      thanh_tien: l.thanh_tien
    });
    changeStock_(l.ma_sp, -l.so_luong, 'BAN', maHoaDon, allowOversell ? 'Bán hàng (vượt tồn có xác nhận)' : 'Bán hàng', email, allowOversell);
  });

  if (customer) {
    updateRow_('KHACH_HANG', customer._row, {
      so_lan_mua: toNumber_(customer.so_lan_mua) + 1,
      tong_tien_mua: toNumber_(customer.tong_tien_mua) + total,
      cong_no: toNumber_(customer.cong_no) + debt,
      ngay_cap_nhat: nowStr_()
    });
  }

  audit_('CREATE_SALE', maHoaDon, {
    total: total, paid: paid, debt: debt, items: lines.length, customer: customer ? customer.ma_kh : ''
  });
  return getSale({ ma_hoa_don: maHoaDon });
}

function normalizeSaleLines_(items, allowPriceOverride) {
  assert_(Array.isArray(items), 'VALIDATION', 'Danh sách sản phẩm không hợp lệ.');
  var lines = [];
  var seen = {};
  items.forEach(function (it) {
    var ma = String(it.ma_sp || '').trim();
    if (!ma) return;
    if (seen[ma]) throw appError_('DUPLICATE_ITEM', 'Sản phẩm bị trùng trong giỏ hàng.');
    seen[ma] = true;
    var p = requireRow_('SAN_PHAM', 'ma_sp', ma, 'Sản phẩm');
    var qty = round0_(toNumber_(it.so_luong, 0));
    assert_(qty > 0, 'VALIDATION', 'Số lượng của "' + p.ten_sp + '" phải lớn hơn 0.');
    var price = toNumber_(p.gia_ban);
    if (allowPriceOverride && it.don_gia !== undefined && it.don_gia !== null && it.don_gia !== '' &&
        settingBool_('CHO_PHEP_SUA_GIA', false)) {
      price = round0_(toNumber_(it.don_gia, price));
      assert_(price >= 0, 'VALIDATION', 'Đơn giá không hợp lệ.');
    }
    lines.push({
      ma_sp: ma,
      ten_sp: p.ten_sp,
      so_luong: qty,
      don_gia: price,
      gia_von: toNumber_(p.gia_nhap),
      thanh_tien: round0_(qty * price)
    });
  });
  return lines;
}

function createCustomerInternal_(ten, dienThoai, diaChi, email) {
  var name = String(ten || '').trim();
  if (!name) return null;
  // Nếu số điện thoại đã tồn tại thì dùng lại
  var phone = String(dienThoai || '').replace(/[^\d]/g, '');
  if (phone) {
    var found = readRows_('KHACH_HANG').filter(function (c) {
      return String(c.dien_thoai || '').replace(/[^\d]/g, '') === phone;
    })[0];
    if (found) return found;
  }
  var ma = nextId_('KH', 'KHACH_HANG', 'ma_kh', 4);
  appendRow_('KHACH_HANG', {
    ma_kh: ma, ten_kh: name, dien_thoai: dienThoai || '', dia_chi: diaChi || '',
    so_lan_mua: 0, tong_tien_mua: 0, cong_no: 0, ghi_chu: 'Tạo từ màn hình bán hàng',
    trang_thai: 'HOAT_DONG', ngay_tao: nowStr_(), ngay_cap_nhat: nowStr_()
  });
  return findRow_('KHACH_HANG', 'ma_kh', ma);
}

function listSales(params) {
  requireUser_();
  params = params || {};
  var q = String(params.q || '').trim();
  var method = String(params.phuong_thuc || '').trim();
  var status = String(params.trang_thai || '').trim();
  var maKh = String(params.ma_kh || '').trim();
  var range = (params.mode || params.from || params.to) ? resolveRange_(params) : null;

  var items = readRows_('BAN_HANG').filter(function (h) {
    if (method && h.phuong_thuc !== method) return false;
    if (status && h.trang_thai !== status) return false;
    if (maKh && h.ma_kh !== maKh) return false;
    if (range && !inRange_(h.ngay_ban, range.from, range.to)) return false;
    if (q && !(containsText_(h.ma_hoa_don, q) || containsText_(h.ten_kh, q) || containsText_(h.ghi_chu, q))) return false;
    return true;
  }).map(function (h) {
    var o = stripInternal_(h);
    o.tong_tien = toNumber_(o.tong_tien);
    o.giam_gia = toNumber_(o.giam_gia);
    o.thanh_toan = toNumber_(o.thanh_toan);
    o.cong_no = toNumber_(o.cong_no);
    o.tien_khach_dua = toNumber_(o.tien_khach_dua);
    o.tien_thua = toNumber_(o.tien_thua);
    return o;
  });

  items.sort(compareDateDesc_);
  var paged = paginate_(items, params);
  var active = items.filter(function (i) { return i.trang_thai !== 'HUY'; });
  paged.summary = {
    count: active.length,
    revenue: sumBy_(active, 'tong_tien') - sumBy_(active, 'giam_gia'),
    collected: sumBy_(active, 'thanh_toan'),
    debt: sumBy_(active, 'cong_no')
  };
  return paged;
}

function getSale(payload) {
  requireUser_();
  var ma = String((payload && payload.ma_hoa_don) || '');
  var header = requireRow_('BAN_HANG', 'ma_hoa_don', ma, 'Hóa đơn');
  var items = findRows_('CHI_TIET_BAN', 'ma_hoa_don', ma).map(function (d) {
    var o = stripInternal_(d);
    o.so_luong = toNumber_(o.so_luong);
    o.don_gia = toNumber_(o.don_gia);
    o.gia_von = toNumber_(o.gia_von);
    o.thanh_tien = toNumber_(o.thanh_tien);
    o.loi_nhuan = round0_((o.don_gia - o.gia_von) * o.so_luong);
    return o;
  });
  var h = stripInternal_(header);
  ['tong_tien', 'giam_gia', 'thanh_toan', 'cong_no', 'tien_khach_dua', 'tien_thua'].forEach(function (k) {
    h[k] = toNumber_(h[k]);
  });
  var customer = header.ma_kh ? findRow_('KHACH_HANG', 'ma_kh', header.ma_kh) : null;
  var cost = items.reduce(function (s, i) { return s + i.gia_von * i.so_luong; }, 0);
  var profit = (h.tong_tien - h.giam_gia) - cost;
  var user = getUser_();
  return {
    sale: h,
    items: items.map(function (i) {
      if (!user.isAdmin) delete i.loi_nhuan;
      return i;
    }),
    customer: customer ? stripInternal_(customer) : null,
    profit: user.isAdmin ? profit : null,
    cost: user.isAdmin ? cost : null
  };
}

function cancelSale(payload) {
  var user = requireAdmin_();
  payload = payload || {};
  var ma = String(payload.ma_hoa_don || '');
  var reason = String(payload.ly_do || '').trim();
  assert_(reason.length >= 3, 'VALIDATION', 'Vui lòng ghi lý do hủy hóa đơn.');
  return withLock_(function () {
    var header = requireRow_('BAN_HANG', 'ma_hoa_don', ma, 'Hóa đơn');
    if (header.trang_thai === 'HUY') throw appError_('ALREADY_CANCELLED', 'Hóa đơn này đã được hủy.');

    var items = findRows_('CHI_TIET_BAN', 'ma_hoa_don', ma);
    items.forEach(function (it) {
      changeStock_(it.ma_sp, toNumber_(it.so_luong), 'HUY_BAN', ma, 'Hủy hóa đơn: ' + reason, user.email);
    });

    if (header.ma_kh) {
      var c = findRow_('KHACH_HANG', 'ma_kh', header.ma_kh);
      if (c) {
        updateRow_('KHACH_HANG', c._row, {
          so_lan_mua: Math.max(0, toNumber_(c.so_lan_mua) - 1),
          tong_tien_mua: Math.max(0, toNumber_(c.tong_tien_mua) - (toNumber_(header.tong_tien) - toNumber_(header.giam_gia))),
          cong_no: Math.max(0, toNumber_(c.cong_no) - toNumber_(header.cong_no)),
          ngay_cap_nhat: nowStr_()
        });
      }
    }

    updateRow_('BAN_HANG', header._row, {
      trang_thai: 'HUY',
      ghi_chu: appendNote_(header.ghi_chu, 'Hủy: ' + reason),
      ngay_cap_nhat: nowStr_()
    });
    audit_('CANCEL_SALE', ma, { ly_do: reason });
    return getSale({ ma_hoa_don: ma });
  });
}

/** HTML hóa đơn in nhiệt 80mm. */
function getReceiptHtml(payload) {
  requireUser_();
  var data = getSale(payload);
  var sale = data.sale;
  var shopName = getSetting_('TEN_CUA_HANG', APP.STORE_NAME);
  var shopAddr = getSetting_('DIA_CHI_CUA_HANG', '');
  var shopPhone = getSetting_('DIEN_THOAI_CUA_HANG', '');
  var rows = data.items.map(function (it, idx) {
    return '<tr><td>' + (idx + 1) + '</td><td>' + escapeHtml_(it.ten_sp) +
      '<div class="muted">' + it.so_luong + ' x ' + moneyVn_(it.don_gia) + '</div></td>' +
      '<td class="right">' + moneyVn_(it.thanh_tien) + '</td></tr>';
  }).join('');
  var html = '' +
    '<!DOCTYPE html><html lang="vi"><head><meta charset="utf-8"><title>Hóa đơn ' + escapeHtml_(sale.ma_hoa_don) + '</title>' +
    '<style>body{font-family:Arial,Helvetica,sans-serif;font-size:12px;color:#333;width:300px;margin:0 auto;padding:8px}' +
    'h3{text-align:center;margin:4px 0;color:#E88EAD;font-size:16px}.center{text-align:center}.muted{color:#777;font-size:11px}' +
    'table{width:100%;border-collapse:collapse;margin-top:6px}td{padding:3px 0;vertical-align:top}' +
    '.right{text-align:right;white-space:nowrap}.line{border-top:1px dashed #bbb;margin:6px 0}' +
    '.total{font-weight:bold;font-size:13px}.thanks{text-align:center;margin-top:10px;color:#E88EAD}</style></head><body>' +
    '<h3>' + escapeHtml_(shopName) + '</h3>' +
    '<div class="center muted">' + escapeHtml_(shopAddr) + '<br>' + escapeHtml_(shopPhone) + '</div>' +
    '<div class="line"></div>' +
    '<div><b>Hóa đơn:</b> ' + escapeHtml_(sale.ma_hoa_don) + '</div>' +
    '<div><b>Ngày:</b> ' + formatDateVn_(sale.ngay_ban) + '</div>' +
    (sale.ten_kh ? '<div><b>Khách:</b> ' + escapeHtml_(sale.ten_kh) + '</div>' : '') +
    '<table>' + rows + '</table>' +
    '<div class="line"></div>' +
    '<table>' +
    '<tr><td>Tạm tính</td><td class="right">' + moneyVn_(sale.tong_tien) + '</td></tr>' +
    (sale.giam_gia ? '<tr><td>Giảm giá</td><td class="right">-' + moneyVn_(sale.giam_gia) + '</td></tr>' : '') +
    '<tr class="total"><td>Thanh toán</td><td class="right">' + moneyVn_(sale.thanh_toan) + '</td></tr>' +
    (sale.cong_no ? '<tr><td>Còn nợ</td><td class="right">' + moneyVn_(sale.cong_no) + '</td></tr>' : '') +
    '<tr><td>Khách đưa</td><td class="right">' + moneyVn_(sale.tien_khach_dua) + '</td></tr>' +
    '<tr><td>Tiền thừa</td><td class="right">' + moneyVn_(sale.tien_thua) + '</td></tr>' +
    '</table>' +
    '<div class="thanks">Cảm ơn quý khách – hẹn gặp lại!</div>' +
    '</body></html>';
  return { html: html, ma_hoa_don: sale.ma_hoa_don };
}

function moneyVn_(n) {
  var v = round0_(n);
  var s = String(Math.abs(v));
  var out = '';
  while (s.length > 3) {
    out = '.' + s.slice(-3) + out;
    s = s.slice(0, -3);
  }
  out = s + out;
  return (v < 0 ? '-' : '') + out + 'đ';
}
