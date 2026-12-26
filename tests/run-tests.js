#!/usr/bin/env node
/**
 * PINK MART (bản Firebase) – Bộ kiểm thử nghiệp vụ đầy đủ 100 bài trên cùng mã nguồn app/*.gs
 *
 *   npm test
 *
 * Kiểm thử toàn bộ nghiệp vụ backend thật trong src/*.gs:
 * khởi tạo, sản phẩm, bán hàng (trừ kho, chặn vượt tồn, công nợ, hủy),
 * nhập hàng (cộng kho, giá nhập, công nợ NCC, sửa, hủy), kho (điều chỉnh, lịch sử),
 * hóa đơn PDF (đọc XML/PDF, tải lên Drive, chống trùng, sửa, lưu trữ, xóa liên kết),
 * báo cáo, chi phí, cài đặt, phân quyền, sao lưu.
 */

'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { PinkMartRuntime, makeSimplePdf } = require('../runtime/gas-mock');

const ADMIN = 'owner@pinkmart.vn';
const STAFF = 'staff@pinkmart.vn';
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pinkmart-test-'));
const rt = new PinkMartRuntime({ dataDir, email: ADMIN });

let passed = 0;
const failures = [];
let currentGroup = '';

function group(name) {
  currentGroup = name;
  console.log('\n\x1b[35m▸ ' + name + '\x1b[0m');
}

function ok(action, payload) {
  const res = rt.call(action, payload || {});
  if (!res || !res.ok) {
    const err = res && res.error ? res.error : { code: 'NO_RESPONSE', message: 'Không có phản hồi' };
    throw new Error('API ' + action + ' thất bại: [' + err.code + '] ' + err.message);
  }
  return res.data;
}

function expectError(action, payload, expectedCode) {
  const res = rt.call(action, payload || {});
  if (res && res.ok) {
    throw new Error('API ' + action + ' lẽ ra phải lỗi ' + expectedCode + ' nhưng lại thành công');
  }
  const err = (res && res.error) || {};
  if (expectedCode && err.code !== expectedCode) {
    throw new Error('API ' + action + ' trả mã lỗi ' + err.code + ' ("' + err.message + '"), mong đợi ' + expectedCode);
  }
  return err;
}

function test(name, fn) {
  const label = currentGroup + ' › ' + name;
  try {
    fn();
    passed++;
    console.log('  \x1b[32m✓\x1b[0m ' + name);
  } catch (e) {
    failures.push({ label, error: e });
    console.log('  \x1b[31m✗ ' + name + '\x1b[0m\n      ' + String(e.message || e).split('\n').join('\n      '));
  }
}

function asAdmin() { rt.email = ADMIN; }
function asStaff() { rt.email = STAFF; }
function normText(s) {
  return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd').replace(/\s+/g, ' ').trim();
}

function productRow(maSp) {
  return ok('products.get', { ma_sp: maSp });
}
function supplierRow(maNcc) {
  const list = ok('suppliers.list', { includeHidden: 1, pageSize: 200 }).items;
  return list.filter(s => s.ma_ncc === maNcc)[0];
}
function customerRow(maKh) {
  const list = ok('customers.list', { includeHidden: 1, pageSize: 200 }).items;
  return list.filter(c => c.ma_kh === maKh)[0];
}
function ledgerOf(maSp) {
  return ok('inventory.ledger', { ma_sp: maSp, pageSize: 200 }).items;
}
function filesInFolder(folderName) {
  const folders = Object.values(rt.store.data.folders).filter(f => f.name === folderName);
  const ids = folders.map(f => f.id);
  return Object.values(rt.store.data.files).filter(f => ids.indexOf(f.folderId) >= 0);
}

/* ================================================================== */
group('1. Khởi tạo hệ thống & dữ liệu mẫu');
/* ================================================================== */

let initInfo = null;
let sheetId = null;

test('reset + initialize(withDemo) thành công', () => {
  rt.reset();
  const res = rt.initialize({ withDemo: true });
  assert.strictEqual(res.ok, true, JSON.stringify(res.error));
  initInfo = res.data;
  sheetId = initInfo.sheetId;
  assert.ok(sheetId);
  assert.strictEqual(initInfo.configured, true);
  assert.strictEqual(initInfo.sheetName, 'Thanh Tâm – CƠ SỞ DỮ LIỆU');
  assert.strictEqual(ok('bootstrap').shop.ten_cua_hang, 'Thanh Tâm');
});

test('tạo đủ 13 sheet bắt buộc + LICH_SU_HOAT_DONG', () => {
  const required = ['SAN_PHAM', 'DANH_MUC', 'NHAP_HANG', 'CHI_TIET_NHAP', 'BAN_HANG', 'CHI_TIET_BAN', 'KHO',
    'LICH_SU_KHO', 'NHA_CUNG_CAP', 'KHACH_HANG', 'HOA_DON_PDF', 'CHI_PHI', 'CAI_DAT'];
  const stats = rt.getStats();
  required.forEach(name => assert.ok(Object.prototype.hasOwnProperty.call(stats.rows, name), 'Thiếu sheet ' + name));
  assert.ok(Object.prototype.hasOwnProperty.call(stats.rows, 'LICH_SU_HOAT_DONG'));
});

test('tạo thư mục Drive Thanh Tâm và 4 thư mục con', () => {
  const folderNames = Object.values(rt.store.data.folders).map(f => f.name);
  ['Thanh Tâm', 'HOA_DON_DAU_VAO', 'HOA_DON_DAU_RA', 'BAO_CAO', 'BACKUP'].forEach(n => {
    assert.ok(folderNames.indexOf(n) >= 0, 'Thiếu thư mục ' + n);
  });
});

test('dữ liệu mẫu được nạp (24 SP, 8 DM, 4 NCC, 5 KH)', () => {
  const rows = rt.getStats().rows;
  assert.strictEqual(rows.SAN_PHAM, 24);
  assert.strictEqual(rows.DANH_MUC, 8);
  assert.strictEqual(rows.NHA_CUNG_CAP, 4);
  assert.strictEqual(rows.KHACH_HANG, 5);
  assert.ok(rows.NHAP_HANG >= 1);
  assert.ok(rows.BAN_HANG >= 1);
  assert.strictEqual(rows.HOA_DON_PDF, 3);
  assert.ok(Object.values(rt.store.data.files).filter(f => f.name.indexOf('HD_') === 0).length >= 3, 'Thiếu 3 file PDF mẫu');
});

test('bootstrap trả về user ADMIN, danh mục, cấu hình', () => {
  const b = ok('bootstrap');
  assert.strictEqual(b.user.isAdmin, true);
  assert.strictEqual(b.user.role, 'ADMIN');
  assert.ok(b.categories.length >= 8);
  assert.strictEqual(b.settings.maxPdfMb, 10);
  assert.strictEqual(b.counts.products, 24);
  assert.ok(b.shop.ten_cua_hang);
});

test('initialize lần 2 không ghi đè dữ liệu cũ', () => {
  const res = rt.initialize({ withDemo: true });
  assert.strictEqual(res.ok, true);
  assert.strictEqual(rt.getStats().rows.SAN_PHAM, 24);
});

test('chế độ khởi tạo: người chưa đăng nhập (email trống) không được cấp quyền admin', () => {
  rt.email = '';
  expectError('bootstrap', {}, 'FORBIDDEN');
  asAdmin();
  assert.strictEqual(ok('bootstrap').user.isAdmin, true);
});

/* Cấu hình email phân quyền để test ADMIN/STAFF */
ok('settings.save', { settings: { EMAIL_QUAN_TRI: ADMIN, EMAIL_NHAN_VIEN: STAFF } });

/* ================================================================== */
group('2. Sản phẩm & danh mục');
/* ================================================================== */

let spA = null;
let spDel = null;
let baseStockA = 0;
let baseDebtKH1 = 0;

test('tạo sản phẩm mới (tồn ban đầu 10) — ghi lịch sử kho NHAP_BAN_DAU', () => {
  spA = ok('products.save', {
    ten_sp: 'Sản phẩm kiểm thử A', ma_danh_muc: 'DM01', don_vi_tinh: 'Chai',
    gia_nhap: 5000, gia_ban: 9000, ton_kho: 10, ton_toi_thieu: 3, ma_ncc: 'NCC001'
  });
  assert.ok(/^SP\d+/.test(spA.ma_sp), 'Mã SP không hợp lệ: ' + spA.ma_sp);
  assert.strictEqual(spA.ton_kho, 10);
  assert.strictEqual(spA.ten_danh_muc, 'Đồ uống');
  baseStockA = 10;
  const hist = ledgerOf(spA.ma_sp);
  assert.strictEqual(hist.length, 1);
  assert.strictEqual(hist[0].loai, 'NHAP_BAN_DAU');
  assert.strictEqual(hist[0].so_luong_thay_doi, 10);
  assert.strictEqual(hist[0].ton_sau, 10);
});

test('tạo sản phẩm không tồn ban đầu — không tạo dòng lịch sử kho', () => {
  spDel = ok('products.save', { ten_sp: 'Sản phẩm để xóa', ma_danh_muc: 'DM02', don_vi_tinh: 'Gói', gia_nhap: 1000, gia_ban: 2000, ton_kho: 0 });
  assert.strictEqual(spDel.ton_kho, 0);
  assert.strictEqual(ledgerOf(spDel.ma_sp).length, 0);
});

test('validate: tên trống / giá bán <= 0 / danh mục sai đều bị chặn', () => {
  expectError('products.save', { ten_sp: '', gia_ban: 1000 }, 'VALIDATION');
  expectError('products.save', { ten_sp: 'X', gia_ban: 0 }, 'VALIDATION');
  expectError('products.save', { ten_sp: 'X', gia_ban: 1000, ma_danh_muc: 'DM_KHONG_TON_TAI' }, 'VALIDATION');
});

test('sửa sản phẩm chỉ cập nhật đúng thông tin, giữ nguyên tồn kho', () => {
  const beforeLedger = ledgerOf(spA.ma_sp).length;
  const upd = ok('products.save', {
    ma_sp: spA.ma_sp, ten_sp: 'Sản phẩm kiểm thử A (đã sửa)', ma_danh_muc: 'DM01', don_vi_tinh: 'Chai',
    gia_nhap: 5200, gia_ban: 9500, ton_toi_thieu: 4, ma_ncc: 'NCC001', ghi_chu: 'Ghi chú mới'
  });
  assert.strictEqual(upd.ten_sp, 'Sản phẩm kiểm thử A (đã sửa)');
  assert.strictEqual(upd.gia_ban, 9500);
  assert.strictEqual(upd.gia_nhap, 5200);
  assert.strictEqual(upd.ton_kho, 10, 'Sửa sản phẩm không được đổi tồn kho');
  assert.strictEqual(upd.ghi_chu, 'Ghi chú mới');
  assert.strictEqual(ledgerOf(spA.ma_sp).length, beforeLedger);
});

test('tìm kiếm & lọc sản phẩm hoạt động', () => {
  const r = ok('products.list', { q: 'kiểm thử A', pageSize: 50 });
  assert.ok(r.items.length >= 1);
  assert.ok(r.items.every(i => i.ten_sp.toLowerCase().indexOf('kiểm thử a') >= 0));
  const low = ok('products.list', { sap_het: 1, pageSize: 100 });
  assert.ok(low.items.every(i => i.trang_thai_ton !== 'CON_HANG'));
});

test('ngừng kinh doanh & cho kinh doanh lại sản phẩm', () => {
  const r1 = ok('products.status', { ma_sp: spDel.ma_sp, trang_thai: 'NGUNG' });
  assert.strictEqual(r1.trang_thai, 'NGUNG');
  const hiddenFromBoot = ok('bootstrap').categories; // vẫn tải bình thường
  assert.ok(Array.isArray(hiddenFromBoot));
  assert.strictEqual(ok('bootstrap').counts.products, 25, 'Sản phẩm ngừng bán không tính vào số SP đang bán');
  ok('products.status', { ma_sp: spDel.ma_sp, trang_thai: 'DANG_BAN' });
  assert.strictEqual(ok('bootstrap').counts.products, 26);
});

test('xóa sản phẩm chưa phát sinh giao dịch thành công', () => {
  const r = ok('products.delete', { ma_sp: spDel.ma_sp });
  assert.strictEqual(r.deleted, true);
  expectError('products.get', { ma_sp: spDel.ma_sp }, 'NOT_FOUND');
});

test('danh mục: thêm, sửa, xóa; chặn xóa danh mục đang có sản phẩm', () => {
  const c = ok('categories.save', { ten_danh_muc: 'Danh mục thử nghiệm', mo_ta: 'test', thu_tu: 99 });
  assert.ok(/^DM/.test(c.ma_danh_muc));
  const c2 = ok('categories.save', { ma_danh_muc: c.ma_danh_muc, ten_danh_muc: 'Danh mục thử nghiệm 2', mo_ta: '', thu_tu: 98 });
  assert.strictEqual(c2.ten_danh_muc, 'Danh mục thử nghiệm 2');
  const del = ok('categories.delete', { ma_danh_muc: c.ma_danh_muc });
  assert.strictEqual(del.deleted, true);
  expectError('categories.delete', { ma_danh_muc: 'DM01' }, 'CATEGORY_IN_USE');
  expectError('categories.save', { ten_danh_muc: '' }, 'VALIDATION');
});

/* ================================================================== */
group('3. Bán hàng (POS): trừ kho, công nợ, chặn vượt tồn, hủy');
/* ================================================================== */

let sale1 = null;
let sale2Id = null;
let kh1Before = null;
let stockBeforeSale = 0;

test('bán hàng trừ tồn kho, tính doanh thu & ghi lịch sử BAN', () => {
  kh1Before = customerRow('KH0001');
  stockBeforeSale = productRow(spA.ma_sp).ton_kho;
  const res = ok('sales.create', {
    items: [{ ma_sp: spA.ma_sp, so_luong: 3, don_gia: 1 }], // giá 1 sẽ bị bỏ qua vì chưa bật sửa giá
    ma_kh: 'KH0001', giam_gia: 2000, thanh_toan: 20000, phuong_thuc: 'TIEN_MAT', tien_khach_dua: 50000, ghi_chu: 'Khách quen'
  });
  sale1 = res;
  assert.ok(/^HD/.test(res.sale.ma_hoa_don));
  assert.strictEqual(res.items[0].don_gia, 9500, 'Không được sửa giá khi CHO_PHEP_SUA_GIA=false');
  assert.strictEqual(res.sale.tong_tien, 3 * 9500);
  assert.strictEqual(res.sale.giam_gia, 2000);
  // Doanh thu = 28500 - 2000 = 26500; khách trả 20000 → nợ 6500
  assert.strictEqual(res.sale.thanh_toan, 20000);
  assert.strictEqual(res.sale.cong_no, 6500);
  assert.strictEqual(res.sale.tien_thua, 30000);
  assert.strictEqual(res.sale.trang_thai, 'HOAN_TAT');
  // Tồn kho
  assert.strictEqual(productRow(spA.ma_sp).ton_kho, stockBeforeSale - 3);
  const hist = ledgerOf(spA.ma_sp);
  assert.strictEqual(hist[0].loai, 'BAN');
  assert.strictEqual(hist[0].so_luong_thay_doi, -3);
  assert.strictEqual(hist[0].tham_chieu, res.sale.ma_hoa_don);
  // Khách hàng
  const kh1After = customerRow('KH0001');
  assert.strictEqual(kh1After.cong_no, kh1Before.cong_no + 6500);
  assert.strictEqual(kh1After.so_lan_mua, kh1Before.so_lan_mua + 1);
  assert.strictEqual(kh1After.tong_tien_mua, kh1Before.tong_tien_mua + 26500);
  // Lợi nhuận (admin)
  assert.strictEqual(res.cost, 3 * 5200);
  assert.strictEqual(res.profit, 26500 - 3 * 5200);
});

test('chặn bán vượt tồn kho khi chưa được phép', () => {
  const err = expectError('sales.create', { items: [{ ma_sp: spA.ma_sp, so_luong: 9999 }], thanh_toan: 0 }, 'INSUFFICIENT_STOCK');
  assert.ok(err.message.indexOf('tồn kho không đủ') >= 0);
  assert.strictEqual(productRow(spA.ma_sp).ton_kho, stockBeforeSale - 3, 'Tồn kho không đổi khi bán thất bại');
});

test('bán thiếu tiền nhưng không chọn khách hàng bị chặn (CUSTOMER_REQUIRED)', () => {
  expectError('sales.create', { items: [{ ma_sp: spA.ma_sp, so_luong: 1 }], thanh_toan: 1000 }, 'CUSTOMER_REQUIRED');
});

test('validate giỏ hàng: rỗng / số lượng <= 0 / trùng sản phẩm', () => {
  expectError('sales.create', { items: [] }, 'VALIDATION');
  expectError('sales.create', { items: [{ ma_sp: spA.ma_sp, so_luong: 0 }] }, 'VALIDATION');
  expectError('sales.create', { items: [{ ma_sp: spA.ma_sp, so_luong: 1 }, { ma_sp: spA.ma_sp, so_luong: 2 }] }, 'DUPLICATE_ITEM');
});

test('bật CHO_PHEP_BAN_VUOT_TON: nhân viên vẫn không được vượt tồn, admin xác nhận thì được', () => {
  asAdmin();
  ok('settings.save', { settings: { CHO_PHEP_BAN_VUOT_TON: true } });
  asStaff();
  expectError('sales.create', { items: [{ ma_sp: spA.ma_sp, so_luong: 9999 }], allowOversell: true }, 'INSUFFICIENT_STOCK');
  asAdmin();
  const stockBefore = productRow(spA.ma_sp).ton_kho;
  const res = ok('sales.create', {
    items: [{ ma_sp: spA.ma_sp, so_luong: stockBefore + 2 }], allowOversell: true, thanh_toan: 0,
    ma_kh: 'KH0001', phuong_thuc: 'TIEN_MAT'
  });
  sale2Id = res.sale.ma_hoa_don;
  assert.strictEqual(productRow(spA.ma_sp).ton_kho, -2);
  ok('settings.save', { settings: { CHO_PHEP_BAN_VUOT_TON: false } });
});

test('hủy hóa đơn bán: hoàn tồn kho, giảm công nợ khách, ghi lịch sử HUY_BAN', () => {
  asAdmin();
  const khBefore = customerRow('KH0001');
  const stockBefore = productRow(spA.ma_sp).ton_kho;
  const saleRow = ok('sales.get', { ma_hoa_don: sale2Id }).sale;
  const res = ok('sales.cancel', { ma_hoa_don: sale2Id, ly_do: 'Nhập nhầm khách hàng' });
  assert.strictEqual(res.sale.trang_thai, 'HUY');
  assert.strictEqual(productRow(spA.ma_sp).ton_kho, stockBefore + Math.abs(saleRow.tong_tien / 9500));
  const khAfter = customerRow('KH0001');
  assert.strictEqual(khAfter.cong_no, khBefore.cong_no - saleRow.cong_no);
  assert.strictEqual(ledgerOf(spA.ma_sp)[0].loai, 'HUY_BAN');
  expectError('sales.cancel', { ma_hoa_don: sale2Id, ly_do: 'Hủy lần nữa' }, 'ALREADY_CANCELLED');
  expectError('sales.cancel', { ma_hoa_don: sale2Id, ly_do: '' }, 'VALIDATION');
});

test('nhân viên không được hủy hóa đơn bán', () => {
  asStaff();
  expectError('sales.cancel', { ma_hoa_don: sale1.sale.ma_hoa_don, ly_do: 'Thử quyền' }, 'FORBIDDEN_ADMIN');
  asAdmin();
});

test('lịch sử bán hàng & lọc theo trạng thái', () => {
  const all = ok('sales.list', { pageSize: 200 });
  assert.ok(all.items.length >= 2);
  const cancelled = ok('sales.list', { trang_thai: 'HUY', pageSize: 200 });
  assert.ok(cancelled.items.some(s => s.ma_hoa_don === sale2Id));
  assert.ok(cancelled.items.every(s => s.trang_thai === 'HUY'));
});

/* ================================================================== */
group('4. Nhập hàng: cộng kho, giá nhập, công nợ NCC, sửa, hủy');
/* ================================================================== */

let pn1Id = null;
let ncc1Before = null;
let ncc2Before = null;

test('tạo phiếu nhập: cộng tồn kho, cập nhật giá nhập gần nhất, tăng công nợ NCC', () => {
  ncc1Before = supplierRow('NCC001');
  ncc2Before = supplierRow('NCC002');
  const stockBefore = productRow(spA.ma_sp).ton_kho;
  const res = ok('purchases.save', {
    ngay_nhap: '2026-12-16', ma_ncc: 'NCC001',
    items: [{ ma_sp: spA.ma_sp, so_luong: 20, don_gia: 6000 }],
    da_thanh_toan: 50000, ghi_chu: 'Nhập thử'
  });
  pn1Id = res.purchase.ma_phieu;
  assert.ok(/^PN/.test(pn1Id));
  assert.strictEqual(res.purchase.tong_tien, 120000);
  assert.strictEqual(res.purchase.da_thanh_toan, 50000);
  assert.strictEqual(res.purchase.cong_no, 70000);
  assert.strictEqual(productRow(spA.ma_sp).ton_kho, stockBefore + 20);
  assert.strictEqual(productRow(spA.ma_sp).gia_nhap, 6000);
  assert.strictEqual(supplierRow('NCC001').cong_no, ncc1Before.cong_no + 70000);
  const hist = ledgerOf(spA.ma_sp);
  assert.strictEqual(hist[0].loai, 'NHAP');
  assert.strictEqual(hist[0].so_luong_thay_doi, 20);
});

test('validate phiếu nhập: không có dòng / trùng SP / số lượng âm', () => {
  expectError('purchases.save', { items: [] }, 'VALIDATION');
  expectError('purchases.save', { items: [{ ma_sp: spA.ma_sp, so_luong: 1 }, { ma_sp: spA.ma_sp, so_luong: 2 }] }, 'DUPLICATE_ITEM');
  expectError('purchases.save', { items: [{ ma_sp: spA.ma_sp, so_luong: -5 }] }, 'VALIDATION');
  expectError('purchases.save', { items: [{ ma_sp: 'SP_KHONG_TON_TAI', so_luong: 1 }] }, 'NOT_FOUND');
});

test('sửa phiếu nhập + đổi nhà cung cấp: điều chỉnh tồn kho, giá nhập và công nợ đúng', () => {
  asAdmin();
  const stockBefore = productRow(spA.ma_sp).ton_kho; // đã gồm +20
  const res = ok('purchases.update', {
    ma_phieu: pn1Id, ngay_nhap: '2026-12-16', ma_ncc: 'NCC002',
    items: [{ ma_sp: spA.ma_sp, so_luong: 15, don_gia: 6500 }],
    da_thanh_toan: 100000, ghi_chu: 'Đã sửa'
  });
  assert.strictEqual(res.purchase.tong_tien, 15 * 6500);
  assert.strictEqual(res.purchase.da_thanh_toan, 15 * 6500, 'Tiền trả vượt tổng được giới hạn bằng tổng');
  assert.strictEqual(res.purchase.cong_no, 0);
  assert.strictEqual(productRow(spA.ma_sp).ton_kho, stockBefore - 20 + 15);
  assert.strictEqual(productRow(spA.ma_sp).gia_nhap, 6500);
  assert.strictEqual(supplierRow('NCC001').cong_no, ncc1Before.cong_no, 'Công nợ NCC cũ phải được hoàn lại');
  assert.strictEqual(supplierRow('NCC002').cong_no, ncc2Before.cong_no, 'NCC mới trả đủ nên không tăng nợ');
});

test('hủy phiếu nhập bị chặn khi hàng đã bán không đủ tồn để hoàn ngược', () => {
  asAdmin();
  // Bán bớt để tồn còn thấp hơn số lượng phiếu nhập 15
  const stockNow = productRow(spA.ma_sp).ton_kho;
  const sellQty = stockNow - 5;
  const s = ok('sales.create', { items: [{ ma_sp: spA.ma_sp, so_luong: sellQty }], thanh_toan: 0, ma_kh: 'KH0002' });
  expectError('purchases.cancel', { ma_phieu: pn1Id, ly_do: 'Hủy thử' }, 'INSUFFICIENT_STOCK');
  // Hủy hóa đơn vừa bán để hoàn tồn
  ok('sales.cancel', { ma_hoa_don: s.sale.ma_hoa_don, ly_do: 'Hoàn tác kiểm thử' });
});

test('hủy phiếu nhập thành công: trừ lại tồn kho, giảm công nợ NCC, giữ phiếu trạng thái HUY', () => {
  asAdmin();
  const stockBefore = productRow(spA.ma_sp).ton_kho;
  // Tạo phiếu nợ NCC003
  const ncc3Before = supplierRow('NCC003');
  const p = ok('purchases.save', { ma_ncc: 'NCC003', items: [{ ma_sp: spA.ma_sp, so_luong: 5, don_gia: 7000 }], da_thanh_toan: 10000 });
  assert.strictEqual(supplierRow('NCC003').cong_no, ncc3Before.cong_no + 25000);
  const res = ok('purchases.cancel', { ma_phieu: p.purchase.ma_phieu, ly_do: 'Giao nhầm hàng' });
  assert.strictEqual(res.purchase.trang_thai, 'HUY');
  assert.strictEqual(productRow(spA.ma_sp).ton_kho, stockBefore, 'Tồn kho trở về trước khi nhập');
  assert.strictEqual(supplierRow('NCC003').cong_no, ncc3Before.cong_no, 'Công nợ NCC được giảm lại');
  const hist = ledgerOf(spA.ma_sp);
  assert.strictEqual(hist[0].loai, 'HUY_NHAP');
  expectError('purchases.cancel', { ma_phieu: p.purchase.ma_phieu, ly_do: 'Hủy lần 2' }, 'ALREADY_CANCELLED');
  expectError('purchases.update', { ma_phieu: p.purchase.ma_phieu, items: [{ ma_sp: spA.ma_sp, so_luong: 1, don_gia: 1000 }] }, 'CANCELLED');
});

test('nhân viên không được sửa / hủy phiếu nhập', () => {
  asStaff();
  expectError('purchases.cancel', { ma_phieu: pn1Id, ly_do: 'Thử quyền' }, 'FORBIDDEN_ADMIN');
  expectError('purchases.update', { ma_phieu: pn1Id, items: [{ ma_sp: spA.ma_sp, so_luong: 1, don_gia: 1000 }] }, 'FORBIDDEN_ADMIN');
  asAdmin();
});

/* ================================================================== */
group('5. Kho hàng: điều chỉnh & lịch sử');
/* ================================================================== */

test('điều chỉnh tồn kho kiểu SET và DELTA, ghi lịch sử DIEU_CHINH', () => {
  asAdmin();
  const before = productRow(spA.ma_sp).ton_kho;
  const r1 = ok('inventory.adjust', { ma_sp: spA.ma_sp, mode: 'SET', so_luong: 12, ly_do: 'Kiểm kê cuối tháng' });
  assert.strictEqual(r1.ton_sau, 12);
  assert.strictEqual(productRow(spA.ma_sp).ton_kho, 12);
  assert.strictEqual(ledgerOf(spA.ma_sp)[0].loai, 'DIEU_CHINH');
  assert.strictEqual(ledgerOf(spA.ma_sp)[0].ly_do, 'Kiểm kê cuối tháng');
  const r2 = ok('inventory.adjust', { ma_sp: spA.ma_sp, mode: 'DELTA', so_luong: -2, ly_do: 'Vỡ 2 chai khi sắp xếp' });
  assert.strictEqual(r2.ton_truoc, 12);
  assert.strictEqual(r2.ton_sau, 10);
  assert.ok(before !== null);
});

test('validate điều chỉnh: thiếu lý do / tồn âm / không thay đổi', () => {
  expectError('inventory.adjust', { ma_sp: spA.ma_sp, mode: 'SET', so_luong: 5, ly_do: 'ab' }, 'VALIDATION');
  expectError('inventory.adjust', { ma_sp: spA.ma_sp, mode: 'DELTA', so_luong: -999, ly_do: 'Thử tồn âm' }, 'VALIDATION');
  expectError('inventory.adjust', { ma_sp: spA.ma_sp, mode: 'SET', so_luong: 10, ly_do: 'Không đổi' }, 'NO_CHANGE');
});

test('nhân viên không được điều chỉnh tồn kho', () => {
  asStaff();
  expectError('inventory.adjust', { ma_sp: spA.ma_sp, mode: 'SET', so_luong: 99, ly_do: 'Thử quyền' }, 'FORBIDDEN_ADMIN');
  asAdmin();
});

test('lịch sử kho lọc theo loại biến động và từ khóa', () => {
  const dieuChinh = ok('inventory.ledger', { ma_sp: spA.ma_sp, loai: 'DIEU_CHINH', pageSize: 100 });
  assert.strictEqual(dieuChinh.items.length, 2);
  assert.ok(dieuChinh.items.every(i => i.loai === 'DIEU_CHINH'));
  const q = ok('inventory.ledger', { q: 'Kiểm kê cuối tháng', pageSize: 100 });
  assert.ok(q.items.length >= 1);
  const list = ok('inventory.list', { sap_het: 1, pageSize: 100 });
  assert.ok(list.items.every(i => i.trang_thai !== 'CON_HANG'));
});

/* ================================================================== */
group('6. Nhà cung cấp & khách hàng');
/* ================================================================== */

test('CRUD nhà cung cấp; chặn xóa NCC đã có phiếu nhập', () => {
  const s = ok('suppliers.save', { ten_ncc: 'NCC Thử Nghiệm', dien_thoai: '0900000111', ma_so_thue: '0399999999' });
  assert.ok(/^NCC/.test(s.ma_ncc));
  const s2 = ok('suppliers.save', Object.assign({}, s, { ten_ncc: 'NCC Thử Nghiệm 2', trang_thai: 'NGUNG' }));
  assert.strictEqual(s2.ten_ncc, 'NCC Thử Nghiệm 2');
  assert.strictEqual(s2.trang_thai, 'NGUNG');
  const del = ok('suppliers.delete', { ma_ncc: s.ma_ncc });
  assert.strictEqual(del.deleted, true);
  expectError('suppliers.delete', { ma_ncc: 'NCC001' }, 'SUPPLIER_IN_USE');
  expectError('suppliers.save', { ten_ncc: '' }, 'VALIDATION');
});

test('chi tiết nhà cung cấp có lịch sử nhập hàng & hóa đơn', () => {
  const d = ok('suppliers.detail', { ma_ncc: 'NCC001' });
  assert.ok(d.supplier);
  assert.ok(d.stats.purchaseCount >= 1);
  assert.ok(Array.isArray(d.purchases));
  assert.ok(Array.isArray(d.invoices));
});

test('CRUD khách hàng; chặn xóa khách đã có lịch sử mua', () => {
  const c = ok('customers.save', { ten_kh: 'Khách Thử Nghiệm', dien_thoai: '0900000222' });
  assert.ok(/^KH/.test(c.ma_kh));
  const c2 = ok('customers.save', Object.assign({}, c, { ten_kh: 'Khách Thử Nghiệm 2', dia_chi: 'Hà Nội' }));
  assert.strictEqual(c2.dia_chi, 'Hà Nội');
  assert.strictEqual(ok('customers.delete', { ma_kh: c.ma_kh }).deleted, true);
  expectError('customers.delete', { ma_kh: 'KH0001' }, 'CUSTOMER_IN_USE');
  expectError('customers.save', { ten_kh: '' }, 'VALIDATION');
});

test('chi tiết khách hàng & tìm theo số điện thoại', () => {
  const d = ok('customers.detail', { ma_kh: 'KH0001' });
  assert.ok(d.sales.length >= 1);
  assert.ok(d.stats.revenue >= 0);
  const found = ok('customers.findByPhone', { dien_thoai: '0900000222' });
  assert.ok(found === null || typeof found === 'object');
});

/* ================================================================== */
group('7. Hóa đơn điện tử PDF (ưu tiên)');
/* ================================================================== */

let inv1 = null;
let invFileId = null;
const XML_SAMPLE = '<?xml version="1.0" encoding="UTF-8"?>' +
  '<HoaDon><MauSo>1/2025</MauSo><KyHieu>C26TAA</KyHieu><SoHoaDon>000123</SoHoaDon>' +
  '<NgayLap>2026-12-15</NgayLap>' +
  '<Nban><TenNguoiBan>CONG TY TNHH AN BINH</TenNguoiBan><MST>0312345678</MST></Nban>' +
  '<TongTienChuaThue>1000000</TongTienChuaThue><TienThueGTGT>80000</TienThueGTGT><TongTienThanhToan>1080000</TongTienThanhToan>' +
  '</HoaDon>';

const PDF_LINES = [
  'HOA DON GIA TRI GIA TANG',
  'Mau so: 1/2025',
  'Ky hieu: C26TAA',
  'So hoa don: 000456',
  'Ngay 20 thang 12 nam 2026',
  'Ten nguoi ban: CONG TY TNHH AN BINH',
  'Ma so thue: 0312345678',
  'Tong tien truoc thue: 1.000.000',
  'Thue GTGT: 80.000',
  'Tong cong tien thanh toan: 1.080.000'
];
const pdfB64 = makeSimplePdf(PDF_LINES).toString('base64');

test('đọc hóa đơn từ XML gốc: đầy đủ trường, không thiếu, tin cậy cao', () => {
  const x = ok('invoices.extract', { xml: XML_SAMPLE });
  assert.strictEqual(x.source, 'XML');
  assert.strictEqual(x.fields.so_hoa_don, '000123');
  assert.strictEqual(x.fields.mau_so, '1/2025');
  assert.strictEqual(x.fields.ky_hieu, 'C26TAA');
  assert.strictEqual(x.fields.ngay_lap, '2026-12-15');
  assert.strictEqual(x.fields.ten_nha_cung_cap, 'CONG TY TNHH AN BINH');
  assert.strictEqual(x.fields.ma_so_thue_nban, '0312345678');
  assert.strictEqual(x.fields.tong_tien_truoc_thue, 1000000);
  assert.strictEqual(x.fields.tien_thue, 80000);
  assert.strictEqual(x.fields.tong_tien_thanh_toan, 1080000);
  assert.strictEqual(x.missing.length, 0, 'Không được thiếu trường: ' + x.missing.join(', '));
  assert.ok(x.confidence >= 90, 'Độ tin cậy XML phải cao, nhận: ' + x.confidence);
});

test('XML lỗi cấu trúc bị chặn (INVALID_XML)', () => {
  expectError('invoices.extract', { xml: '<HoaDon><ChuaDongThe>' }, 'INVALID_XML');
});

test('đọc hóa đơn từ PDF: trích xuất đúng các trường, đánh dấu trường thiếu nếu có', () => {
  const x = ok('invoices.extract', { base64: pdfB64, mimeType: 'application/pdf', fileName: 'hoadon.pdf' });
  assert.strictEqual(x.source, 'PDF_TEXT');
  assert.strictEqual(x.fields.so_hoa_don, '000456');
  assert.strictEqual(x.fields.mau_so, '1/2025');
  assert.strictEqual(x.fields.ky_hieu, 'C26TAA');
  assert.strictEqual(x.fields.ngay_lap, '2026-12-20');
  assert.strictEqual(x.fields.ten_nha_cung_cap, 'CONG TY TNHH AN BINH');
  assert.strictEqual(x.fields.ma_so_thue_nban, '0312345678');
  assert.strictEqual(x.fields.tong_tien_truoc_thue, 1000000);
  assert.strictEqual(x.fields.tien_thue, 80000);
  assert.strictEqual(x.fields.tong_tien_thanh_toan, 1080000);
  assert.strictEqual(x.missing.length, 0, 'Không được thiếu trường: ' + x.missing.join(', '));
  assert.ok(!x.fields.ghi_chu, 'Không được tự bịa trường không có trong PDF');
});

test('PDF không đủ thông tin: trường thiếu nằm trong missing, không tự đoán', () => {
  const sparse = makeSimplePdf(['HOA DON', 'So hoa don: 000999']).toString('base64');
  const x = ok('invoices.extract', { base64: sparse, mimeType: 'application/pdf', fileName: 'sparse.pdf' });
  assert.strictEqual(x.fields.so_hoa_don, '000999');
  assert.ok(x.missing.indexOf('ngay_lap') >= 0);
  assert.ok(x.missing.indexOf('ma_so_thue_nban') >= 0);
  assert.ok(x.missing.indexOf('tong_tien_thanh_toan') >= 0);
  assert.strictEqual(x.fields.tong_tien_thanh_toan, undefined);
  assert.ok(x.confidence < 85);
});

test('tải hóa đơn PDF lên Drive: đúng thư mục, đúng tên file, lưu metadata', () => {
  const saved = ok('invoices.upload', {
    loai: 'DAU_VAO', base64: pdfB64, fileName: 'hoadon-goc.pdf', mimeType: 'application/pdf',
    meta: {
      mau_so: '1/2025', ky_hieu: 'C26TAA', so_hoa_don: '000456', ngay_lap: '2026-12-20',
      ten_nha_cung_cap: 'CONG TY TNHH AN BINH', ma_so_thue_nban: '0312345678', ma_ncc: 'NCC001',
      tong_tien_truoc_thue: 1000000, tien_thue: 80000, tong_tien_thanh_toan: 1080000,
      ghi_chu: 'Hóa đơn nhập thử', do_tin_cay: 100
    },
    nguonTrichXuat: 'MIXED'
  });
  inv1 = saved;
  invFileId = saved.file_id;
  assert.ok(/^HDPDF/.test(saved.ma_hoa_don_noi_bo));
  assert.strictEqual(saved.ten_file, 'HD_20261220_NCC001_000456.pdf');
  assert.ok(saved.co_file === true || saved.file_id);
  assert.strictEqual(saved.trang_thai, 'HOAT_DONG');
  assert.strictEqual(saved.tong_tien_thanh_toan, 1080000);
  assert.strictEqual(saved.ma_ncc, 'NCC001');
  assert.strictEqual(saved.nguon_trich_xuat, 'MIXED');
  const rec = rt.getFileRecord(invFileId);
  assert.ok(rec, 'File phải tồn tại trên Drive');
  assert.strictEqual(rec.mimeType, 'application/pdf');
  const folder = rt.store.data.folders[rec.folderId];
  assert.strictEqual(folder.name, '2026-12', 'File phải nằm trong thư mục con theo tháng');
  assert.strictEqual(rt.store.data.folders[folder.parentId].name, 'HOA_DON_DAU_VAO');
  assert.ok(rt.getFileBuffer(invFileId).length > 100);
});

test('danh sách & bộ lọc hóa đơn theo loại, tháng, từ khóa, trạng thái', () => {
  const all = ok('invoices.list', { pageSize: 100 });
  assert.ok(all.total >= 4);
  assert.ok(all.summary);
  const input = ok('invoices.list', { loai: 'DAU_VAO', pageSize: 100 });
  assert.ok(input.items.every(i => i.loai === 'DAU_VAO'));
  const byMonth = ok('invoices.list', { thang: '2026-12', pageSize: 100 });
  assert.ok(byMonth.items.some(i => i.ma_hoa_don_noi_bo === inv1.ma_hoa_don_noi_bo));
  const byQ = ok('invoices.list', { q: '000456', pageSize: 100 });
  assert.strictEqual(byQ.items.length, 1);
  const byMonthOther = ok('invoices.list', { thang: '2025-01', pageSize: 100 });
  assert.strictEqual(byMonthOther.items.length, 0);
});

test('chống trùng hóa đơn: cùng số + ký hiệu + loại bị chặn kèm chi tiết hóa đơn cũ', () => {
  const err = expectError('invoices.upload', {
    loai: 'DAU_VAO', base64: pdfB64, fileName: 'trung.pdf', mimeType: 'application/pdf',
    meta: { so_hoa_don: '000456', ky_hieu: 'C26TAA', mau_so: '1/2025', ngay_lap: '2026-12-20', tong_tien_thanh_toan: 1080000 }
  }, 'DUPLICATE_INVOICE');
  assert.ok(err.details && err.details.existing);
  assert.strictEqual(err.details.existing.ma_hoa_don_noi_bo, inv1.ma_hoa_don_noi_bo);
});

test('checkDuplicate phát hiện trùng và không báo trùng với số mới', () => {
  const dup = ok('invoices.checkDuplicate', { loai: 'DAU_VAO', so_hoa_don: '000456', ky_hieu: 'C26TAA', mau_so: '1/2025' });
  assert.strictEqual(dup.duplicate, true);
  assert.strictEqual(dup.invoice.ma_hoa_don_noi_bo, inv1.ma_hoa_don_noi_bo);
  const noDup = ok('invoices.checkDuplicate', { loai: 'DAU_VAO', so_hoa_don: '999999', ky_hieu: 'C26TAA', mau_so: '1/2025' });
  assert.strictEqual(noDup.duplicate, false);
});

test('xác nhận allowDuplicate cho phép lưu hóa đơn trùng nhưng không ghi đè file cũ', () => {
  const saved = ok('invoices.upload', {
    loai: 'DAU_VAO', base64: pdfB64, fileName: 'dieu-chinh.pdf', mimeType: 'application/pdf', allowDuplicate: true,
    meta: { so_hoa_don: '000456', ky_hieu: 'C26TAA', mau_so: '1/2025', ngay_lap: '2026-12-20', tong_tien_thanh_toan: 1080000 }
  });
  assert.notStrictEqual(saved.ma_hoa_don_noi_bo, inv1.ma_hoa_don_noi_bo);
  assert.notStrictEqual(saved.file_id, invFileId);
  assert.notStrictEqual(saved.ten_file, inv1.ten_file, 'Tên file trùng phải được tự đặt tên khác');
  assert.ok(rt.getFileRecord(invFileId), 'File cũ vẫn còn nguyên');
  // Dọn hóa đơn trùng thử nghiệm khỏi bộ lọc bằng cách lưu trữ
  ok('invoices.status', { ma_hoa_don_noi_bo: saved.ma_hoa_don_noi_bo, trang_thai: 'NGUNG', ly_do: 'Hóa đơn thử nghiệm' });
});

test('validate tải lên: thiếu số hóa đơn / sai MIME / file quá lớn / thiếu file', () => {
  expectError('invoices.upload', { loai: 'DAU_VAO', base64: pdfB64, mimeType: 'application/pdf', meta: { so_hoa_don: '' } }, 'VALIDATION');
  expectError('invoices.upload', { loai: 'DAU_VAO', base64: pdfB64, mimeType: 'image/png', meta: { so_hoa_don: '111' } }, 'INVALID_FILE');
  expectError('invoices.upload', { loai: 'DAU_VAO', base64: '', mimeType: 'application/pdf', meta: { so_hoa_don: '111' } }, 'VALIDATION');
  asAdmin();
  ok('settings.save', { settings: { MAX_PDF_MB: 1 } });
  const big = Buffer.alloc(1024 * 1024 + 5000, 65).toString('base64');
  expectError('invoices.upload', { loai: 'DAU_VAO', base64: big, mimeType: 'application/pdf', meta: { so_hoa_don: '111' } }, 'FILE_TOO_LARGE');
  ok('settings.save', { settings: { MAX_PDF_MB: 10 } });
});

test('tắt OCR trong cài đặt: đọc PDF bị chặn nhưng vẫn lưu tay được', () => {
  asAdmin();
  ok('settings.save', { settings: { OCR_ENABLED: false } });
  expectError('invoices.extract', { base64: pdfB64, mimeType: 'application/pdf', fileName: 'x.pdf' }, 'OCR_DISABLED');
  ok('settings.save', { settings: { OCR_ENABLED: true } });
});

test('sửa metadata hóa đơn: cập nhật thông tin, KHÔNG đổi file gốc', () => {
  const upd = ok('invoices.update', {
    ma_hoa_don_noi_bo: inv1.ma_hoa_don_noi_bo, mau_so: '1/2025', ky_hieu: 'C26TAA', so_hoa_don: '000456',
    ngay_lap: '2026-12-20', ten_nha_cung_cap: 'Công ty TNHH An Bình (đã sửa)', ma_so_thue_nban: '0312345678',
    ma_ncc: 'NCC001', tong_tien_truoc_thue: 1000000, tien_thue: 80000, tong_tien_thanh_toan: 1080000,
    ghi_chu: 'Đã đối chiếu', trang_thai: 'HOAT_DONG'
  });
  assert.strictEqual(upd.ten_nha_cung_cap, 'Công ty TNHH An Bình (đã sửa)');
  assert.strictEqual(upd.ghi_chu, 'Đã đối chiếu');
  assert.strictEqual(upd.file_id, invFileId);
  assert.strictEqual(upd.ten_file, inv1.ten_file);
  assert.ok(rt.getFileRecord(invFileId));
});

test('sửa metadata không cho trùng hóa đơn khác đang hoạt động', () => {
  // Tạo hóa đơn thứ 2 đang hoạt động
  const second = ok('invoices.upload', {
    loai: 'DAU_VAO', base64: pdfB64, fileName: 'second.pdf', mimeType: 'application/pdf',
    meta: { so_hoa_don: '000789', ky_hieu: 'C26TAA', mau_so: '1/2025', ngay_lap: '2026-12-21', tong_tien_thanh_toan: 500000 }
  });
  expectError('invoices.update', {
    ma_hoa_don_noi_bo: second.ma_hoa_don_noi_bo, so_hoa_don: '000456', ky_hieu: 'C26TAA', mau_so: '1/2025', ngay_lap: '2026-12-21'
  }, 'DUPLICATE_INVOICE');
  ok('invoices.unlink', { ma_hoa_don_noi_bo: second.ma_hoa_don_noi_bo });
});

test('lưu trữ (NGUNG) & kích hoạt lại hóa đơn', () => {
  const ar = ok('invoices.status', { ma_hoa_don_noi_bo: inv1.ma_hoa_don_noi_bo, trang_thai: 'NGUNG', ly_do: 'Thay thế hóa đơn' });
  assert.strictEqual(ar.trang_thai, 'NGUNG');
  assert.ok(rt.getFileRecord(invFileId), 'File gốc vẫn còn khi lưu trữ');
  const re = ok('invoices.status', { ma_hoa_don_noi_bo: inv1.ma_hoa_don_noi_bo, trang_thai: 'HOAT_DONG' });
  assert.strictEqual(re.trang_thai, 'HOAT_DONG');
  expectError('invoices.status', { ma_hoa_don_noi_bo: inv1.ma_hoa_don_noi_bo, trang_thai: 'SAI' }, 'VALIDATION');
});

test('xóa liên kết file: chỉ admin, giữ nguyên file gốc trên Drive, hóa đơn chuyển NGUNG', () => {
  const tmpInv = ok('invoices.upload', {
    loai: 'DAU_RA', base64: pdfB64, fileName: 'out.pdf', mimeType: 'application/pdf',
    meta: { so_hoa_don: 'RA0001', ky_hieu: 'C26TAA', mau_so: '1/2025', ngay_lap: '2026-12-22', tong_tien_thanh_toan: 330000 }
  });
  const tmpFileId = tmpInv.file_id;
  assert.ok(/^HD_20261222_/.test(tmpInv.ten_file));
  const outFolder = rt.store.data.folders[rt.getFileRecord(tmpFileId).folderId];
  assert.strictEqual(outFolder.name, '2026-12');
  assert.strictEqual(rt.store.data.folders[outFolder.parentId].name, 'HOA_DON_DAU_RA');
  asStaff();
  expectError('invoices.unlink', { ma_hoa_don_noi_bo: tmpInv.ma_hoa_don_noi_bo }, 'FORBIDDEN_ADMIN');
  asAdmin();
  const un = ok('invoices.unlink', { ma_hoa_don_noi_bo: tmpInv.ma_hoa_don_noi_bo });
  assert.strictEqual(un.trang_thai, 'NGUNG');
  assert.ok(!un.file_id, 'Liên kết file phải bị gỡ');
  assert.ok(rt.getFileRecord(tmpFileId), 'FILE GỐC TRÊN DRIVE KHÔNG ĐƯỢC XÓA');
  assert.ok(rt.getFileBuffer(tmpFileId).length > 100);
});

test('xóa liên kết lần 2 báo lỗi NO_FILE_LINKED', () => {
  const inv = ok('invoices.list', { q: 'RA0001', pageSize: 10 }).items[0];
  expectError('invoices.unlink', { ma_hoa_don_noi_bo: inv.ma_hoa_don_noi_bo }, 'NO_FILE_LINKED');
});

test('thư mục con theo tháng: upload nhiều tháng, không trùng tên giữa các tháng', () => {
  const nov = ok('invoices.upload', {
    loai: 'DAU_VAO', base64: pdfB64, fileName: 'nov.pdf', mimeType: 'application/pdf',
    meta: { so_hoa_don: 'THANG11', ngay_lap: '2026-11-15', tong_tien_thanh_toan: 500000 }
  });
  const dec = ok('invoices.upload', {
    loai: 'DAU_VAO', base64: pdfB64, fileName: 'dec.pdf', mimeType: 'application/pdf',
    meta: { so_hoa_don: 'THANG12', ngay_lap: '2026-12-20', tong_tien_thanh_toan: 600000 }
  });
  const fNov = rt.store.data.folders[rt.getFileRecord(nov.file_id).folderId];
  const fDec = rt.store.data.folders[rt.getFileRecord(dec.file_id).folderId];
  assert.strictEqual(fNov.name, '2026-11');
  assert.strictEqual(fDec.name, '2026-12');
  assert.strictEqual(rt.store.data.folders[fNov.parentId].name, 'HOA_DON_DAU_VAO');
  assert.strictEqual(rt.store.data.folders[fDec.parentId].name, 'HOA_DON_DAU_VAO');
  assert.notStrictEqual(nov.file_id, dec.file_id);
});

test('sắp xếp file cũ vào thư mục theo tháng: chỉ admin, giữ nguyên file gốc, chạy lại không di chuyển nữa', () => {
  const inv = ok('invoices.upload', {
    loai: 'DAU_RA', base64: pdfB64, fileName: 'legacy.pdf', mimeType: 'application/pdf',
    meta: { so_hoa_don: 'LEGACY01', ngay_lap: '2026-10-05', tong_tien_thanh_toan: 77000 }
  });
  // Giả lập file cũ nằm trực tiếp trong thư mục gốc HOA_DON_DAU_RA
  const parentId = Object.values(rt.store.data.folders).find(
    f => f.name === 'HOA_DON_DAU_RA'
  ).id;
  rt.getFileRecord(inv.file_id).folderId = parentId;
  asStaff();
  expectError('invoices.organizeFolders', {}, 'FORBIDDEN_ADMIN');
  asAdmin();
  const r1 = ok('invoices.organizeFolders', {});
  assert.ok(r1.moved >= 1);
  const dest = rt.store.data.folders[rt.getFileRecord(inv.file_id).folderId];
  assert.strictEqual(dest.name, '2026-10');
  assert.strictEqual(rt.store.data.folders[dest.parentId].name, 'HOA_DON_DAU_RA');
  assert.ok(rt.getFileBuffer(inv.file_id).length > 100, 'Không được xóa nội dung file gốc');
  const r2 = ok('invoices.organizeFolders', {});
  assert.strictEqual(r2.moved, 0, 'Chạy lần 2 không di chuyển lại');
});

/* ================================================================== */
group('7b. Hàng hóa trên hóa đơn (tên hàng, số lượng, đơn giá) & tạo phiếu nhập');
/* ================================================================== */

const XML_ITEMS_SAMPLE = '<?xml version="1.0" encoding="UTF-8"?>' +
  '<HoaDon><MauSo>1/2026</MauSo><KyHieu>C26TAA</KyHieu><SoHoaDon>000777</SoHoaDon>' +
  '<NgayLap>2026-12-18</NgayLap>' +
  '<Nban><TenNguoiBan>CONG TY TNHH AN BINH</TenNguoiBan><MST>0312345678</MST></Nban>' +
  '<DSHHDVu>' +
    '<HHDVu><TChat>1</TChat><Ma>SP001</Ma><Ten>Mi Hao Hao</Ten><DVTinh>Goi</DVTinh><SLuong>10</SLuong><DGia>3800</DGia><ThTien>38000</ThTien><TSuat>8%</TSuat></HHDVu>' +
    '<HHDVu><TChat>1</TChat><Ten>Nuoc ngot</Ten><DVTinh>Chai</DVTinh><SLuong>20</SLuong><DGia>25000</DGia><ThTien>500000</ThTien><TSuat>8%</TSuat></HHDVu>' +
    '<HHDVu><TChat>1</TChat><Ten>Keo mut</Ten><DVTinh>Goi</DVTinh><SLuong>5</SLuong><DGia>2000</DGia><TSuat>8%</TSuat></HHDVu>' +
    '<HHDVu><TChat>2</TChat><Ten>Tong cong</Ten><ThTien>548000</ThTien></HHDVu>' +
  '</DSHHDVu>' +
  '<TongTienChuaThue>548000</TongTienChuaThue><TienThueGTGT>43840</TienThueGTGT><TongTienThanhToan>591840</TongTienThanhToan>' +
  '</HoaDon>';

test('đọc XML gốc: lấy đủ danh sách hàng hóa (tên hàng, ĐVT, số lượng, đơn giá, thành tiền, thuế)', () => {
  const x = ok('invoices.extract', { xml: XML_ITEMS_SAMPLE });
  assert.strictEqual(x.source, 'XML');
  assert.strictEqual(x.itemsCount, 3);
  assert.strictEqual(x.items.length, 3);
  const a = x.items[0];
  assert.strictEqual(a.ten_hang, 'Mi Hao Hao');
  assert.strictEqual(a.ma_hang, 'SP001');
  assert.strictEqual(a.don_vi_tinh, 'Goi');
  assert.strictEqual(a.so_luong, 10);
  assert.strictEqual(a.don_gia, 3800);
  assert.strictEqual(a.thanh_tien, 38000);
  assert.strictEqual(a.thue_suat, '8%');
  const b = x.items[1];
  assert.strictEqual(b.ten_hang, 'Nuoc ngot');
  assert.strictEqual(b.so_luong, 20);
  assert.strictEqual(b.don_gia, 25000);
  assert.strictEqual(b.thanh_tien, 500000);
  // Dòng không có ThTien: thành tiền = số lượng × đơn giá; dòng tổng (không có số lượng) bị bỏ qua
  const c = x.items[2];
  assert.strictEqual(c.ten_hang, 'Keo mut');
  assert.strictEqual(c.thanh_tien, 10000);
  assert.ok(!x.items.some(i => /tong cong/i.test(i.ten_hang)), 'Không được đọc dòng tổng cộng thành hàng hóa');
  assert.strictEqual(x.fields.tong_tien_truoc_thue, 548000);
  assert.ok(!x.warnings.some(w => w.indexOf('không khớp') >= 0), 'Tổng hàng hóa khớp tiền trước thuế: ' + x.warnings.join(' | '));
});

const PDF_ITEMS_LINES = [
  'HOA DON GIA TRI GIA TANG',
  'Mau so: 1/2025',
  'Ky hieu: C26TAA',
  'So hoa don: 000888',
  'Ngay 21 thang 12 nam 2026',
  'Ten nguoi ban: CONG TY TNHH AN BINH',
  'Ma so thue: 0312345678',
  'STT Ten hang hoa, dich vu Don vi tinh So luong Don gia Thanh tien',
  '1 Mi Hao Hao Goi 10 3.800 38.000',
  '2 Nuoc ngot Chai 20 25.000 500.000',
  'Cong tien hang 538.000',
  'Thue GTGT 43.040',
  'Tong cong tien thanh toan 581.040'
];

test('đọc PDF có bảng hàng hóa: lấy đúng dòng hàng, số lượng, đơn giá, thành tiền', () => {
  const b64 = makeSimplePdf(PDF_ITEMS_LINES).toString('base64');
  const x = ok('invoices.extract', { base64: b64, mimeType: 'application/pdf', fileName: 'co-bang-hang.pdf' });
  assert.strictEqual(x.source, 'PDF_TEXT');
  assert.strictEqual(x.fields.so_hoa_don, '000888');
  assert.strictEqual(x.fields.tong_tien_truoc_thue, 538000);
  assert.strictEqual(x.itemsCount, 2);
  assert.strictEqual(x.items.length, 2);
  assert.strictEqual(x.items[0].ten_hang, 'Mi Hao Hao');
  assert.strictEqual(x.items[0].don_vi_tinh, 'Goi');
  assert.strictEqual(x.items[0].so_luong, 10);
  assert.strictEqual(x.items[0].don_gia, 3800);
  assert.strictEqual(x.items[0].thanh_tien, 38000);
  assert.strictEqual(x.items[1].ten_hang, 'Nuoc ngot');
  assert.strictEqual(x.items[1].don_vi_tinh, 'Chai');
  assert.strictEqual(x.items[1].so_luong, 20);
  assert.strictEqual(x.items[1].don_gia, 25000);
  assert.strictEqual(x.items[1].thanh_tien, 500000);
  assert.ok(!x.warnings.some(w => w.indexOf('không khớp') >= 0));
});

test('PDF có bảng hàng hóa nhưng dòng không khớp số lượng × đơn giá: không tự đoán, cảnh báo rõ', () => {
  const bad = makeSimplePdf([
    'HOA DON GIA TRI GIA TANG',
    'So hoa don: 000889',
    'Ngay 21 thang 12 nam 2026',
    'STT Ten hang hoa, dich vu Don vi tinh So luong Don gia Thanh tien',
    '1 Banh quy Hop 2 10.000 25.000',
    'Cong tien hang 50.000',
    'Tong cong tien thanh toan 50.000'
  ]).toString('base64');
  const x = ok('invoices.extract', { base64: bad, mimeType: 'application/pdf', fileName: 'le.pdf' });
  assert.strictEqual(x.items.length, 0, 'Không được bịa dòng hàng khi số liệu không khớp');
  assert.ok(x.warnings.some(w => w.indexOf('bảng hàng hóa') >= 0), 'Phải cảnh báo bảng hàng hóa chưa đọc được');
});

test('tổng thành tiền hàng hóa lệch tiền trước thuế: giữ số đã đọc & cảnh báo đối chiếu', () => {
  const l = makeSimplePdf([
    'HOA DON GIA TRI GIA TANG',
    'So hoa don: 000890',
    'Ngay 21 thang 12 nam 2026',
    'STT Ten hang hoa, dich vu Don vi tinh So luong Don gia Thanh tien',
    '1 Ao thun Cai 2 20.000 40.000',
    'Cong tien hang 50.000',
    'Tong cong tien thanh toan 50.000'
  ]).toString('base64');
  const x = ok('invoices.extract', { base64: l, mimeType: 'application/pdf', fileName: 'lech.pdf' });
  assert.strictEqual(x.items.length, 1);
  assert.strictEqual(x.items[0].ten_hang, 'Ao thun');
  assert.strictEqual(x.items[0].thanh_tien, 40000);
  assert.strictEqual(x.fields.tong_tien_truoc_thue, 50000, 'Không tự sửa số tiền đã đọc từ hóa đơn');
  assert.ok(x.warnings.some(w => w.indexOf('không khớp') >= 0), 'Phải cảnh báo lệch tổng: ' + x.warnings.join(' | '));
});

let invItems = null;
test('lưu hóa đơn kèm danh sách hàng hóa vào sheet & đọc lại; sửa danh sách hàng hóa', () => {
  const items = [
    { ten_hang: 'Mì Hảo Hảo tôm chua cay', don_vi_tinh: 'Gói', so_luong: 10, don_gia: 3800, thanh_tien: 38000, thue_suat: '8%' },
    { ten_hang: 'Nước ngọt lon', don_vi_tinh: 'Lon', so_luong: 20, don_gia: 25000, thanh_tien: 500000, thue_suat: '8%' }
  ];
  invItems = ok('invoices.upload', {
    loai: 'DAU_VAO', base64: pdfB64, fileName: 'items.pdf', mimeType: 'application/pdf',
    meta: {
      so_hoa_don: '000901', ky_hieu: 'C26AAA', mau_so: '1/2025', ngay_lap: '2026-12-21',
      ten_nha_cung_cap: 'CONG TY TNHH AN BINH', ma_so_thue_nban: '0312345678',
      tong_tien_truoc_thue: 538000, tien_thue: 43040, tong_tien_thanh_toan: 581040
    },
    items
  });
  assert.strictEqual(invItems.items.length, 2);
  assert.strictEqual(invItems.so_mat_hang, 2);
  assert.strictEqual(invItems.items[1].ten_hang, 'Nước ngọt lon');
  assert.strictEqual(invItems.items[1].so_luong, 20);
  assert.strictEqual(invItems.items[1].don_gia, 25000);
  assert.strictEqual(invItems.ma_phieu_nhap, '');
  const got = ok('invoices.get', { ma_hoa_don_noi_bo: invItems.ma_hoa_don_noi_bo });
  assert.strictEqual(got.items.length, 2);
  assert.strictEqual(got.items[0].thanh_tien, 38000);
  const byItem = ok('invoices.list', { q: 'Nước ngọt lon', pageSize: 20 });
  assert.ok(byItem.items.some(i => i.ma_hoa_don_noi_bo === invItems.ma_hoa_don_noi_bo && i.so_mat_hang === 2 && i.items.length === 2));
  // Lưu thật trên sheet HOA_DON_PDF (cột chi_tiet dạng JSON, cột ma_phieu_nhap)
  const sh = rt.store.data.spreadsheets[sheetId].sheets.filter(s => s.name === 'HOA_DON_PDF')[0];
  const headers = sh.values[0];
  assert.ok(headers.indexOf('chi_tiet') >= 0, 'Thiếu cột chi_tiet trong HOA_DON_PDF');
  assert.ok(headers.indexOf('ma_phieu_nhap') >= 0, 'Thiếu cột ma_phieu_nhap trong HOA_DON_PDF');
  const row = sh.values.filter(r => r[0] === invItems.ma_hoa_don_noi_bo)[0];
  assert.ok(row, 'Phải có dòng hóa đơn trên sheet');
  const savedItems = JSON.parse(row[headers.indexOf('chi_tiet')]);
  assert.strictEqual(savedItems.length, 2);
  assert.strictEqual(savedItems[0].ten_hang, 'Mì Hảo Hảo tôm chua cay');
  // Sửa danh sách hàng hóa
  const upd = ok('invoices.update', {
    ma_hoa_don_noi_bo: invItems.ma_hoa_don_noi_bo,
    items: [{ ten_hang: 'Mì Hảo Hảo tôm chua cay', don_vi_tinh: 'Gói', so_luong: 12, don_gia: 3800 }]
  });
  assert.strictEqual(upd.items.length, 1);
  assert.strictEqual(upd.items[0].so_luong, 12);
  assert.strictEqual(upd.items[0].thanh_tien, 45600, 'Thành tiền thiếu phải tự tính = số lượng × đơn giá');
  ok('invoices.status', { ma_hoa_don_noi_bo: invItems.ma_hoa_don_noi_bo, trang_thai: 'NGUNG', ly_do: 'Hết hạn kiểm thử' });
});

let invPurchase = null;
test('tải hóa đơn đầu vào + tạo phiếu nhập: cộng tồn kho, cập nhật giá nhập, tạo SP mới, ghi công nợ NCC', () => {
  const prodBefore = productRow(spA.ma_sp);
  const nccBefore = supplierRow('NCC001');
  const newName = 'Bánh quy bơ mới từ hóa đơn';
  const items = [
    { ten_hang: prodBefore.ten_sp, don_vi_tinh: 'Chai', so_luong: 12, don_gia: 6200, thanh_tien: 74400 },
    { ten_hang: newName, don_vi_tinh: 'Hộp', so_luong: 5, don_gia: 30000, thanh_tien: 150000 }
  ];
  invPurchase = ok('invoices.upload', {
    loai: 'DAU_VAO', base64: pdfB64, fileName: 'nhap-kho.pdf', mimeType: 'application/pdf',
    meta: {
      so_hoa_don: '000902', ky_hieu: 'C26AAA', mau_so: '1/2025', ngay_lap: '2026-12-21',
      ten_nha_cung_cap: 'Công ty TNHH Thực phẩm An Bình', ma_so_thue_nban: '0312345678',
      tong_tien_truoc_thue: 224400, tien_thue: 0, tong_tien_thanh_toan: 224400
    },
    items, createPurchase: true, da_thanh_toan: 200000
  });
  assert.ok(/^PN/.test(invPurchase.ma_phieu_nhap), 'Hóa đơn phải được liên kết phiếu nhập');
  assert.strictEqual(invPurchase.ma_ncc, 'NCC001', 'Tự khớp NCC theo MST hóa đơn');
  const pn = ok('purchases.get', { ma_phieu: invPurchase.ma_phieu_nhap });
  assert.strictEqual(pn.purchase.ma_ncc, 'NCC001');
  assert.strictEqual(pn.purchase.tong_tien, 224400);
  assert.strictEqual(pn.purchase.da_thanh_toan, 200000);
  assert.strictEqual(pn.purchase.cong_no, 24400);
  assert.strictEqual(pn.items.length, 2);
  // Sản phẩm có sẵn: cộng tồn kho, cập nhật giá nhập gần nhất
  const prodAfter = productRow(spA.ma_sp);
  assert.strictEqual(prodAfter.ton_kho, prodBefore.ton_kho + 12);
  assert.strictEqual(prodAfter.gia_nhap, 6200);
  // Sản phẩm mới: tự tạo, có tồn kho & giá nhập
  const created = ok('products.list', { q: newName, pageSize: 10 }).items.filter(p => p.ten_sp === newName)[0];
  assert.ok(created, 'Sản phẩm mới phải được tạo tự động');
  assert.strictEqual(created.don_vi_tinh, 'Hộp');
  assert.strictEqual(created.ton_kho, 5);
  assert.strictEqual(created.gia_nhap, 30000);
  assert.strictEqual(created.gia_ban, 30000);
  const led = ledgerOf(created.ma_sp);
  assert.ok(led.some(l => l.loai === 'NHAP' && l.so_luong_thay_doi === 5 && l.tham_chieu === invPurchase.ma_phieu_nhap), 'Phải ghi lịch sử kho NHAP');
  // Công nợ nhà cung cấp tăng đúng phần còn thiếu
  assert.strictEqual(supplierRow('NCC001').cong_no, nccBefore.cong_no + 24400);
  // Không tạo phiếu nhập lần 2 cho cùng hóa đơn
  expectError('invoices.update', { ma_hoa_don_noi_bo: invPurchase.ma_hoa_don_noi_bo, createPurchase: true }, 'PURCHASE_EXISTS');
});

test('tạo phiếu nhập bổ sung từ hóa đơn đầu vào đã lưu trước đó (nút trong chi tiết / sửa hóa đơn)', () => {
  const saved = ok('invoices.upload', {
    loai: 'DAU_VAO', base64: pdfB64, fileName: 'luu-truoc.pdf', mimeType: 'application/pdf',
    meta: {
      so_hoa_don: '000905', ky_hieu: 'C26AAA', mau_so: '1/2025', ngay_lap: '2026-12-21',
      ten_nha_cung_cap: 'Công ty TNHH Thực phẩm An Bình', ma_so_thue_nban: '0312345678', ma_ncc: 'NCC001',
      tong_tien_truoc_thue: 6300, tien_thue: 0, tong_tien_thanh_toan: 6300
    },
    items: [{ ten_hang: productRow(spA.ma_sp).ten_sp, don_vi_tinh: 'Chai', so_luong: 1, don_gia: 6300 }]
  });
  assert.strictEqual(saved.ma_phieu_nhap, '');
  const before = productRow(spA.ma_sp);
  const upd = ok('invoices.update', { ma_hoa_don_noi_bo: saved.ma_hoa_don_noi_bo, createPurchase: true });
  assert.ok(/^PN/.test(upd.ma_phieu_nhap));
  const after = productRow(spA.ma_sp);
  assert.strictEqual(after.ton_kho, before.ton_kho + 1);
  assert.strictEqual(after.gia_nhap, 6300);
  const pn = ok('purchases.get', { ma_phieu: upd.ma_phieu_nhap });
  assert.strictEqual(pn.purchase.tong_tien, 6300);
  assert.strictEqual(pn.purchase.cong_no, 0, 'Mặc định trả đủ nên không tăng công nợ');
});

test('chặn tạo phiếu nhập sai: hóa đơn đầu ra, thiếu hàng hóa, số lượng không nguyên', () => {
  expectError('invoices.upload', {
    loai: 'DAU_RA', base64: pdfB64, fileName: 'ra.pdf', mimeType: 'application/pdf',
    meta: { so_hoa_don: 'RA9002', ky_hieu: 'C26AAA', mau_so: '1/2025', ngay_lap: '2026-12-21', tong_tien_thanh_toan: 100000 },
    items: [{ ten_hang: 'Dịch vụ', so_luong: 1, don_gia: 100000 }], createPurchase: true
  }, 'VALIDATION');
  expectError('invoices.upload', {
    loai: 'DAU_VAO', base64: pdfB64, fileName: 'rong.pdf', mimeType: 'application/pdf',
    meta: { so_hoa_don: '000903', ky_hieu: 'C26AAA', mau_so: '1/2025', ngay_lap: '2026-12-21', tong_tien_thanh_toan: 100000 },
    items: [], createPurchase: true
  }, 'VALIDATION');
  expectError('invoices.upload', {
    loai: 'DAU_VAO', base64: pdfB64, fileName: 'le.pdf', mimeType: 'application/pdf',
    meta: { so_hoa_don: '000904', ky_hieu: 'C26AAA', mau_so: '1/2025', ngay_lap: '2026-12-21', tong_tien_thanh_toan: 100000 },
    items: [{ ten_hang: 'Kẹo', so_luong: 2.5, don_gia: 40000 }], createPurchase: true
  }, 'VALIDATION');
  assert.ok(!ok('invoices.list', { q: '000903', pageSize: 10 }).items.length, 'Không được tạo hóa đơn rác khi lỗi');
  assert.ok(!ok('invoices.list', { q: '000904', pageSize: 10 }).items.length, 'Không được tạo hóa đơn rác khi lỗi');
});

/* ================================================================== */
group('7c. Gộp sản phẩm trùng / gần trùng tên & tự động cộng tồn kho');
/* ================================================================== */

function findProductExact(name) {
  const list = ok('products.list', { q: name, pageSize: 200, includeHidden: 1 }).items;
  return list.filter(p => p.ten_sp === name)[0];
}

let teaBase = null;
test('thêm sản phẩm thủ công trùng / gần trùng tên: cộng dồn vào tồn kho sản phẩm có sẵn', () => {
  teaBase = findProductExact('Trà xanh Không Độ 455ml');
  assert.ok(teaBase, 'Cần sản phẩm mẫu Trà xanh Không Độ 455ml');
  const totalBefore = ok('products.list', { pageSize: 200, includeHidden: 1 }).total;
  const stockBefore = teaBase.ton_kho;
  const ledgerBefore = ledgerOf(teaBase.ma_sp).length;
  const m = ok('products.findMatch', { ten_sp: 'TRÀ XANH KHÔNG ĐỘ CHANH CHAI 455ML' });
  assert.strictEqual(m.found, true);
  assert.strictEqual(m.product.ma_sp, teaBase.ma_sp);
  assert.ok(m.score >= 80, 'Điểm khớp phải >= 80%: ' + m.score);

  const merged = ok('products.save', {
    ten_sp: 'TRÀ XANH KHÔNG ĐỘ CHANH CHAI 455ML', ma_danh_muc: 'DM01', don_vi_tinh: 'Chai',
    gia_nhap: 6800, gia_ban: 12000, ton_kho: 6, ton_toi_thieu: 5
  });
  assert.strictEqual(merged.merged, true, 'Phải gộp vào sản phẩm đã có');
  assert.strictEqual(merged.ma_sp, teaBase.ma_sp);
  assert.strictEqual(merged.added_stock, 6);
  assert.strictEqual(merged.stock_before, stockBefore);
  assert.strictEqual(merged.ton_kho, stockBefore + 6);
  assert.strictEqual(merged.gia_nhap, 6800, 'Cập nhật giá nhập gần nhất');
  assert.strictEqual(merged.gia_ban, teaBase.gia_ban, 'Giữ nguyên giá bán hiện tại');
  assert.strictEqual(ok('products.list', { pageSize: 200, includeHidden: 1 }).total, totalBefore, 'Không tạo thêm sản phẩm trùng');
  const led = ledgerOf(teaBase.ma_sp);
  assert.strictEqual(led.length, ledgerBefore + 1);
  assert.ok(led.some(l => l.loai === 'NHAP' && l.so_luong_thay_doi === 6 && /Cộng dồn/.test(l.ly_do)));

  // Khác dung tích / quy cách đóng gói => KHÔNG gộp
  const other = ok('products.save', {
    ten_sp: 'Trà xanh Không Độ chanh chai 330ml', don_vi_tinh: 'Chai',
    gia_nhap: 6000, gia_ban: 9000, ton_kho: 2
  });
  assert.strictEqual(other.merged, false);
  assert.notStrictEqual(other.ma_sp, teaBase.ma_sp);
  ok('products.delete', { ma_sp: other.ma_sp });

  const otherPack = ok('products.save', {
    ten_sp: 'Trà xanh Không Độ chanh lon 455ml', don_vi_tinh: 'Lon',
    gia_nhap: 6000, gia_ban: 9000, ton_kho: 1
  });
  assert.strictEqual(otherPack.merged, false, 'Lon và chai không được tự gộp');
  ok('products.delete', { ma_sp: otherPack.ma_sp });

  // Người dùng có thể buộc tạo sản phẩm mới riêng dù tên giống
  const forced = ok('products.save', {
    ten_sp: 'Trà xanh Không Độ 455ml', don_vi_tinh: 'Chai',
    gia_nhap: 6000, gia_ban: 9000, ton_kho: 1, tao_moi_rieng: true
  });
  assert.strictEqual(forced.merged, false);
  assert.notStrictEqual(forced.ma_sp, teaBase.ma_sp);
  ok('products.delete', { ma_sp: forced.ma_sp });
  // Dọn dòng tồn của sản phẩm vừa xóa để không ảnh hưởng báo cáo sau
  teaBase = findProductExact('Trà xanh Không Độ 455ml');
});

let invFuzzy = null;
test('hóa đơn có nhiều dòng gần trùng tên: gộp dòng & cộng dồn vào sản phẩm có sẵn', () => {
  const stockBefore = findProductExact('Trà xanh Không Độ 455ml').ton_kho;
  invFuzzy = ok('invoices.upload', {
    loai: 'DAU_VAO', base64: pdfB64, fileName: 'gop-dong.pdf', mimeType: 'application/pdf',
    meta: {
      so_hoa_don: '000906', ky_hieu: 'C26AAA', mau_so: '1/2025', ngay_lap: '2026-12-21',
      ten_nha_cung_cap: 'Công ty TNHH Thực phẩm An Bình', ma_so_thue_nban: '0312345678', ma_ncc: 'NCC001',
      tong_tien_truoc_thue: 43000, tien_thue: 0, tong_tien_thanh_toan: 43000
    },
    items: [
      { ten_hang: 'TRÀ XANH KHÔNG ĐỘ CHANH CHAI 455ML', don_vi_tinh: 'Chai', so_luong: 4, don_gia: 6000 },
      { ten_hang: 'Trà xanh Không Độ 455ml', don_vi_tinh: 'Chai', so_luong: 2, don_gia: 6500 },
      { ten_hang: 'Trà xanh Không Độ chanh chai 455ml', don_vi_tinh: 'Chai', so_luong: 1, don_gia: 6000 }
    ],
    createPurchase: true
  });
  assert.ok(/^PN/.test(invFuzzy.ma_phieu_nhap));
  assert.ok(invFuzzy.stock_summary, 'Phải trả về tóm tắt cập nhật kho');
  assert.strictEqual(invFuzzy.stock_summary.action, 'CREATE');
  assert.strictEqual(invFuzzy.stock_summary.items, 1, '3 dòng cùng 1 sản phẩm phải gộp thành 1 dòng nhập');
  assert.strictEqual(invFuzzy.stock_summary.merged, true);
  assert.strictEqual(invFuzzy.stock_summary.created, 0);
  const pn = ok('purchases.get', { ma_phieu: invFuzzy.ma_phieu_nhap });
  assert.strictEqual(pn.items.length, 1);
  assert.strictEqual(pn.items[0].ma_sp, findProductExact('Trà xanh Không Độ 455ml').ma_sp);
  assert.strictEqual(pn.items[0].so_luong, 7);
  assert.strictEqual(pn.items[0].don_gia, 6143, 'Đơn giá bình quân gia quyền');
  assert.ok(Math.abs(pn.items[0].thanh_tien - 43000) <= 7, 'Thành tiền gộp dòng chỉ lệch do làm tròn đơn giá');
  assert.ok(Math.abs(pn.purchase.tong_tien - 43000) <= 7);
  assert.strictEqual(findProductExact('Trà xanh Không Độ 455ml').ton_kho, stockBefore + 7);
  assert.strictEqual(findProductExact('Trà xanh Không Độ 455ml').gia_nhap, 6143);
});

test('hóa đơn có 2 dòng sản phẩm mới gần trùng tên: chỉ tạo 1 sản phẩm & gộp số lượng', () => {
  const inv = ok('invoices.upload', {
    loai: 'DAU_VAO', base64: pdfB64, fileName: 'sp-moi-gop.pdf', mimeType: 'application/pdf',
    meta: {
      so_hoa_don: '000907', ky_hieu: 'C26AAA', mau_so: '1/2025', ngay_lap: '2026-12-21',
      ten_nha_cung_cap: 'Công ty TNHH Thực phẩm An Bình', ma_so_thue_nban: '0312345678',
      tong_tien_truoc_thue: 75000, tien_thue: 0, tong_tien_thanh_toan: 75000
    },
    items: [
      { ten_hang: 'Bánh bông lan cuộn matcha 200g', don_vi_tinh: 'Hộp', so_luong: 2, don_gia: 15000 },
      { ten_hang: 'BANH BONG LAN CUON MATCHA 200 G', don_vi_tinh: 'Hộp', so_luong: 3, don_gia: 15000 }
    ],
    createPurchase: true
  });
  assert.strictEqual(inv.stock_summary.items, 1);
  assert.strictEqual(inv.stock_summary.created, 1, 'Chỉ tạo 1 sản phẩm mới');
  assert.strictEqual(inv.stock_summary.merged, true);
  const found = ok('products.list', { q: 'bông lan cuộn matcha', pageSize: 50, includeHidden: 1 }).items.filter(p => /matcha 200\s*g/i.test(p.ten_sp));
  assert.strictEqual(found.length, 1);
  assert.strictEqual(found[0].ton_kho, 5);
  assert.strictEqual(found[0].gia_nhap, 15000);
  assert.strictEqual(found[0].gia_ban, 15000, 'Sản phẩm mới từ hóa đơn tạm đặt giá bán = giá nhập');
  const pn = ok('purchases.get', { ma_phieu: inv.ma_phieu_nhap });
  assert.strictEqual(pn.items.length, 1);
  assert.strictEqual(pn.items[0].so_luong, 5);
  assert.strictEqual(pn.purchase.tong_tien, 75000);
});

let invManualAdd = null;
test('sửa hóa đơn: tự thêm dòng hàng hóa tay (tên, SL, đơn giá, thành tiền) và tự động cập nhật kho', () => {
  const tea = findProductExact('Trà xanh Không Độ 455ml');
  invManualAdd = ok('invoices.upload', {
    loai: 'DAU_VAO', base64: pdfB64, fileName: 'them-tay.pdf', mimeType: 'application/pdf',
    meta: {
      so_hoa_don: '000908', ky_hieu: 'C26AAA', mau_so: '1/2025', ngay_lap: '2026-12-21',
      ten_nha_cung_cap: 'Công ty TNHH Thực phẩm An Bình', ma_so_thue_nban: '0312345678', ma_ncc: 'NCC001',
      tong_tien_truoc_thue: 6000, tien_thue: 0, tong_tien_thanh_toan: 6000
    },
    items: [{ ten_hang: tea.ten_sp, don_vi_tinh: 'Chai', so_luong: 1, don_gia: 6000 }]
  });
  assert.strictEqual(invManualAdd.ma_phieu_nhap, '');
  const teaBefore = findProductExact('Trà xanh Không Độ 455ml');
  const upd = ok('invoices.update', {
    ma_hoa_don_noi_bo: invManualAdd.ma_hoa_don_noi_bo,
    tong_tien_truoc_thue: 18000, tien_thue: 0, tong_tien_thanh_toan: 18000,
    items: [
      { ten_hang: tea.ten_sp, don_vi_tinh: 'Chai', so_luong: 2, don_gia: 6000, thanh_tien: 12000 },
      { ten_hang: 'Nước mát thử nghiệm 123ml', don_vi_tinh: 'Chai', so_luong: 3, don_gia: 2000, thanh_tien: 6000 }
    ],
    createPurchase: true
  });
  assert.ok(/^PN/.test(upd.ma_phieu_nhap), 'Lưu hóa đơn phải tự tạo phiếu nhập & cộng kho');
  assert.strictEqual(upd.items.length, 2);
  assert.strictEqual(upd.items[1].thanh_tien, 6000);
  assert.strictEqual(upd.stock_summary.action, 'CREATE');
  assert.strictEqual(upd.stock_summary.items, 2);
  assert.strictEqual(upd.stock_summary.created, 1);
  assert.strictEqual(findProductExact('Trà xanh Không Độ 455ml').ton_kho, teaBefore.ton_kho + 2);
  const newProd = findProductExact('Nước mát thử nghiệm 123ml');
  assert.ok(newProd);
  assert.strictEqual(newProd.ton_kho, 3);
  assert.strictEqual(newProd.gia_nhap, 2000);
});

test('sửa dòng hàng hóa trên hóa đơn đã nhập kho: tự đồng bộ phiếu nhập, tồn kho & công nợ NCC', () => {
  const tea = findProductExact('Trà xanh Không Độ 455ml');
  const teaBefore = tea.ton_kho;
  const debtBefore = supplierRow('NCC001').cong_no;
  const maPhieu = invFuzzy.ma_phieu_nhap;
  const upd = ok('invoices.update', {
    ma_hoa_don_noi_bo: invFuzzy.ma_hoa_don_noi_bo,
    tong_tien_truoc_thue: 75800, tien_thue: 0, tong_tien_thanh_toan: 75800,
    items: [
      { ten_hang: 'Trà xanh Không Độ 455ml', don_vi_tinh: 'Chai', so_luong: 9, don_gia: 6200 },
      { ten_hang: 'Kẹo dẻo thử nghiệm 456g', don_vi_tinh: 'Gói', so_luong: 2, don_gia: 10000 }
    ],
    syncPurchase: true
  });
  assert.strictEqual(upd.ma_phieu_nhap, maPhieu, 'Phải cập nhật đúng phiếu nhập cũ, không tạo phiếu mới');
  assert.ok(upd.stock_summary);
  assert.strictEqual(upd.stock_summary.action, 'SYNC');
  assert.strictEqual(upd.stock_summary.created, 1);
  assert.strictEqual(upd.stock_summary.items, 2);
  assert.strictEqual(upd.stock_summary.total, 75800);
  const pn = ok('purchases.get', { ma_phieu: maPhieu });
  assert.strictEqual(pn.items.length, 2);
  const teaLine = pn.items.filter(it => it.ma_sp === tea.ma_sp)[0];
  assert.strictEqual(teaLine.so_luong, 9);
  assert.strictEqual(pn.purchase.tong_tien, 75800);
  const oldPaid = 43001; // tổng phiếu cũ sau khi làm tròn đơn giá bình quân
  assert.strictEqual(pn.purchase.cong_no, 75800 - oldPaid, 'Phần chênh chưa trả được cộng vào công nợ NCC');
  assert.strictEqual(supplierRow('NCC001').cong_no, debtBefore + (75800 - oldPaid));
  // Tồn kho thực tế: trước đó +9 (thay cho 7 cũ) => tăng ròng 2
  assert.strictEqual(findProductExact('Trà xanh Không Độ 455ml').ton_kho, teaBefore + 2);
  const candy = findProductExact('Kẹo dẻo thử nghiệm 456g');
  assert.ok(candy);
  assert.strictEqual(candy.ton_kho, 2);
  // Gọi createPurchase lần nữa vẫn bị chặn
  expectError('invoices.update', { ma_hoa_don_noi_bo: invFuzzy.ma_hoa_don_noi_bo, createPurchase: true }, 'PURCHASE_EXISTS');
});

/* ================================================================== */
group('7d. Tự bỏ qua phí giao hàng / hàng tặng & xóa dòng hàng hóa');
/* ================================================================== */

let invSkip = null;
test('hóa đơn tự động không nhập kho phí giao hàng, hàng tặng, chiết khấu, đơn giá 0đ', () => {
  const tea = findProductExact('Trà xanh Không Độ 455ml');
  const teaStockBefore = tea.ton_kho;
  const prodCountBefore = ok('products.list', { pageSize: 200, includeHidden: 1 }).total;
  invSkip = ok('invoices.upload', {
    loai: 'DAU_VAO', base64: pdfB64, fileName: 'bo-qua-phi-hang-tang.pdf', mimeType: 'application/pdf',
    meta: {
      so_hoa_don: '000909', ky_hieu: 'C26AAA', mau_so: '1/2025', ngay_lap: '2026-12-21',
      ten_nha_cung_cap: 'Công ty TNHH Thực phẩm An Bình', ma_so_thue_nban: '0312345678', ma_ncc: 'NCC001',
      tong_tien_truoc_thue: 65000, tien_thue: 0, tong_tien_thanh_toan: 65000
    },
    items: [
      { ten_hang: 'Trà xanh Không Độ 455ml', don_vi_tinh: 'Chai', so_luong: 2, don_gia: 7000, thanh_tien: 14000 },
      { ten_hang: 'Phí giao hàng Khung (30p)', don_vi_tinh: 'Lần', so_luong: 1, don_gia: 15000, thanh_tien: 15000 },
      { ten_hang: 'Hàng tặng kèm', don_vi_tinh: 'Chai', so_luong: 1, don_gia: 0, thanh_tien: 0 },
      { ten_hang: 'Chiết khấu thương mại', don_vi_tinh: '', so_luong: 1, don_gia: 10000, thanh_tien: 10000 },
      { ten_hang: 'Quà tặng khách hàng', don_vi_tinh: 'Phần', so_luong: 1, don_gia: 0, thanh_tien: 0 },
      { ten_hang: 'Phi lê gà thử nghiệm 500g', don_vi_tinh: 'Gói', so_luong: 1, don_gia: 41000, thanh_tien: 41000 },
      { ten_hang: 'Nước tăng lực thử nghiệm 250ml', don_vi_tinh: 'Lon', so_luong: 1, don_gia: 10000, thanh_tien: 10000 }
    ],
    createPurchase: true
  });
  assert.ok(/^PN/.test(invSkip.ma_phieu_nhap));
  assert.ok(invSkip.stock_summary, 'Phải trả về tóm tắt cập nhật kho');
  assert.strictEqual(invSkip.stock_summary.items, 3, 'Chỉ 3 món hàng hóa thật được nhập kho');
  assert.strictEqual(invSkip.stock_summary.skipped_count, 4);
  assert.strictEqual(invSkip.stock_summary.skipped.map(s => s.reason).join(','), 'FEE,GIFT,DISCOUNT,GIFT');
  assert.strictEqual(invSkip.stock_summary.created, 2, 'Chỉ tạo 2 sản phẩm mới: phi lê gà + nước tăng lực');
  // Hóa đơn vẫn giữ lại đủ các dòng để đối chiếu với file gốc
  assert.strictEqual(invSkip.items.length, 7);
  const pn = ok('purchases.get', { ma_phieu: invSkip.ma_phieu_nhap });
  assert.strictEqual(pn.items.length, 3);
  const names = pn.items.map(i => i.ten_sp);
  assert.ok(names.indexOf('Trà xanh Không Độ 455ml') >= 0);
  assert.ok(names.indexOf('Phi lê gà thử nghiệm 500g') >= 0, 'Phi lê gà là hàng hóa, không bị nhầm là phí');
  assert.ok(names.indexOf('Nước tăng lực thử nghiệm 250ml') >= 0, 'Tăng lực không bị nhầm là hàng tặng');
  ['Phí giao hàng Khung (30p)', 'Hàng tặng kèm', 'Chiết khấu thương mại', 'Quà tặng khách hàng'].forEach(n => {
    assert.strictEqual(names.indexOf(n), -1, 'Không được nhập kho: ' + n);
    assert.ok(!findProductExact(n), 'Không được tạo sản phẩm cho: ' + n);
  });
  assert.strictEqual(findProductExact('Trà xanh Không Độ 455ml').ton_kho, teaStockBefore + 2);
  assert.strictEqual(findProductExact('Phi lê gà thử nghiệm 500g').ton_kho, 1);
  assert.strictEqual(findProductExact('Nước tăng lực thử nghiệm 250ml').ton_kho, 1);
  assert.strictEqual(ok('products.list', { pageSize: 200, includeHidden: 1 }).total, prodCountBefore + 2);
  assert.ok(Math.abs(pn.purchase.tong_tien - 65000) <= 1, 'Phiếu nhập chỉ tính 3 món hàng hóa: 14000 + 41000 + 10000');
});

test('xóa dòng phí / hàng tặng trên hóa đơn đã nhập kho: không làm thay đổi tồn kho', () => {
  const tea = findProductExact('Trà xanh Không Độ 455ml');
  const stockBefore = tea.ton_kho;
  const ledgerBefore = ledgerOf(tea.ma_sp).length;
  const keep = invSkip.items.filter(it => ['Trà xanh Không Độ 455ml', 'Phi lê gà thử nghiệm 500g', 'Nước tăng lực thử nghiệm 250ml'].indexOf(it.ten_hang) >= 0);
  assert.strictEqual(keep.length, 3);
  const upd = ok('invoices.update', { ma_hoa_don_noi_bo: invSkip.ma_hoa_don_noi_bo, items: keep, syncPurchase: true });
  assert.ok(upd.stock_summary);
  assert.strictEqual(upd.stock_summary.ma_phieu, invSkip.ma_phieu_nhap);
  assert.strictEqual(upd.stock_summary.total, 65000);
  assert.strictEqual(upd.stock_summary.unchanged, true, 'Hàng hóa nhập kho không đổi nên không ghi lại tồn kho');
  assert.strictEqual(upd.items.length, 3);
  assert.strictEqual(findProductExact('Trà xanh Không Độ 455ml').ton_kho, stockBefore);
  assert.strictEqual(ledgerOf(tea.ma_sp).length, ledgerBefore, 'Không phát sinh dòng lịch sử kho thừa');
  assert.strictEqual(ok('purchases.get', { ma_phieu: invSkip.ma_phieu_nhap }).items.length, 3);

  // Còn toàn dòng phí / hàng tặng hoặc xóa hết: không cho đồng bộ vì phiếu nhập sẽ rỗng
  const onlyFee = invSkip.items.filter(it => ['Phí giao hàng Khung (30p)', 'Hàng tặng kèm'].indexOf(it.ten_hang) >= 0);
  const errFee = expectError('invoices.update', { ma_hoa_don_noi_bo: invSkip.ma_hoa_don_noi_bo, items: onlyFee, syncPurchase: true }, 'VALIDATION');
  assert.ok(/Không có mặt hàng nào phù hợp/.test(errFee.message), errFee.message);
  expectError('invoices.update', { ma_hoa_don_noi_bo: invSkip.ma_hoa_don_noi_bo, items: [], syncPurchase: true }, 'VALIDATION');
  // Không có thay đổi dở dang sau các lần lỗi
  assert.strictEqual(ok('invoices.get', { ma_hoa_don_noi_bo: invSkip.ma_hoa_don_noi_bo }).items.length, 3);
});

test('xóa 1 dòng hàng hóa trên hóa đơn đã nhập kho: tự đồng bộ phiếu nhập, tồn kho & công nợ', () => {
  const tea = findProductExact('Trà xanh Không Độ 455ml');
  const stockTeaBefore = tea.ton_kho;
  const energyStockBefore = findProductExact('Nước tăng lực thử nghiệm 250ml').ton_kho;
  const debtBefore = supplierRow('NCC001').cong_no;
  const current = ok('invoices.get', { ma_hoa_don_noi_bo: invSkip.ma_hoa_don_noi_bo });
  const keep = current.items.filter(it => it.ten_hang !== 'Nước tăng lực thử nghiệm 250ml');
  assert.strictEqual(keep.length, 2);
  const upd = ok('invoices.update', { ma_hoa_don_noi_bo: invSkip.ma_hoa_don_noi_bo, items: keep, syncPurchase: true });
  assert.strictEqual(upd.stock_summary.action, 'SYNC');
  assert.strictEqual(upd.stock_summary.items, 2);
  assert.strictEqual(upd.stock_summary.total, 55000);
  const pn = ok('purchases.get', { ma_phieu: invSkip.ma_phieu_nhap });
  assert.strictEqual(pn.items.length, 2);
  assert.strictEqual(pn.purchase.tong_tien, 55000);
  assert.strictEqual(pn.purchase.da_thanh_toan, 55000);
  assert.strictEqual(pn.purchase.cong_no, 0);
  assert.strictEqual(findProductExact('Trà xanh Không Độ 455ml').ton_kho, stockTeaBefore);
  assert.strictEqual(findProductExact('Phi lê gà thử nghiệm 500g').ton_kho, 1);
  assert.strictEqual(energyStockBefore, 1);
  assert.strictEqual(findProductExact('Nước tăng lực thử nghiệm 250ml').ton_kho, 0, 'Tồn kho sản phẩm bị xóa dòng phải hoàn ngược');
  assert.strictEqual(supplierRow('NCC001').cong_no, debtBefore, 'Phiếu đã trả đủ và vẫn trả đủ sau khi giảm giá trị');
});

test('hóa đơn chỉ có phí / hàng tặng: không tự tạo phiếu nhập rỗng; xóa hết dòng & thêm lại hàng hóa', () => {
  const beforeCount = ok('invoices.list', { pageSize: 500 }).total;
  const meta = {
    so_hoa_don: '000910', ky_hieu: 'C26AAA', mau_so: '1/2025', ngay_lap: '2026-12-21',
    ten_nha_cung_cap: 'Công ty TNHH Thực phẩm An Bình', ma_so_thue_nban: '0312345678', ma_ncc: 'NCC001',
    tong_tien_truoc_thue: 20000, tien_thue: 0, tong_tien_thanh_toan: 20000
  };
  const feeItems = [
    { ten_hang: 'Phí vận chuyển', don_vi_tinh: 'Lần', so_luong: 1, don_gia: 15000, thanh_tien: 15000 },
    { ten_hang: 'Hàng tặng', don_vi_tinh: 'Phần', so_luong: 1, don_gia: 0, thanh_tien: 0 }
  ];
  const err = expectError('invoices.upload', {
    loai: 'DAU_VAO', base64: pdfB64, fileName: 'chi-phi.pdf', mimeType: 'application/pdf', meta, items: feeItems, createPurchase: true
  }, 'VALIDATION');
  assert.ok(/Không có mặt hàng nào phù hợp/.test(err.message), err.message);
  assert.strictEqual(ok('invoices.list', { pageSize: 500 }).total, beforeCount, 'Lỗi không được để lại hóa đơn rác');

  // Lưu hóa đơn chỉ có phí / hàng tặng (không nhập kho)
  const inv = ok('invoices.upload', {
    loai: 'DAU_VAO', base64: pdfB64, fileName: 'chi-phi.pdf', mimeType: 'application/pdf', meta, items: feeItems
  });
  assert.strictEqual(inv.ma_phieu_nhap, '');
  assert.strictEqual(inv.items.length, 2);

  // Xóa hết hàng hóa trên hóa đơn chưa nhập kho (không kèm syncPurchase) => chỉ lưu metadata, không tạo phiếu nhập
  const cleared = ok('invoices.update', { ma_hoa_don_noi_bo: inv.ma_hoa_don_noi_bo, items: [] });
  assert.strictEqual(cleared.items.length, 0);
  assert.strictEqual(cleared.ma_phieu_nhap, '');

  // Thêm lại phí + hàng hóa thật rồi tạo phiếu nhập: chỉ hàng hóa thật vào kho
  const candyStockBefore = (findProductExact('Kẹo dẻo thử nghiệm 456g') || { ton_kho: 0 }).ton_kho;
  const upd = ok('invoices.update', {
    ma_hoa_don_noi_bo: inv.ma_hoa_don_noi_bo,
    items: [
      { ten_hang: 'Phí vận chuyển', don_vi_tinh: 'Lần', so_luong: 1, don_gia: 15000, thanh_tien: 15000 },
      { ten_hang: 'Kẹo dẻo thử nghiệm 456g', don_vi_tinh: 'Gói', so_luong: 2, don_gia: 5000 }
    ],
    createPurchase: true
  });
  assert.ok(/^PN/.test(upd.ma_phieu_nhap));
  assert.strictEqual(upd.stock_summary.items, 1);
  assert.strictEqual(upd.stock_summary.skipped_count, 1);
  assert.strictEqual(upd.stock_summary.skipped[0].ten_hang, 'Phí vận chuyển');
  assert.strictEqual(findProductExact('Kẹo dẻo thử nghiệm 456g').ton_kho, candyStockBefore + 2);
  const pn = ok('purchases.get', { ma_phieu: upd.ma_phieu_nhap });
  assert.strictEqual(pn.items.length, 1);
  assert.strictEqual(pn.items[0].ten_sp, 'Kẹo dẻo thử nghiệm 456g');
});

/* ================================================================== */
group('7e. Tự động đọc hóa đơn PDF thực tế & tự phát hiện trùng');
/* ================================================================== */

const OCR_REAL_TEXT = fs.readFileSync(path.join(__dirname, 'fixtures/ocr-bach-hoa-xanh.txt'), 'utf8');
const ocrRealPdfB64 = makeSimplePdf(OCR_REAL_TEXT.split(/\r?\n/)).toString('base64');
let invRealOcr = null;

test('đọc tự động PDF thực tế: đủ trường, tổng tiền & bảng hàng hóa chia cột', () => {
  const x = ok('invoices.extract', { base64: ocrRealPdfB64, mimeType: 'application/pdf', fileName: 'HDDT-bach-hoa-xanh.pdf' });
  assert.strictEqual(x.source, 'PDF_TEXT');
  assert.strictEqual(x.fields.so_hoa_don, '32293341');
  assert.strictEqual(x.fields.ky_hieu, '1K26TAC', 'Không được cắt mất chữ số đầu của ký hiệu');
  assert.strictEqual(x.fields.ngay_lap, '2026-12-22');
  assert.strictEqual(x.fields.ma_so_thue_nban, '0310471746');
  assert.strictEqual(normText(x.fields.ten_nha_cung_cap), 'cong ty co phan thuong mai bach hoa xanh');
  assert.strictEqual(x.fields.tong_tien_truoc_thue, 94909);
  assert.strictEqual(x.fields.tien_thue, 9491);
  assert.strictEqual(x.fields.tong_tien_thanh_toan, 104400);
  assert.strictEqual(x.missing.length, 0, 'Không được thiếu trường: ' + x.missing.join(', '));
  assert.strictEqual(x.confidence, 100);
  assert.strictEqual(x.items.length, 2, 'Phải đọc được 2 dòng hàng hóa');
  assert.strictEqual(normText(x.items[0].ten_hang), 'phi giao hang khung (30p)');
  assert.strictEqual(normText(x.items[0].don_vi_tinh), 'lan');
  assert.strictEqual(x.items[0].so_luong, 1);
  assert.strictEqual(x.items[0].don_gia, 0);
  assert.strictEqual(x.items[0].thanh_tien, 0);
  assert.strictEqual(x.items[0].thue_suat, 'KCT');
  assert.strictEqual(normText(x.items[1].ten_hang), 'tra xanh khong do chanh chai 455ml');
  assert.strictEqual(normText(x.items[1].don_vi_tinh), 'chai');
  assert.strictEqual(x.items[1].so_luong, 18);
  assert.strictEqual(x.items[1].don_gia, 5273);
  assert.strictEqual(x.items[1].thanh_tien, 94909);
  assert.strictEqual(x.items[1].thue_suat, '10%');
});

test('tự phát hiện trùng hóa đơn từ dữ liệu đọc tự động (không phân biệt hoa/thường, khoảng trắng)', () => {
  const x = ok('invoices.extract', { base64: ocrRealPdfB64, mimeType: 'application/pdf', fileName: 'HDDT-bach-hoa-xanh.pdf' });
  const meta = Object.assign({}, x.fields, { ghi_chu: 'Hóa đơn Bách Hóa Xanh 22/12/2026' });
  invRealOcr = ok('invoices.upload', {
    loai: 'DAU_VAO', base64: ocrRealPdfB64, fileName: 'HDDT-bach-hoa-xanh.pdf', mimeType: 'application/pdf',
    meta: meta, items: x.items, nguonTrichXuat: x.source, do_tin_cay: x.confidence
  });
  assert.ok(/^HDPDF/.test(invRealOcr.ma_hoa_don_noi_bo));
  assert.strictEqual(invRealOcr.ma_phieu_nhap, '', 'Không tạo phiếu nhập khi không yêu cầu');
  assert.strictEqual(invRealOcr.items.length, 2);

  // Dùng đúng dữ liệu vừa đọc tự động để kiểm tra trùng (như UI làm ngay sau khi đọc PDF)
  const dup = ok('invoices.checkDuplicate', { loai: 'DAU_VAO', so_hoa_don: x.fields.so_hoa_don, ky_hieu: x.fields.ky_hieu, mau_so: x.fields.mau_so || '' });
  assert.strictEqual(dup.duplicate, true);
  assert.strictEqual(dup.invoice.ma_hoa_don_noi_bo, invRealOcr.ma_hoa_don_noi_bo);

  // Khác hoa/thường hoặc có khoảng trắng trong ký hiệu vẫn nhận là trùng
  const dupNorm = ok('invoices.checkDuplicate', { loai: 'DAU_VAO', so_hoa_don: ' 32293341 ', ky_hieu: '1k26 tac' });
  assert.strictEqual(dupNorm.duplicate, true);
  assert.strictEqual(dupNorm.invoice.ma_hoa_don_noi_bo, invRealOcr.ma_hoa_don_noi_bo);

  // Khác ký hiệu / khác loại thì không báo trùng
  assert.strictEqual(ok('invoices.checkDuplicate', { loai: 'DAU_VAO', so_hoa_don: '32293341', ky_hieu: '2K26TAC' }).duplicate, false);
  assert.strictEqual(ok('invoices.checkDuplicate', { loai: 'DAU_RA', so_hoa_don: '32293341', ky_hieu: '1K26TAC' }).duplicate, false);

  // Lưu trùng bị chặn kèm chi tiết hóa đơn đã có
  const err = expectError('invoices.upload', {
    loai: 'DAU_VAO', base64: ocrRealPdfB64, fileName: 'trung.pdf', mimeType: 'application/pdf',
    meta: Object.assign({}, meta, { ky_hieu: '1k26 tac' })
  }, 'DUPLICATE_INVOICE');
  assert.ok(err.details && err.details.existing);
  assert.strictEqual(err.details.existing.ma_hoa_don_noi_bo, invRealOcr.ma_hoa_don_noi_bo);
});

test('lưu hóa đơn trùng: chỉ quản trị viên được xác nhận lưu riêng, không ghi đè file cũ', () => {
  const meta = Object.assign({}, invRealOcr, {
    mau_so: '', ky_hieu: '1K26TAC', so_hoa_don: '32293341', ngay_lap: '2026-12-22',
    ten_nha_cung_cap: invRealOcr.ten_nha_cung_cap, ma_so_thue_nban: invRealOcr.ma_so_thue_nban
  });
  // Nhân viên không được vượt qua kiểm tra trùng dù gửi allowDuplicate
  asStaff();
  expectError('invoices.upload', {
    loai: 'DAU_VAO', base64: ocrRealPdfB64, fileName: 'trung-nv.pdf', mimeType: 'application/pdf',
    allowDuplicate: true, meta: meta
  }, 'FORBIDDEN_ADMIN');
  asAdmin();
  const saved = ok('invoices.upload', {
    loai: 'DAU_VAO', base64: ocrRealPdfB64, fileName: 'ban-dieu-chinh.pdf', mimeType: 'application/pdf',
    allowDuplicate: true, meta: Object.assign({}, meta, { ghi_chu: 'Bản điều chỉnh thử nghiệm' })
  });
  assert.notStrictEqual(saved.ma_hoa_don_noi_bo, invRealOcr.ma_hoa_don_noi_bo);
  assert.notStrictEqual(saved.file_id, invRealOcr.file_id);
  assert.notStrictEqual(saved.ten_file, invRealOcr.ten_file);
  assert.ok(rt.getFileRecord(invRealOcr.file_id), 'File hóa đơn gốc vẫn còn nguyên');
  // Dọn các hóa đơn thử nghiệm khỏi bộ lọc đang hoạt động
  ok('invoices.status', { ma_hoa_don_noi_bo: saved.ma_hoa_don_noi_bo, trang_thai: 'NGUNG', ly_do: 'Hóa đơn thử nghiệm' });
  ok('invoices.status', { ma_hoa_don_noi_bo: invRealOcr.ma_hoa_don_noi_bo, trang_thai: 'NGUNG', ly_do: 'Hóa đơn thử nghiệm' });
});

/* ================================================================== */
/* ================================================================== */
group('7f. Đọc text layer PDF trực tiếp (không OCR) & các mẫu hóa đơn mới');
/* ================================================================== */

function parsePdfTextFixture(fileName) {
  const raw = fs.readFileSync(path.join(__dirname, 'fixtures', fileName), 'utf8');
  return rt.context.parseInvoiceText_(raw, 'PDF_TEXT');
}

test('bộ đọc text layer PDF thuần JS: đọc PDF văn bản, trả rỗng với dữ liệu không phải PDF', () => {
  const pdf = makeSimplePdf(['HOA DON GIA TRI GIA TANG', 'So: 12345', 'Ngay: 21/12/2026']);
  const txt = rt.context.extractPdfTextLocal_(Array.from(pdf));
  assert.ok(/HOA DON GIA TRI GIA TANG/.test(txt));
  assert.ok(/12345/.test(txt));
  assert.ok(/21\/12\/2026/.test(txt));
  assert.strictEqual(rt.context.extractPdfTextLocal_(Array.from(Buffer.from('not a pdf file'))), '');
  assert.strictEqual(rt.context.extractPdfTextLocal_([]), '');
});

test('mẫu easyinvoice (1907): đọc đủ trường, MST cách chữ số, tên hàng xuống dòng, chiết khấu & mã hàng', () => {
  const x = parsePdfTextFixture('pdftext-easyinvoice-1907.txt');
  assert.strictEqual(x.source, 'PDF_TEXT');
  assert.strictEqual(x.fields.so_hoa_don, '1907');
  assert.strictEqual(x.fields.ky_hieu, '1C26TAA');
  assert.strictEqual(x.fields.ngay_lap, '2026-12-21');
  assert.strictEqual(normText(x.fields.ten_nha_cung_cap), 'cong ty tnhh thuong mai dich vu phan phoi minh dat thanh');
  assert.strictEqual(x.fields.ma_so_thue_nban, '0318335304');
  assert.strictEqual(x.fields.tong_tien_truoc_thue, 1812041);
  assert.strictEqual(x.fields.tien_thue, 144963);
  assert.strictEqual(x.fields.tong_tien_thanh_toan, 1957004);
  assert.strictEqual(x.missing.length, 0);
  assert.strictEqual(x.warnings.length, 0, 'Không được có cảnh báo: ' + x.warnings.join(' | '));
  assert.strictEqual(x.items.length, 1);
  assert.strictEqual(normText(x.items[0].ten_hang), 'thuc pham dinh duong y hoc: ensure dang long huong vani 237ml');
  assert.strictEqual(normText(x.items[0].don_vi_tinh), 'chai');
  assert.strictEqual(x.items[0].so_luong, 48);
  assert.strictEqual(x.items[0].don_gia, 38426);
  assert.strictEqual(x.items[0].thanh_tien, 1812041, 'Thành tiền phải trừ chiết khấu 32.407 để khớp tiền trước thuế');
  assert.strictEqual(x.items[0].thue_suat, '8%');
  assert.strictEqual(x.items[0].ma_hang, '01P65217_DH_ZALO_2TH_IMMUNE_T12');
});

test('mẫu easyinvoice (1908): dòng hàng gộp trên một dòng, tách ĐVT/SL/giá và trừ chiết khấu', () => {
  const x = parsePdfTextFixture('pdftext-easyinvoice-1908.txt');
  assert.strictEqual(x.fields.so_hoa_don, '1908');
  assert.strictEqual(x.fields.ma_so_thue_nban, '0318335304');
  assert.strictEqual(x.fields.tong_tien_truoc_thue, 771297);
  assert.strictEqual(x.fields.tien_thue, 61704);
  assert.strictEqual(x.fields.tong_tien_thanh_toan, 833001);
  assert.strictEqual(x.warnings.length, 0, 'Không được có cảnh báo: ' + x.warnings.join(' | '));
  assert.strictEqual(x.items.length, 1);
  assert.strictEqual(normText(x.items[0].ten_hang), 'thuc pham dinh duong y hoc : ensure gold 380g');
  assert.strictEqual(normText(x.items[0].don_vi_tinh), 'hop');
  assert.strictEqual(x.items[0].so_luong, 2);
  assert.strictEqual(x.items[0].don_gia, 404167);
  assert.strictEqual(x.items[0].thanh_tien, 771297);
  assert.strictEqual(x.items[0].thue_suat, '8%');
  assert.ok(/P63701_MH_MP_KH_SPPDNA_Q4_1/.test(x.items[0].ma_hang || ''));
});

test('mẫu Guardian/einvoice.vn: bảng nhiều cột có chiết khấu, tên hàng xuống dòng & hàng khuyến mãi 0đ', () => {
  const x = parsePdfTextFixture('pdftext-guardian.txt');
  assert.strictEqual(x.fields.so_hoa_don, '2');
  assert.strictEqual(x.fields.ky_hieu, '1C26MAF');
  assert.strictEqual(x.fields.ngay_lap, '2026-01-01');
  assert.strictEqual(x.fields.ma_so_thue_nban, '0310618188');
  assert.strictEqual(normText(x.fields.ten_nha_cung_cap), 'cong ty tnhh mot thanh vien thuong mai va dau tu lien a chau');
  assert.strictEqual(x.fields.tong_tien_truoc_thue, 365185.19);
  assert.strictEqual(x.fields.tien_thue, 29214.81);
  assert.strictEqual(x.fields.tong_tien_thanh_toan, 394400);
  assert.strictEqual(x.missing.length, 0);
  assert.strictEqual(x.warnings.length, 0, 'Không được có cảnh báo: ' + x.warnings.join(' | '));
  assert.strictEqual(x.items.length, 5);
  assert.strictEqual(normText(x.items[0].ten_hang), 'monsavon sua tam sua hoa vani 1l - 3019071');
  assert.strictEqual(normText(x.items[0].don_vi_tinh), 'chai');
  assert.strictEqual(x.items[0].so_luong, 1);
  assert.strictEqual(x.items[0].don_gia, 202778);
  assert.strictEqual(x.items[0].thanh_tien, 85787);
  assert.strictEqual(x.items[0].thue_suat, '8%');
  assert.strictEqual(normText(x.items[2].ten_hang), 'p/s kdr ngua sau rang vt y23 230g - 3028187');
  assert.strictEqual(x.items[2].so_luong, 2);
  assert.strictEqual(x.items[2].thanh_tien, 47222);
  assert.strictEqual(normText(x.items[3].ten_hang), 'sac ngoc khang kem dgsang 30g - 3025782');
  assert.strictEqual(x.items[3].don_gia, 0);
  assert.strictEqual(x.items[3].thanh_tien, 0);
  assert.strictEqual(normText(x.items[4].ten_hang), 'fg tui p/s hong_oral - 3031069');
  for (const it of x.items) {
    assert.ok(!/mst:\s*0101300842|www\.einvoice\.vn/i.test(it.ten_hang), 'Không được lẫn chân trang vào tên hàng');
    assert.ok(!/hàng khuyến mãi không thu tiền/i.test(it.ten_hang), 'Không được lẫn ghi chú khuyến mãi vào tên hàng');
  }
});

test('mẫu Lotte Mart: ngày có khoảng trắng, tổng cộng 3 cột, tên NCC ở ô trái bảng 2 cột', () => {
  const x = parsePdfTextFixture('pdftext-lotte.txt');
  assert.strictEqual(x.fields.so_hoa_don, '863546');
  assert.strictEqual(x.fields.ky_hieu, '1C26MBB');
  assert.strictEqual(x.fields.ngay_lap, '2026-12-21');
  assert.strictEqual(normText(x.fields.ten_nha_cung_cap), 'cong ty co phan trung tam thuong mai lotte viet nam');
  assert.strictEqual(x.fields.ma_so_thue_nban, '0304741634');
  assert.strictEqual(x.fields.tong_tien_truoc_thue, 312461);
  assert.strictEqual(x.fields.tien_thue, 31236);
  assert.strictEqual(x.fields.tong_tien_thanh_toan, 343697);
  assert.strictEqual(x.missing.length, 0);
  assert.strictEqual(x.warnings.length, 0, 'Không được có cảnh báo: ' + x.warnings.join(' | '));
  assert.strictEqual(x.items.length, 2);
  assert.strictEqual(normText(x.items[0].ten_hang), 'onl tui nylon');
  assert.strictEqual(x.items[0].so_luong, 1);
  assert.strictEqual(x.items[0].don_gia, 463);
  assert.strictEqual(x.items[0].thanh_tien, 463);
  assert.strictEqual(x.items[0].thue_suat, '8%');
  assert.strictEqual(normText(x.items[1].ten_hang), 't.xanh c2 h.chanh 455ml');
  assert.strictEqual(normText(x.items[1].don_vi_tinh), 'chai');
  assert.strictEqual(x.items[1].so_luong, 48);
  assert.strictEqual(x.items[1].don_gia, 6500);
  assert.strictEqual(x.items[1].thanh_tien, 311998);
  assert.strictEqual(x.items[1].thue_suat, '10%');
});

test('mẫu Bách Hóa Xanh từ text layer cục bộ: tách tên/ĐVT/thuế suất khỏi tên hàng', () => {
  const x = parsePdfTextFixture('pdftext-bhx.txt');
  assert.ok(/bach hoa xanh/i.test(normText(x.fields.ten_nha_cung_cap)));
  assert.ok(!/họ tên người mua/i.test(x.fields.ten_nha_cung_cap));
  assert.strictEqual(x.fields.so_hoa_don, '31879754');
  assert.strictEqual(x.fields.ky_hieu, '1K26TAC');
  assert.strictEqual(x.fields.ngay_lap, '2026-12-21');
  assert.strictEqual(x.fields.tong_tien_truoc_thue, 118780);
  assert.strictEqual(x.fields.tien_thue, 8300);
  assert.strictEqual(x.fields.tong_tien_thanh_toan, 127080);
  assert.strictEqual(x.warnings.length, 0, 'Không được có cảnh báo: ' + x.warnings.join(' | '));
  assert.strictEqual(x.items.length, 3);
  assert.strictEqual(normText(x.items[0].ten_hang), 'ca phe muoi ong bau tui 660g (30x22g)');
  assert.strictEqual(normText(x.items[0].don_vi_tinh), 'tui');
  assert.strictEqual(x.items[0].thue_suat, '8%');
  assert.ok(/^phi giao hang khung \(30p\)$/i.test(normText(x.items[1].ten_hang)));
  assert.strictEqual(normText(x.items[1].don_vi_tinh), 'lan');
  assert.strictEqual(normText(x.items[1].thue_suat), 'kct');
  assert.strictEqual(normText(x.items[2].ten_hang), 'oi nu hoang');
  assert.strictEqual(normText(x.items[2].don_vi_tinh), 'kg');
  assert.strictEqual(x.items[2].so_luong, 2);
  assert.strictEqual(x.items[2].don_gia, 20038);
  assert.strictEqual(x.items[2].thanh_tien, 40076);
  assert.strictEqual(x.items[2].thue_suat, '5%');
});

test('PDF có text layer được đọc trực tiếp, không gọi Drive OCR (không tốn quota)', () => {
  const ctx = rt.context;
  const originalInsert = ctx.Drive.Files.insert;
  let ocrCalls = 0;
  ctx.Drive.Files.insert = function () {
    ocrCalls += 1;
    throw new Error('User rate limit exceeded for OCR');
  };
  try {
    const x = ok('invoices.extract', { base64: ocrRealPdfB64, mimeType: 'application/pdf', fileName: 'local-first.pdf' });
    assert.strictEqual(x.source, 'PDF_TEXT');
    assert.strictEqual(ocrCalls, 0, 'Không được gọi Drive.Files.insert khi PDF đã có text layer');
    assert.strictEqual(x.fields.so_hoa_don, '32293341');
    assert.strictEqual(x.fields.tong_tien_thanh_toan, 104400);
    assert.strictEqual(x.items.length, 2);
  } finally {
    ctx.Drive.Files.insert = originalInsert;
  }
});

test('PDF không có text layer (ảnh scan) mới dự phòng Google Drive OCR; tài liệu tạm luôn bị xoá', () => {
  const ctx = rt.context;
  const originalInsert = ctx.Drive.Files.insert;
  const scannedPdf = makeSimplePdf(['SCAN ANH KHONG CO DU LIEU HOA DON']).toString('base64');
  assert.strictEqual(ctx.extractPdfTextLocal_(Array.from(makeSimplePdf(['SCAN ANH KHONG CO DU LIEU HOA DON']))), 'SCAN ANH KHONG CO DU LIEU HOA DON');
  const tmpDoc = rt.store.newFile({
    name: 'OCR tam', mimeType: 'application/vnd.google-apps.document', content: '', text: OCR_REAL_TEXT, folderId: null
  });
  let ocrCalls = 0;
  ctx.Drive.Files.insert = function () { ocrCalls += 1; return { id: tmpDoc.id, title: tmpDoc.name }; };
  try {
    const x = ok('invoices.extract', { base64: scannedPdf, mimeType: 'application/pdf', fileName: 'scan.pdf' });
    assert.strictEqual(ocrCalls, 1, 'PDF scan phải dùng OCR dự phòng');
    assert.strictEqual(x.source, 'PDF_TEXT');
    assert.strictEqual(x.fields.so_hoa_don, '32293341');
    assert.strictEqual(x.items.length, 2);
    assert.strictEqual(rt.store.data.files[tmpDoc.id].trashed, true, 'Tài liệu OCR tạm phải bị xoá vào thùng rác');
  } finally {
    ctx.Drive.Files.insert = originalInsert;
  }
});

test('PDF ảnh scan + Drive OCR lỗi/quá tải: báo OCR_UNAVAILABLE rõ ràng (không tự đoán)', () => {
  const ctx = rt.context;
  const originalInsert = ctx.Drive.Files.insert;
  const scannedPdf = makeSimplePdf(['SCAN ANH KHONG CO DU LIEU HOA DON']).toString('base64');
  ctx.Drive.Files.insert = function () { throw new Error('User rate limit exceeded for OCR'); };
  try {
    expectError('invoices.extract', { base64: scannedPdf, mimeType: 'application/pdf', fileName: 'scan-loi.pdf' }, 'OCR_UNAVAILABLE');
  } finally {
    ctx.Drive.Files.insert = originalInsert;
  }
});

group('8. Báo cáo, lợi nhuận & xuất file');
/* ================================================================== */

const monthParams = { mode: 'thang_nay' };

test('báo cáo doanh thu: có cột, dòng, tổng hợp, biểu đồ', () => {
  const r = ok('reports.run', { type: 'revenue', mode: 'nam_nay' });
  assert.strictEqual(r.type, 'revenue');
  assert.ok(r.columns.length >= 4);
  assert.ok(Array.isArray(r.rows));
  assert.ok(r.rows.length > 0);
  assert.ok(r.summary.length >= 3);
  assert.ok(r.chart && r.chart.labels.length === r.rows.length);
  const totalRow = r.summary.filter(s => s.label === 'Tổng doanh thu')[0];
  const sumRows = r.rows.reduce((s, x) => s + x.doanh_thu, 0);
  assert.strictEqual(totalRow.value, sumRows);
});

test('báo cáo lợi nhuận: chỉ admin; công thức đúng khi không có dữ liệu (đều bằng 0)', () => {
  const r = ok('reports.run', { type: 'profit', mode: 'tuy_chinh', from: '2020-01-01', to: '2020-01-31' });
  assert.strictEqual(r.type, 'profit');
  assert.ok(r.rows.some(x => x.khoan_muc === 'Doanh thu bán hàng' && x.so_tien === 0));
  assert.ok(r.summary.some(s => String(s.label).toLowerCase().indexOf('lợi nhuận') >= 0));
  asStaff();
  expectError('reports.run', { type: 'profit', mode: 'thang_nay' }, 'FORBIDDEN_ADMIN');
  asAdmin();
});

test('các báo cáo còn lại chạy được: sales, purchases, inventory, top_products, debt, input_invoices', () => {
  ['sales', 'purchases', 'top_products', 'input_invoices'].forEach(type => {
    const r = ok('reports.run', { type, mode: 'nam_nay' });
    assert.strictEqual(r.type, type);
    assert.ok(Array.isArray(r.rows) && r.columns.length > 0);
  });
  const inv = ok('reports.run', { type: 'inventory' });
  assert.ok(inv.rows.length >= 24);
  const debt = ok('reports.run', { type: 'debt' });
  assert.ok(Array.isArray(debt.rows));
});

test('nhân viên xem báo cáo top_products không thấy cột lợi nhuận', () => {
  asStaff();
  const r = ok('reports.run', { type: 'top_products', mode: 'nam_nay' });
  assert.ok(!r.columns.some(c => c.key === 'loi_nhuan'));
  asAdmin();
});

test('xuất báo cáo CSV / PDF / Excel đều trả file có nội dung và lưu vào thư mục BAO_CAO', () => {
  asAdmin();
  const beforeCount = filesInFolder('BAO_CAO').length;
  const csv = ok('reports.export', { type: 'revenue', mode: 'nam_nay', format: 'csv' });
  assert.ok(csv.base64 && csv.base64.length > 20);
  assert.ok(/\.csv$/.test(csv.fileName));
  const pdf = ok('reports.export', { type: 'inventory', format: 'pdf' });
  assert.ok(pdf.base64.length > 20);
  assert.ok(/\.pdf$/.test(pdf.fileName));
  const x = ok('reports.export', { type: 'sales', mode: 'nam_nay', format: 'xlsx' });
  assert.ok(x.base64.length > 20);
  assert.ok(x.format === 'xlsx' || x.format === 'csv', 'Excel hoặc CSV dự phòng');
  assert.ok(/\.(xlsx|csv)$/.test(x.fileName));
  const afterCount = filesInFolder('BAO_CAO').length;
  assert.ok(afterCount >= beforeCount + 3, 'File xuất phải được lưu vào thư mục BAO_CAO');
  expectError('reports.export', { type: 'revenue', format: 'docx' }, 'VALIDATION');
});

test('xuất báo cáo sai loại / nhân viên xuất lợi nhuận bị chặn', () => {
  expectError('reports.run', { type: 'khong_ton_tai' }, 'VALIDATION');
  asStaff();
  expectError('reports.export', { type: 'profit', format: 'csv' }, 'FORBIDDEN_ADMIN');
  asAdmin();
});

/* ================================================================== */
group('9. Chi phí hoạt động');
/* ================================================================== */

let cpId = null;

test('thêm, sửa, lọc và xóa chi phí', () => {
  const c = ok('expenses.save', { ngay: '2026-12-10', loai_chi_phi: 'Tiền điện', mo_ta: 'Hóa đơn tháng 12', so_tien: 450000, phuong_thuc: 'CHUYEN_KHOAN' });
  cpId = c.ma_chi_phi;
  assert.ok(/^CP/.test(cpId));
  const list = ok('expenses.list', { mode: 'thang_nay', pageSize: 100 });
  assert.ok(list.items.some(i => i.ma_chi_phi === cpId));
  assert.ok(list.summary.amount >= 450000);
  const upd = ok('expenses.save', { ma_chi_phi: cpId, ngay: '2026-12-10', loai_chi_phi: 'Tiền điện', so_tien: 500000 });
  assert.strictEqual(upd.so_tien, 500000);
  expectError('expenses.save', { loai_chi_phi: '', so_tien: 100 }, 'VALIDATION');
  expectError('expenses.save', { loai_chi_phi: 'Điện', so_tien: 0 }, 'VALIDATION');
  asStaff();
  expectError('expenses.delete', { ma_chi_phi: cpId }, 'FORBIDDEN_ADMIN');
  asAdmin();
  assert.strictEqual(ok('expenses.delete', { ma_chi_phi: cpId }).deleted, true);
});

/* ================================================================== */
group('10. Cài đặt, sao lưu & phân quyền');
/* ================================================================== */

test('cài đặt: validate email, giới hạn PDF, không tự xóa quyền admin của mình', () => {
  asAdmin();
  expectError('settings.save', { settings: { EMAIL_QUAN_TRI: '' } }, 'VALIDATION');
  expectError('settings.save', { settings: { EMAIL_QUAN_TRI: 'staff-not-admin@x.com' } }, 'VALIDATION');
  expectError('settings.save', { settings: { EMAIL_QUAN_TRI: 'email-sai' } }, 'VALIDATION');
  expectError('settings.save', { settings: { MAX_PDF_MB: 0 } }, 'VALIDATION');
  expectError('settings.save', { settings: { MAX_PDF_MB: 51 } }, 'VALIDATION');
  const saved = ok('settings.save', { settings: { TEN_CUA_HANG: 'PINK MART Q.5', DIEN_THOAI_CUA_HANG: '0909 888 777', MAX_PDF_MB: 12 } });
  assert.strictEqual(saved.settings.TEN_CUA_HANG, 'PINK MART Q.5');
  assert.strictEqual(saved.settings.MAX_PDF_MB, '12');
  assert.strictEqual(saved.meta.some(m => m.khoa === 'TEN_CUA_HANG'), true);
  const boot = ok('bootstrap');
  assert.strictEqual(boot.shop.ten_cua_hang, 'PINK MART Q.5');
  assert.strictEqual(boot.settings.maxPdfMb, 12);
  // Khôi phục
  ok('settings.save', { settings: { MAX_PDF_MB: 10 } });
});

test('phân quyền: nhân viên không xem được cài đặt nhạy cảm và không lưu được cài đặt', () => {
  asStaff();
  const s = ok('settings.get');
  assert.strictEqual(s.user.role, 'STAFF');
  assert.strictEqual(s.settings.EMAIL_QUAN_TRI, undefined, 'Nhân viên không được thấy danh sách email quản trị');
  assert.ok(s.settings.TEN_CUA_HANG);
  expectError('settings.save', { settings: { TEN_CUA_HANG: 'Hack' } }, 'FORBIDDEN_ADMIN');
  expectError('products.delete', { ma_sp: spA.ma_sp }, 'FORBIDDEN_ADMIN');
  expectError('invoices.status', { ma_hoa_don_noi_bo: inv1.ma_hoa_don_noi_bo, trang_thai: 'NGUNG' }, 'FORBIDDEN_ADMIN');
  asAdmin();
});

test('người dùng không nằm trong danh sách bị chặn (FORBIDDEN)', () => {
  rt.email = 'la@example.com';
  const err = expectError('bootstrap', {}, 'FORBIDDEN');
  assert.ok(String(err.message).indexOf('chưa được cấp quyền') >= 0);
  asAdmin();
});

test('người dùng ẩn danh (email trống) bị chặn, không bị nhận nhầm là người triển khai', () => {
  rt.email = '';
  const err = expectError('bootstrap', {}, 'FORBIDDEN');
  assert.ok(String(err.message).indexOf('chưa được cấp quyền') >= 0);
  expectError('products.list', {}, 'FORBIDDEN');
  asAdmin();
});

test('sao lưu ngay: tạo bản sao Sheets + JSON trong thư mục BACKUP, cập nhật trạng thái', () => {
  asAdmin();
  const before = filesInFolder('BACKUP').length;
  const res = ok('settings.backup');
  assert.strictEqual(res.ok, true);
  assert.ok(res.backupName && /^PINKMART_BACKUP_/.test(res.backupName));
  assert.ok(res.files.length >= 2);
  assert.ok(filesInFolder('BACKUP').length >= before + 2);
  const st = ok('settings.backupStatus');
  assert.ok(st.lastBackup);
  assert.ok(st.recent.length >= 2);
  assert.strictEqual(st.canRun, true);
  const jsonFile = Object.values(rt.store.data.files).filter(f => f.name.indexOf(res.backupName) === 0 && /\.json$/.test(f.name))[0];
  assert.ok(jsonFile, 'Phải có file JSON sao lưu');
  const parsed = JSON.parse(Buffer.from(jsonFile.content, 'base64').toString('utf8'));
  assert.ok(parsed.data.SAN_PHAM.length >= 25);
  assert.strictEqual(parsed.data.HOA_DON_PDF.length, rt.getStats().rows.HOA_DON_PDF);
});

test('nhân viên không được sao lưu', () => {
  asStaff();
  expectError('settings.backup', {}, 'FORBIDDEN_ADMIN');
  asAdmin();
});

test('nạp dữ liệu mẫu không ghi đè dữ liệu hiện có', () => {
  const before = rt.getStats().rows.SAN_PHAM;
  const res = ok('settings.seedDemo');
  assert.strictEqual(res.seeded, true);
  assert.strictEqual(rt.getStats().rows.SAN_PHAM, before);
});

test('nhật ký hoạt động ghi lại các thao tác quan trọng', () => {
  const log = rt.store.data.spreadsheets[sheetId].sheets.filter(s => s.name === 'LICH_SU_HOAT_DONG')[0];
  const actions = log.values.slice(1).map(r => r[3]);
  ['CREATE_SALE', 'CREATE_PURCHASE', 'UPLOAD_INVOICE', 'BACKUP', 'UPDATE_SETTINGS', 'ADJUST_STOCK'].forEach(a => {
    assert.ok(actions.indexOf(a) >= 0, 'Thiếu nhật ký hành động ' + a);
  });
});

test('reset giữa phiên xóa cache: khởi tạo lại vẫn nạp đủ cài đặt & dữ liệu mẫu', () => {
  rt.reset();
  const res = rt.initialize({ withDemo: true });
  assert.strictEqual(res.ok, true, JSON.stringify(res.error));
  const rows = rt.getStats().rows;
  assert.strictEqual(rows.SAN_PHAM, 24);
  assert.strictEqual(rows.DANH_MUC, 8);
  assert.strictEqual(rows.CAI_DAT > 0, true);
  asAdmin();
  assert.strictEqual(ok('bootstrap').shop.ten_cua_hang, 'Thanh Tâm');
});

/* ================================================================== */
/* Tổng kết                                                            */
/* ================================================================== */

try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }

console.log('\n──────────────────────────────────────────────');
console.log('  Kết quả: \x1b[32m' + passed + ' đạt\x1b[0m' + (failures.length ? ', \x1b[31m' + failures.length + ' lỗi\x1b[0m' : '') + ' / ' + (passed + failures.length) + ' bài kiểm thử');
console.log('──────────────────────────────────────────────\n');
if (failures.length) {
  failures.forEach(f => { console.log('✗ ' + f.label); console.log('  ' + (f.error.stack || f.error)); });
  process.exit(1);
}
