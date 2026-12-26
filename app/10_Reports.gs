/**
 * Dashboard & báo cáo thống kê.
 *
 * Phân biệt rõ:
 *  - Doanh thu  = tổng tiền hàng sau giảm giá (ghi nhận bán hàng)
 *  - Tiền thu   = số tiền khách thực trả
 *  - Lợi nhuận  = doanh thu - giá vốn hàng bán - chi phí
 */

function salesInRange_(from, to) {
  return readRows_('BAN_HANG').filter(function (h) {
    return h.trang_thai !== 'HUY' && inRange_(h.ngay_ban, from, to);
  });
}

function purchasesInRange_(from, to) {
  return readRows_('NHAP_HANG').filter(function (p) {
    return p.trang_thai !== 'HUY' && inRange_(p.ngay_nhap, from, to);
  });
}

function revenueOf_(sale) {
  return toNumber_(sale.tong_tien) - toNumber_(sale.giam_gia);
}

function getDashboard(params) {
  requireUser_();
  params = params || {};
  var user = getUser_();
  var range = resolveRange_(params.mode || params.from || params.to ? params : { mode: 'thang_nay' });
  var today = todayStr_();
  var monthStart = currentMonth_() + '-01';

  var salesAll = readRows_('BAN_HANG').filter(function (h) { return h.trang_thai !== 'HUY'; });
  var salesRange = salesAll.filter(function (h) { return inRange_(h.ngay_ban, range.from, range.to); });
  var salesToday = salesAll.filter(function (h) { return h.ngay_ban === today; });
  var salesMonth = salesAll.filter(function (h) { return inRange_(h.ngay_ban, monthStart, today); });

  var products = readRows_('SAN_PHAM');
  var activeProducts = products.filter(function (p) { return p.trang_thai === 'DANG_BAN'; });
  var lowStock = activeProducts.filter(function (p) { return stockStatus_(p.ton_kho, p.ton_toi_thieu) !== 'CON_HANG'; });
  var inventoryValue = activeProducts.reduce(function (s, p) {
    return s + toNumber_(p.ton_kho) * toNumber_(p.gia_nhap);
  }, 0);

  var purchasesMonth = purchasesInRange_(monthStart, today);
  var purchasesRange = purchasesInRange_(range.from, range.to);

  var customerDebt = readRows_('KHACH_HANG').reduce(function (s, c) { return s + Math.max(0, toNumber_(c.cong_no)); }, 0);
  var supplierDebt = readRows_('NHA_CUNG_CAP').reduce(function (s, c) { return s + Math.max(0, toNumber_(c.cong_no)); }, 0);

  var kpis = {
    doanh_thu_hom_nay: salesToday.reduce(function (s, h) { return s + revenueOf_(h); }, 0),
    so_hoa_don_hom_nay: salesToday.length,
    doanh_thu_thang: salesMonth.reduce(function (s, h) { return s + revenueOf_(h); }, 0),
    doanh_thu_ky: salesRange.reduce(function (s, h) { return s + revenueOf_(h); }, 0),
    tien_thu_ky: salesRange.reduce(function (s, h) { return s + toNumber_(h.thanh_toan); }, 0),
    so_hoa_don: salesRange.length,
    san_pham_dang_ban: activeProducts.length,
    san_pham_sap_het: lowStock.length,
    gia_tri_ton_kho: round0_(inventoryValue),
    tien_nhap_thang: purchasesMonth.reduce(function (s, p) { return s + toNumber_(p.tong_tien); }, 0),
    tien_nhap_ky: purchasesRange.reduce(function (s, p) { return s + toNumber_(p.tong_tien); }, 0),
    cong_no_khach: round0_(customerDebt),
    cong_no_ncc: round0_(supplierDebt),
    so_phieu_nhap_ky: purchasesRange.length
  };

  // Biểu đồ doanh thu
  var revenueSeries = buildRevenueSeries_(range);
  // Doanh thu theo nhóm sản phẩm
  var categorySeries = buildCategoryRevenue_(range.from, range.to);
  // Nhập hàng và bán hàng 6 tháng gần nhất
  var compareSeries = buildPurchaseSalesSeries_(6);

  var recentSales = salesAll.slice().sort(compareDateDesc_).slice(0, 6).map(function (h) {
    var o = stripInternal_(h);
    o.doanh_thu = revenueOf_(h);
    o.thanh_toan = toNumber_(o.thanh_toan);
    return o;
  });

  var lowStockItems = lowStock.map(function (p) {
    return {
      ma_sp: p.ma_sp, ten_sp: p.ten_sp, don_vi_tinh: p.don_vi_tinh,
      ton_kho: toNumber_(p.ton_kho), ton_toi_thieu: toNumber_(p.ton_toi_thieu),
      trang_thai: stockStatus_(p.ton_kho, p.ton_toi_thieu)
    };
  }).sort(function (a, b) { return a.ton_kho - b.ton_kho; }).slice(0, 8);

  var result = {
    range: range,
    kpis: kpis,
    charts: {
      revenue: revenueSeries,
      category: categorySeries,
      compare: compareSeries
    },
    lowStock: lowStockItems,
    recentSales: recentSales,
    topProducts: buildTopProducts_(range.from, range.to, 5),
    user: { role: user.role, isAdmin: user.isAdmin }
  };
  if (user.isAdmin) {
    result.profit = calculateProfit_(range.from, range.to);
  }
  return result;
}

function buildRevenueSeries_(range) {
  var days = daysBetween_(range.from, range.to) + 1;
  var sales = readRows_('BAN_HANG').filter(function (h) { return h.trang_thai !== 'HUY'; });
  var labels = [], values = [], collected = [];

  if (days <= 45) {
    for (var i = 0; i < days; i++) {
      var d = addDaysIso_(range.from, i);
      var daySales = sales.filter(function (h) { return h.ngay_ban === d; });
      labels.push(d.slice(8, 10) + '/' + d.slice(5, 7));
      values.push(round0_(daySales.reduce(function (s, h) { return s + revenueOf_(h); }, 0)));
      collected.push(round0_(daySales.reduce(function (s, h) { return s + toNumber_(h.thanh_toan); }, 0)));
    }
  } else {
    var startMonth = range.from.slice(0, 7);
    var endMonth = range.to.slice(0, 7);
    var cur = startMonth;
    var guard = 0;
    while (cur <= endMonth && guard < 60) {
      var monthSales = sales.filter(function (h) { return String(h.ngay_ban).slice(0, 7) === cur; });
      labels.push(cur.slice(5, 7) + '/' + cur.slice(0, 4));
      values.push(round0_(monthSales.reduce(function (s, h) { return s + revenueOf_(h); }, 0)));
      collected.push(round0_(monthSales.reduce(function (s, h) { return s + toNumber_(h.thanh_toan); }, 0)));
      cur = nextMonth_(cur);
      guard++;
    }
  }
  return {
    labels: labels,
    datasets: [
      { label: 'Doanh thu', data: values, color: '#D97A9A' },
      { label: 'Tiền thu', data: collected, color: '#F0B7CC' }
    ]
  };
}

function nextMonth_(ym) {
  var y = Number(ym.slice(0, 4));
  var m = Number(ym.slice(5, 7)) + 1;
  if (m > 12) { m = 1; y++; }
  return y + '-' + pad2_(m);
}

function buildCategoryRevenue_(from, to) {
  var sales = salesInRange_(from, to);
  var saleIds = setOf_(sales, 'ma_hoa_don');
  var products = {};
  readRows_('SAN_PHAM').forEach(function (p) { products[p.ma_sp] = p; });
  var totals = {};
  readRows_('CHI_TIET_BAN').forEach(function (d) {
    if (!saleIds[d.ma_hoa_don]) return;
    var p = products[d.ma_sp];
    var cat = p ? (p.ten_danh_muc || 'Khác') : 'Khác';
    totals[cat] = (totals[cat] || 0) + toNumber_(d.thanh_tien);
  });
  var labels = Object.keys(totals).sort(function (a, b) { return totals[b] - totals[a]; });
  return {
    labels: labels,
    datasets: [{ label: 'Doanh thu', data: labels.map(function (l) { return round0_(totals[l]); }), color: '#D97A9A' }]
  };
}

function buildPurchaseSalesSeries_(months) {
  var labels = [], salesData = [], purchaseData = [];
  var ym = currentMonth_();
  var list = [];
  for (var i = 0; i < months; i++) { list.unshift(ym); ym = prevMonth_(ym); }
  var sales = readRows_('BAN_HANG').filter(function (h) { return h.trang_thai !== 'HUY'; });
  var purchases = readRows_('NHAP_HANG').filter(function (p) { return p.trang_thai !== 'HUY'; });
  list.forEach(function (m) {
    labels.push(m.slice(5, 7) + '/' + m.slice(0, 4));
    salesData.push(round0_(sales.filter(function (h) { return String(h.ngay_ban).slice(0, 7) === m; })
      .reduce(function (s, h) { return s + revenueOf_(h); }, 0)));
    purchaseData.push(round0_(purchases.filter(function (p) { return String(p.ngay_nhap).slice(0, 7) === m; })
      .reduce(function (s, p) { return s + toNumber_(p.tong_tien); }, 0)));
  });
  return {
    labels: labels,
    datasets: [
      { label: 'Bán hàng', data: salesData, color: '#D97A9A' },
      { label: 'Nhập hàng', data: purchaseData, color: '#7FAED6' }
    ]
  };
}

function prevMonth_(ym) {
  var y = Number(ym.slice(0, 4));
  var m = Number(ym.slice(5, 7)) - 1;
  if (m < 1) { m = 12; y--; }
  return y + '-' + pad2_(m);
}

function buildTopProducts_(from, to, limit) {
  var sales = salesInRange_(from, to);
  var saleIds = setOf_(sales, 'ma_hoa_don');
  var map = {};
  readRows_('CHI_TIET_BAN').forEach(function (d) {
    if (!saleIds[d.ma_hoa_don]) return;
    var item = map[d.ma_sp] || (map[d.ma_sp] = {
      ma_sp: d.ma_sp, ten_sp: d.ten_sp, so_luong: 0, doanh_thu: 0, loi_nhuan: 0
    });
    item.so_luong += toNumber_(d.so_luong);
    item.doanh_thu += toNumber_(d.thanh_tien);
    item.loi_nhuan += (toNumber_(d.don_gia) - toNumber_(d.gia_von)) * toNumber_(d.so_luong);
  });
  var list = Object.keys(map).map(function (k) { return map[k]; });
  list.sort(function (a, b) { return b.so_luong - a.so_luong; });
  return list.slice(0, limit || 5);
}

function calculateProfit_(from, to) {
  var sales = salesInRange_(from, to);
  var saleIds = setOf_(sales, 'ma_hoa_don');
  var revenue = sales.reduce(function (s, h) { return s + revenueOf_(h); }, 0);
  var cogs = 0;
  readRows_('CHI_TIET_BAN').forEach(function (d) {
    if (!saleIds[d.ma_hoa_don]) return;
    cogs += toNumber_(d.gia_von) * toNumber_(d.so_luong);
  });
  var expenses = readRows_('CHI_PHI').filter(function (c) { return inRange_(c.ngay, from, to); })
    .reduce(function (s, c) { return s + toNumber_(c.so_tien); }, 0);
  var gross = revenue - cogs;
  return {
    revenue: round0_(revenue),
    cogs: round0_(cogs),
    gross: round0_(gross),
    expenses: round0_(expenses),
    profit: round0_(gross - expenses),
    margin: revenue > 0 ? round2_((gross - expenses) / revenue * 100) : 0
  };
}

/* ------------------------------------------------------------------ */
/* Báo cáo                                                             */
/* ------------------------------------------------------------------ */

var REPORT_TYPES = {
  revenue: 'Báo cáo doanh thu',
  profit: 'Báo cáo lợi nhuận ước tính',
  purchases: 'Báo cáo nhập hàng',
  sales: 'Báo cáo bán hàng',
  inventory: 'Báo cáo tồn kho',
  top_products: 'Sản phẩm bán chạy',
  debt: 'Báo cáo công nợ',
  input_invoices: 'Báo cáo hóa đơn đầu vào'
};

function runReport(payload) {
  var user = requireUser_();
  payload = payload || {};
  var type = String(payload.type || 'revenue');
  if (!REPORT_TYPES[type]) throw appError_('VALIDATION', 'Loại báo cáo không hợp lệ.');
  if (type === 'profit' && !user.isAdmin) {
    throw appError_('FORBIDDEN_ADMIN', 'Báo cáo lợi nhuận chỉ dành cho quản trị viên.');
  }
  var range = resolveRange_(payload);
  var report;
  switch (type) {
    case 'revenue': report = reportRevenue_(range, payload.groupBy || 'auto'); break;
    case 'profit': report = reportProfit_(range); break;
    case 'purchases': report = reportPurchases_(range); break;
    case 'sales': report = reportSales_(range); break;
    case 'inventory': report = reportInventory_(); break;
    case 'top_products': report = reportTopProducts_(range); break;
    case 'debt': report = reportDebt_(); break;
    case 'input_invoices': report = reportInputInvoices_(range); break;
    default: throw appError_('VALIDATION', 'Loại báo cáo không hợp lệ.');
  }
  report.type = type;
  report.range = range;
  report.generatedAt = nowStr_();
  report.generatedBy = user.email;
  return report;
}

function reportRevenue_(range, groupBy) {
  var days = daysBetween_(range.from, range.to) + 1;
  var byMonth = groupBy === 'month' || (groupBy === 'auto' && days > 62);
  var sales = salesInRange_(range.from, range.to);
  var groups = {};
  sales.forEach(function (h) {
    var key = byMonth ? String(h.ngay_ban).slice(0, 7) : h.ngay_ban;
    var g = groups[key] || (groups[key] = { key: key, count: 0, revenue: 0, collected: 0, debt: 0 });
    g.count++;
    g.revenue += revenueOf_(h);
    g.collected += toNumber_(h.thanh_toan);
    g.debt += toNumber_(h.cong_no);
  });
  var rows = Object.keys(groups).sort().map(function (k) {
    var g = groups[k];
    return {
      ky: byMonth ? (k.slice(5, 7) + '/' + k.slice(0, 4)) : formatDateVn_(k),
      so_hoa_don: g.count,
      doanh_thu: round0_(g.revenue),
      tien_thu: round0_(g.collected),
      cong_no: round0_(g.debt)
    };
  });
  var totalRevenue = sumBy_(rows, 'doanh_thu');
  return {
    title: REPORT_TYPES.revenue,
    subtitle: range.label + (byMonth ? ' (theo tháng)' : ' (theo ngày)'),
    columns: [
      { key: 'ky', label: byMonth ? 'Tháng' : 'Ngày', type: 'text' },
      { key: 'so_hoa_don', label: 'Số hóa đơn', type: 'number' },
      { key: 'doanh_thu', label: 'Doanh thu', type: 'money' },
      { key: 'tien_thu', label: 'Tiền thu', type: 'money' },
      { key: 'cong_no', label: 'Công nợ', type: 'money' }
    ],
    rows: rows,
    summary: [
      { label: 'Tổng doanh thu', value: totalRevenue, type: 'money' },
      { label: 'Tổng tiền thu', value: sumBy_(rows, 'tien_thu'), type: 'money' },
      { label: 'Công nợ phát sinh', value: sumBy_(rows, 'cong_no'), type: 'money' },
      { label: 'Số hóa đơn', value: sumBy_(rows, 'so_hoa_don'), type: 'number' }
    ],
    chart: {
      labels: rows.map(function (r) { return r.ky; }),
      datasets: [{ label: 'Doanh thu', data: rows.map(function (r) { return r.doanh_thu; }), color: '#D97A9A' }]
    }
  };
}

function reportProfit_(range) {
  var p = calculateProfit_(range.from, range.to);
  var rows = [
    { khoan_muc: 'Doanh thu bán hàng', so_tien: p.revenue, ghi_chu: 'Sau giảm giá, không gồm hóa đơn đã hủy' },
    { khoan_muc: 'Giá vốn hàng bán', so_tien: -p.cogs, ghi_chu: 'Theo giá nhập tại thời điểm bán' },
    { khoan_muc: 'Lợi nhuận gộp', so_tien: p.gross, ghi_chu: 'Doanh thu - giá vốn' },
    { khoan_muc: 'Chi phí hoạt động', so_tien: -p.expenses, ghi_chu: 'Điện, nước, mặt bằng, lương...' },
    { khoan_muc: 'Lợi nhuận ước tính', so_tien: p.profit, ghi_chu: 'Lợi nhuận gộp - chi phí' }
  ];
  return {
    title: REPORT_TYPES.profit,
    subtitle: range.label,
    columns: [
      { key: 'khoan_muc', label: 'Khoản mục', type: 'text' },
      { key: 'so_tien', label: 'Số tiền', type: 'money' },
      { key: 'ghi_chu', label: 'Ghi chú', type: 'text' }
    ],
    rows: rows,
    summary: [
      { label: 'Doanh thu', value: p.revenue, type: 'money' },
      { label: 'Lợi nhuận gộp', value: p.gross, type: 'money' },
      { label: 'Chi phí', value: p.expenses, type: 'money' },
      { label: 'Lợi nhuận ước tính', value: p.profit, type: 'money' },
      { label: 'Tỷ suất lợi nhuận', value: p.margin, type: 'percent' }
    ],
    chart: {
      labels: ['Doanh thu', 'Giá vốn', 'Chi phí', 'Lợi nhuận'],
      datasets: [{ label: 'Giá trị', data: [p.revenue, p.cogs, p.expenses, p.profit], color: '#D97A9A' }]
    }
  };
}

function reportPurchases_(range) {
  var rows = purchasesInRange_(range.from, range.to).map(function (p) {
    return {
      ngay_nhap: formatDateVn_(p.ngay_nhap),
      ma_phieu: p.ma_phieu,
      ten_ncc: p.ten_ncc || '—',
      tong_tien: toNumber_(p.tong_tien),
      da_thanh_toan: toNumber_(p.da_thanh_toan),
      cong_no: toNumber_(p.cong_no),
      ghi_chu: p.ghi_chu || ''
    };
  }).sort(function (a, b) { return b.ma_phieu.localeCompare(a.ma_phieu); });
  return {
    title: REPORT_TYPES.purchases,
    subtitle: range.label,
    columns: [
      { key: 'ngay_nhap', label: 'Ngày nhập', type: 'text' },
      { key: 'ma_phieu', label: 'Mã phiếu', type: 'text' },
      { key: 'ten_ncc', label: 'Nhà cung cấp', type: 'text' },
      { key: 'tong_tien', label: 'Tổng tiền', type: 'money' },
      { key: 'da_thanh_toan', label: 'Đã trả', type: 'money' },
      { key: 'cong_no', label: 'Còn nợ', type: 'money' },
      { key: 'ghi_chu', label: 'Ghi chú', type: 'text' }
    ],
    rows: rows,
    summary: [
      { label: 'Tổng tiền nhập', value: sumBy_(rows, 'tong_tien'), type: 'money' },
      { label: 'Đã thanh toán', value: sumBy_(rows, 'da_thanh_toan'), type: 'money' },
      { label: 'Còn nợ', value: sumBy_(rows, 'cong_no'), type: 'money' },
      { label: 'Số phiếu', value: rows.length, type: 'number' }
    ]
  };
}

function reportSales_(range) {
  var rows = salesInRange_(range.from, range.to).map(function (h) {
    return {
      ngay_ban: formatDateVn_(h.ngay_ban),
      ma_hoa_don: h.ma_hoa_don,
      ten_kh: h.ten_kh || 'Khách lẻ',
      doanh_thu: revenueOf_(h),
      tien_thu: toNumber_(h.thanh_toan),
      cong_no: toNumber_(h.cong_no),
      phuong_thuc: paymentLabel_(h.phuong_thuc)
    };
  }).sort(function (a, b) { return b.ma_hoa_don.localeCompare(a.ma_hoa_don); });
  return {
    title: REPORT_TYPES.sales,
    subtitle: range.label,
    columns: [
      { key: 'ngay_ban', label: 'Ngày bán', type: 'text' },
      { key: 'ma_hoa_don', label: 'Mã hóa đơn', type: 'text' },
      { key: 'ten_kh', label: 'Khách hàng', type: 'text' },
      { key: 'doanh_thu', label: 'Doanh thu', type: 'money' },
      { key: 'tien_thu', label: 'Tiền thu', type: 'money' },
      { key: 'cong_no', label: 'Công nợ', type: 'money' },
      { key: 'phuong_thuc', label: 'Phương thức', type: 'text' }
    ],
    rows: rows,
    summary: [
      { label: 'Doanh thu', value: sumBy_(rows, 'doanh_thu'), type: 'money' },
      { label: 'Tiền thu', value: sumBy_(rows, 'tien_thu'), type: 'money' },
      { label: 'Công nợ', value: sumBy_(rows, 'cong_no'), type: 'money' },
      { label: 'Số hóa đơn', value: rows.length, type: 'number' }
    ]
  };
}

function reportInventory_() {
  var rows = readRows_('SAN_PHAM').filter(function (p) { return p.trang_thai === 'DANG_BAN'; }).map(function (p) {
    var ton = toNumber_(p.ton_kho);
    var giaNhap = toNumber_(p.gia_nhap);
    return {
      ma_sp: p.ma_sp,
      ten_sp: p.ten_sp,
      ten_danh_muc: p.ten_danh_muc || '—',
      don_vi_tinh: p.don_vi_tinh,
      ton_kho: ton,
      ton_toi_thieu: toNumber_(p.ton_toi_thieu),
      gia_nhap: giaNhap,
      gia_tri_ton: round0_(ton * giaNhap),
      trang_thai: stockStatusLabel_(stockStatus_(ton, p.ton_toi_thieu))
    };
  }).sort(function (a, b) { return b.gia_tri_ton - a.gia_tri_ton; });
  return {
    title: REPORT_TYPES.inventory,
    subtitle: 'Tồn kho hiện tại',
    columns: [
      { key: 'ma_sp', label: 'Mã SP', type: 'text' },
      { key: 'ten_sp', label: 'Tên sản phẩm', type: 'text' },
      { key: 'ten_danh_muc', label: 'Danh mục', type: 'text' },
      { key: 'don_vi_tinh', label: 'ĐVT', type: 'text' },
      { key: 'ton_kho', label: 'Tồn kho', type: 'number' },
      { key: 'ton_toi_thieu', label: 'Tồn tối thiểu', type: 'number' },
      { key: 'gia_nhap', label: 'Giá nhập', type: 'money' },
      { key: 'gia_tri_ton', label: 'Giá trị tồn', type: 'money' },
      { key: 'trang_thai', label: 'Trạng thái', type: 'text' }
    ],
    rows: rows,
    summary: [
      { label: 'Tổng giá trị tồn', value: sumBy_(rows, 'gia_tri_ton'), type: 'money' },
      { label: 'Tổng số lượng', value: sumBy_(rows, 'ton_kho'), type: 'number' },
      { label: 'Sản phẩm sắp hết', value: rows.filter(function (r) { return r.trang_thai !== 'Còn hàng'; }).length, type: 'number' }
    ]
  };
}

function reportTopProducts_(range) {
  var rows = buildTopProducts_(range.from, range.to, 100).map(function (p) {
    return {
      ma_sp: p.ma_sp,
      ten_sp: p.ten_sp,
      so_luong: p.so_luong,
      doanh_thu: round0_(p.doanh_thu),
      loi_nhuan: round0_(p.loi_nhuan)
    };
  });
  var user = getUser_();
  if (!user.isAdmin) rows.forEach(function (r) { delete r.loi_nhuan; });
  var columns = [
    { key: 'ma_sp', label: 'Mã SP', type: 'text' },
    { key: 'ten_sp', label: 'Tên sản phẩm', type: 'text' },
    { key: 'so_luong', label: 'Số lượng bán', type: 'number' },
    { key: 'doanh_thu', label: 'Doanh thu', type: 'money' }
  ];
  if (user.isAdmin) columns.push({ key: 'loi_nhuan', label: 'Lợi nhuận', type: 'money' });
  var top = rows.slice(0, 10);
  return {
    title: REPORT_TYPES.top_products,
    subtitle: range.label,
    columns: columns,
    rows: rows,
    summary: [
      { label: 'Tổng số lượng bán', value: sumBy_(rows, 'so_luong'), type: 'number' },
      { label: 'Doanh thu', value: sumBy_(rows, 'doanh_thu'), type: 'money' }
    ],
    chart: {
      labels: top.map(function(r){ return r.ten_sp; }),
      datasets: [
        { label: 'Doanh thu', data: top.map(function(r){ return r.doanh_thu; }), color: '#D97A9A' }
      ]
    }
  };
}

function reportDebt_() {
  var customers = readRows_('KHACH_HANG').filter(function (c) { return toNumber_(c.cong_no) > 0; })
    .map(function (c) {
      return {
        loai: 'Khách hàng',
        ma: c.ma_kh,
        ten: c.ten_kh,
        dien_thoai: c.dien_thoai || '',
        cong_no: toNumber_(c.cong_no),
        ghi_chu: c.ghi_chu || ''
      };
    });
  var suppliers = readRows_('NHA_CUNG_CAP').filter(function (s) { return toNumber_(s.cong_no) > 0; })
    .map(function (s) {
      return {
        loai: 'Nhà cung cấp',
        ma: s.ma_ncc,
        ten: s.ten_ncc,
        dien_thoai: s.dien_thoai || '',
        cong_no: toNumber_(s.cong_no),
        ghi_chu: s.ghi_chu || ''
      };
    });
  var rows = customers.concat(suppliers).sort(function (a, b) { return b.cong_no - a.cong_no; });
  var topDebt = rows.slice(0, 8);
  return {
    title: REPORT_TYPES.debt,
    subtitle: 'Công nợ hiện tại',
    columns: [
      { key: 'loai', label: 'Loại', type: 'text' },
      { key: 'ma', label: 'Mã', type: 'text' },
      { key: 'ten', label: 'Tên', type: 'text' },
      { key: 'dien_thoai', label: 'Điện thoại', type: 'text' },
      { key: 'cong_no', label: 'Công nợ', type: 'money' },
      { key: 'ghi_chu', label: 'Ghi chú', type: 'text' }
    ],
    rows: rows,
    summary: [
      { label: 'Khách hàng còn nợ', value: sumBy_(customers, 'cong_no'), type: 'money' },
      { label: 'Nợ nhà cung cấp', value: sumBy_(suppliers, 'cong_no'), type: 'money' }
    ],
    chart: {
      labels: ['Khách hàng còn nợ', 'Nợ nhà cung cấp'],
      datasets: [{ label: 'Công nợ', data: [sumBy_(customers, 'cong_no'), sumBy_(suppliers, 'cong_no')], color: '#E7B36A' }],
      type: 'doughnut'
    }
  };
}

function reportInputInvoices_(range) {
  var rows = readRows_('HOA_DON_PDF').filter(function (i) {
    return i.loai === 'DAU_VAO' && i.trang_thai !== 'NGUNG' && inRange_(i.ngay_lap, range.from, range.to);
  }).map(function (i) {
    return {
      ngay_lap: formatDateVn_(i.ngay_lap),
      so_hoa_don: i.so_hoa_don,
      ky_hieu: i.ky_hieu || '',
      ten_nha_cung_cap: i.ten_nha_cung_cap || '—',
      ma_so_thue_nban: i.ma_so_thue_nban || '',
      truoc_thue: toNumber_(i.tong_tien_truoc_thue),
      tien_thue: toNumber_(i.tien_thue),
      tong_tien: toNumber_(i.tong_tien_thanh_toan),
      co_file: i.file_id ? 'Có' : 'Thiếu'
    };
  }).sort(function (a, b) { return String(b.ngay_lap).localeCompare(String(a.ngay_lap)); });
  return {
    title: REPORT_TYPES.input_invoices,
    subtitle: range.label,
    columns: [
      { key: 'ngay_lap', label: 'Ngày lập', type: 'text' },
      { key: 'so_hoa_don', label: 'Số hóa đơn', type: 'text' },
      { key: 'ky_hieu', label: 'Ký hiệu', type: 'text' },
      { key: 'ten_nha_cung_cap', label: 'Nhà cung cấp', type: 'text' },
      { key: 'ma_so_thue_nban', label: 'MST', type: 'text' },
      { key: 'truoc_thue', label: 'Trước thuế', type: 'money' },
      { key: 'tien_thue', label: 'Thuế GTGT', type: 'money' },
      { key: 'tong_tien', label: 'Tổng thanh toán', type: 'money' },
      { key: 'co_file', label: 'File PDF', type: 'text' }
    ],
    rows: rows,
    summary: [
      { label: 'Tổng trước thuế', value: sumBy_(rows, 'truoc_thue'), type: 'money' },
      { label: 'Tổng thuế GTGT', value: sumBy_(rows, 'tien_thue'), type: 'money' },
      { label: 'Tổng thanh toán', value: sumBy_(rows, 'tong_tien'), type: 'money' },
      { label: 'Số hóa đơn', value: rows.length, type: 'number' }
    ]
  };
}

function paymentLabel_(code) {
  var map = { TIEN_MAT: 'Tiền mặt', CHUYEN_KHOAN: 'Chuyển khoản', KHAC: 'Khác' };
  return map[code] || code || '';
}

function stockStatusLabel_(code) {
  var map = { CON_HANG: 'Còn hàng', SAP_HET: 'Sắp hết', HET_HANG: 'Hết hàng' };
  return map[code] || code;
}
