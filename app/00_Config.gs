/**
 * PINK MART – Quản lý cửa hàng tạp hóa
 * Cấu hình trung tâm: tên ứng dụng, cấu trúc 13 sheet, danh mục mặc định.
 *
 * Mọi thay đổi cấu trúc dữ liệu phải được khai báo tại đây.
 * Thứ tự cột trong mảng `headers` chính là thứ tự cột trên Google Sheets.
 */

var APP = {
  NAME: 'PINK MART',
  // Tên cửa hàng mặc định (người dùng có thể đổi trong Cài đặt → TEN_CUA_HANG).
  STORE_NAME: 'Thanh Tâm',
  // Tên Google Sheets & thư mục Drive gốc được tạo khi khởi tạo hệ thống.
  SHEET_NAME: 'Thanh Tâm – CƠ SỞ DỮ LIỆU',
  DRIVE_ROOT: 'Thanh Tâm',
  TAGLINE: 'Quản lý cửa hàng tạp hóa',
  VERSION: '1.0.0',
  TIMEZONE: 'Asia/Ho_Chi_Minh',
  CURRENCY: 'VND',
  LOCALE: 'vi-VN',
  LOCK_TIMEOUT_MS: 30000,
  PAGE_SIZE: 20,
  MAX_PAGE_SIZE: 200,
  // Phiên bản cấu trúc dữ liệu: tăng khi thêm cột/sheet để tự động bổ sung cột còn thiếu
  // trên Google Sheets đã khởi tạo trước đó (chạy 1 lần khi tải ứng dụng).
  SCHEMA_REV: 3
};

/** Tên các sheet và cấu trúc cột. */
APP.SHEETS = {
  SAN_PHAM: {
    label: 'Sản phẩm',
    headers: [
      'ma_sp', 'ten_sp', 'ma_danh_muc', 'ten_danh_muc', 'don_vi_tinh',
      'gia_nhap', 'gia_ban', 'ton_kho', 'ton_toi_thieu', 'ma_ncc',
      'ten_ncc', 'trang_thai', 'ghi_chu', 'ngay_tao', 'ngay_cap_nhat'
    ]
  },
  DANH_MUC: {
    label: 'Danh mục',
    headers: ['ma_danh_muc', 'ten_danh_muc', 'mo_ta', 'thu_tu', 'trang_thai', 'ngay_tao']
  },
  NHAP_HANG: {
    label: 'Nhập hàng',
    headers: [
      'ma_phieu', 'ngay_nhap', 'ma_ncc', 'ten_ncc', 'tong_tien',
      'da_thanh_toan', 'cong_no', 'trang_thai', 'ghi_chu',
      'nguoi_tao', 'ngay_tao', 'ngay_cap_nhat'
    ]
  },
  CHI_TIET_NHAP: {
    label: 'Chi tiết nhập',
    headers: ['ma_ct', 'ma_phieu', 'ma_sp', 'ten_sp', 'so_luong', 'don_gia', 'thanh_tien']
  },
  BAN_HANG: {
    label: 'Bán hàng',
    headers: [
      'ma_hoa_don', 'ngay_ban', 'ma_kh', 'ten_kh', 'tong_tien', 'giam_gia',
      'thanh_toan', 'cong_no', 'phuong_thuc', 'tien_khach_dua', 'tien_thua',
      'trang_thai', 'ghi_chu', 'nguoi_tao', 'ngay_tao', 'ngay_cap_nhat'
    ]
  },
  CHI_TIET_BAN: {
    label: 'Chi tiết bán',
    headers: ['ma_ct', 'ma_hoa_don', 'ma_sp', 'ten_sp', 'so_luong', 'don_gia', 'gia_von', 'thanh_tien']
  },
  KHO: {
    label: 'Kho',
    headers: ['ma_sp', 'ten_sp', 'ton_kho', 'ton_toi_thieu', 'gia_tri_ton', 'trang_thai', 'cap_nhat_luc']
  },
  LICH_SU_KHO: {
    label: 'Lịch sử kho',
    headers: [
      'ma_ls', 'thoi_gian', 'ma_sp', 'ten_sp', 'loai', 'so_luong_thay_doi',
      'ton_truoc', 'ton_sau', 'tham_chieu', 'ly_do', 'nguoi_thuc_hien'
    ]
  },
  NHA_CUNG_CAP: {
    label: 'Nhà cung cấp',
    headers: [
      'ma_ncc', 'ten_ncc', 'dien_thoai', 'dia_chi', 'ma_so_thue',
      'nguoi_lien_he', 'cong_no', 'ghi_chu', 'trang_thai', 'ngay_tao', 'ngay_cap_nhat'
    ]
  },
  KHACH_HANG: {
    label: 'Khách hàng',
    headers: [
      'ma_kh', 'ten_kh', 'dien_thoai', 'dia_chi', 'so_lan_mua',
      'tong_tien_mua', 'cong_no', 'ghi_chu', 'trang_thai', 'ngay_tao', 'ngay_cap_nhat'
    ]
  },
  HOA_DON_PDF: {
    label: 'Hóa đơn PDF',
    headers: [
      'ma_hoa_don_noi_bo', 'loai', 'mau_so', 'ky_hieu', 'so_hoa_don', 'ngay_lap',
      'ma_so_thue_nban', 'ten_nha_cung_cap', 'ma_ncc', 'tong_tien_truoc_thue',
      'tien_thue', 'tong_tien_thanh_toan', 'trang_thai', 'file_id', 'file_url',
      'ten_file', 'nguon_trich_xuat', 'do_tin_cay', 'ghi_chu',
      'nguoi_tao', 'ngay_tao', 'ngay_cap_nhat',
      // Bổ sung (SCHEMA_REV 2): danh sách hàng hóa đọc từ hóa đơn (JSON) & phiếu nhập đã tạo
      'chi_tiet', 'ma_phieu_nhap'
    ]
  },
  CHI_PHI: {
    label: 'Chi phí',
    headers: [
      'ma_chi_phi', 'ngay', 'loai_chi_phi', 'mo_ta', 'so_tien',
      'phuong_thuc', 'ghi_chu', 'nguoi_tao', 'ngay_tao'
    ]
  },
  CAI_DAT: {
    label: 'Cài đặt',
    headers: ['khoa', 'gia_tri', 'mo_ta', 'nhom', 'ngay_cap_nhat']
  },
  // Sheet bổ sung (không nằm trong 13 sheet nghiệp vụ bắt buộc)
  LICH_SU_HOAT_DONG: {
    label: 'Lịch sử hoạt động',
    headers: ['ma_ls', 'thoi_gian', 'email', 'hanh_dong', 'doi_tuong', 'chi_tiet']
  }
};

/** Các cột văn bản cần định dạng text để Google Sheets không tự chuyển thành số (mất số 0 đầu MST, SĐT, số hóa đơn…). */
APP.TEXT_COLUMNS = {
  SAN_PHAM: ['ma_sp', 'ten_sp', 'ma_danh_muc', 'ten_danh_muc', 'don_vi_tinh', 'ma_ncc', 'ten_ncc', 'trang_thai', 'ghi_chu', 'ngay_tao', 'ngay_cap_nhat'],
  DANH_MUC: ['ma_danh_muc', 'ten_danh_muc', 'mo_ta', 'trang_thai', 'ngay_tao'],
  NHAP_HANG: ['ma_phieu', 'ngay_nhap', 'ma_ncc', 'ten_ncc', 'trang_thai', 'ghi_chu', 'nguoi_tao', 'ngay_tao', 'ngay_cap_nhat'],
  CHI_TIET_NHAP: ['ma_ct', 'ma_phieu', 'ma_sp', 'ten_sp'],
  BAN_HANG: ['ma_hoa_don', 'ngay_ban', 'ma_kh', 'ten_kh', 'phuong_thuc', 'trang_thai', 'ghi_chu', 'nguoi_tao', 'ngay_tao', 'ngay_cap_nhat'],
  CHI_TIET_BAN: ['ma_ct', 'ma_hoa_don', 'ma_sp', 'ten_sp'],
  KHO: ['ma_sp', 'ten_sp', 'trang_thai', 'cap_nhat_luc'],
  LICH_SU_KHO: ['ma_ls', 'thoi_gian', 'ma_sp', 'ten_sp', 'loai', 'tham_chieu', 'ly_do', 'nguoi_thuc_hien'],
  NHA_CUNG_CAP: ['ma_ncc', 'ten_ncc', 'dien_thoai', 'dia_chi', 'ma_so_thue', 'nguoi_lien_he', 'ghi_chu', 'trang_thai', 'ngay_tao', 'ngay_cap_nhat'],
  KHACH_HANG: ['ma_kh', 'ten_kh', 'dien_thoai', 'dia_chi', 'ghi_chu', 'trang_thai', 'ngay_tao', 'ngay_cap_nhat'],
  HOA_DON_PDF: ['ma_hoa_don_noi_bo', 'loai', 'mau_so', 'ky_hieu', 'so_hoa_don', 'ngay_lap', 'ma_so_thue_nban', 'ten_nha_cung_cap', 'ma_ncc', 'trang_thai', 'file_id', 'file_url', 'ten_file', 'nguon_trich_xuat', 'ghi_chu', 'nguoi_tao', 'ngay_tao', 'ngay_cap_nhat', 'chi_tiet', 'ma_phieu_nhap'],
  CHI_PHI: ['ma_chi_phi', 'ngay', 'loai_chi_phi', 'mo_ta', 'phuong_thuc', 'ghi_chu', 'nguoi_tao', 'ngay_tao'],
  CAI_DAT: ['khoa', 'gia_tri', 'mo_ta', 'nhom', 'ngay_cap_nhat'],
  LICH_SU_HOAT_DONG: ['ma_ls', 'thoi_gian', 'email', 'hanh_dong', 'doi_tuong', 'chi_tiet']
};

/** Thứ tự tạo sheet. */
APP.SHEET_ORDER = [
  'CAI_DAT', 'DANH_MUC', 'SAN_PHAM', 'NHA_CUNG_CAP', 'KHACH_HANG',
  'NHAP_HANG', 'CHI_TIET_NHAP', 'BAN_HANG', 'CHI_TIET_BAN',
  'KHO', 'LICH_SU_KHO', 'HOA_DON_PDF', 'CHI_PHI', 'LICH_SU_HOAT_DONG'
];

/** Thư mục Google Drive. */
APP.DRIVE_FOLDERS = ['HOA_DON_DAU_VAO', 'HOA_DON_DAU_RA', 'BAO_CAO', 'BACKUP'];

/** Khóa lưu trong Script Properties (hạ tầng, không nằm trong Sheets). */
APP.PROP = {
  SHEET_ID: 'PINKMART_SHEET_ID',
  DRIVE_ROOT_ID: 'PINKMART_DRIVE_ROOT_ID',
  FOLDER_PREFIX: 'PINKMART_FOLDER_',
  SETUP_AT: 'PINKMART_SETUP_AT',
  LAST_BACKUP: 'PINKMART_LAST_BACKUP',
  SCHEMA_REV: 'PINKMART_SCHEMA_REV'
};

/** Cài đặt mặc định (lưu trong sheet CAI_DAT). */
APP.SETTING_DEFAULTS = [
  { khoa: 'TEN_CUA_HANG', gia_tri: 'Thanh Tâm', mo_ta: 'Tên cửa hàng hiển thị trên hóa đơn, báo cáo và giao diện', nhom: 'CUA_HANG' },
  { khoa: 'DIA_CHI_CUA_HANG', gia_tri: '123 Đường Hồng, Phường 1, TP. Hồ Chí Minh', mo_ta: 'Địa chỉ cửa hàng', nhom: 'CUA_HANG' },
  { khoa: 'DIEN_THOAI_CUA_HANG', gia_tri: '0900 000 000', mo_ta: 'Số điện thoại cửa hàng', nhom: 'CUA_HANG' },
  { khoa: 'MST_CUA_HANG', gia_tri: '', mo_ta: 'Mã số thuế cửa hàng', nhom: 'CUA_HANG' },
  { khoa: 'EMAIL_QUAN_TRI', gia_tri: '', mo_ta: 'Danh sách email quản trị, cách nhau bằng dấu phẩy', nhom: 'PHAN_QUYEN' },
  { khoa: 'EMAIL_NHAN_VIEN', gia_tri: '', mo_ta: 'Danh sách email nhân viên, cách nhau bằng dấu phẩy', nhom: 'PHAN_QUYEN' },
  { khoa: 'MAX_PDF_MB', gia_tri: '10', mo_ta: 'Dung lượng tối đa mỗi file PDF (MB)', nhom: 'HE_THONG' },
  { khoa: 'TON_TOI_THIEU_MAC_DINH', gia_tri: '5', mo_ta: 'Mức tồn kho tối thiểu mặc định', nhom: 'KHO' },
  { khoa: 'CHO_PHEP_SUA_GIA', gia_tri: 'FALSE', mo_ta: 'Cho phép thu ngân sửa giá bán (chỉ quản trị)', nhom: 'BAN_HANG' },
  { khoa: 'CHO_PHEP_BAN_VUOT_TON', gia_tri: 'FALSE', mo_ta: 'Cho phép quản trị xác nhận bán vượt tồn kho', nhom: 'BAN_HANG' },
  { khoa: 'OCR_ENABLED', gia_tri: 'TRUE', mo_ta: 'Bật đọc dữ liệu hóa đơn PDF bằng Drive/OCR', nhom: 'HOA_DON' },
  { khoa: 'BACKUP_EMAIL', gia_tri: '', mo_ta: 'Email nhận thông báo sao lưu (tùy chọn)', nhom: 'HE_THONG' },
  { khoa: 'AUTO_BACKUP', gia_tri: 'TRUE', mo_ta: 'Tự động sao lưu dữ liệu hằng ngày', nhom: 'HE_THONG' },
  { khoa: 'THU_TU_DANH_MUC', gia_tri: 'Đồ uống,Bánh kẹo,Sữa & kem,Mì & thực phẩm khô,Hóa mỹ phẩm,Văn phòng phẩm,Gia vị,Ăn vặt', mo_ta: 'Danh mục mặc định khi khởi tạo', nhom: 'DANH_MUC' }
];

/** Danh mục mẫu. */
APP.DEMO_CATEGORIES = [
  { ma_danh_muc: 'DM01', ten_danh_muc: 'Đồ uống', mo_ta: 'Nước ngọt, nước suối, trà, cà phê', thu_tu: 1 },
  { ma_danh_muc: 'DM02', ten_danh_muc: 'Bánh kẹo', mo_ta: 'Bánh quy, kẹo, socola', thu_tu: 2 },
  { ma_danh_muc: 'DM03', ten_danh_muc: 'Sữa & kem', mo_ta: 'Sữa hộp, sữa chua, kem', thu_tu: 3 },
  { ma_danh_muc: 'DM04', ten_danh_muc: 'Mì & thực phẩm khô', mo_ta: 'Mì gói, gạo, đường, bột', thu_tu: 4 },
  { ma_danh_muc: 'DM05', ten_danh_muc: 'Hóa mỹ phẩm', mo_ta: 'Dầu gội, xà phòng, nước rửa chén', thu_tu: 5 },
  { ma_danh_muc: 'DM06', ten_danh_muc: 'Văn phòng phẩm', mo_ta: 'Bút, vở, giấy', thu_tu: 6 },
  { ma_danh_muc: 'DM07', ten_danh_muc: 'Gia vị', mo_ta: 'Nước mắm, muối, tiêu, hạt nêm', thu_tu: 7 },
  { ma_danh_muc: 'DM08', ten_danh_muc: 'Ăn vặt', mo_ta: 'Snack, khô, hạt', thu_tu: 8 }
];

/** Nhà cung cấp mẫu. */
APP.DEMO_SUPPLIERS = [
  { ma_ncc: 'NCC001', ten_ncc: 'Công ty TNHH Thực phẩm An Bình', dien_thoai: '028 3822 1122', dia_chi: '45 Nguyễn Trãi, Quận 5, TP.HCM', ma_so_thue: '0312345678', nguoi_lien_he: 'Chị Lan' },
  { ma_ncc: 'NCC002', ten_ncc: 'Công ty CP Nước giải khát Sài Gòn', dien_thoai: '028 3829 4455', dia_chi: '12 Lý Thường Kiệt, Quận 10, TP.HCM', ma_so_thue: '0301234567', nguoi_lien_he: 'Anh Hùng' },
  { ma_ncc: 'NCC003', ten_ncc: 'Cửa hàng Bánh kẹo Hồng Phúc', dien_thoai: '0908 123 456', dia_chi: '88 Hải Thượng Lãn Ông, Quận 5, TP.HCM', ma_so_thue: '0319876543', nguoi_lien_he: 'Cô Phúc' },
  { ma_ncc: 'NCC004', ten_ncc: 'Nhà phân phối Hóa mỹ phẩm Xanh', dien_thoai: '0912 345 678', dia_chi: '156 Trường Chinh, Tân Bình, TP.HCM', ma_so_thue: '0307654321', nguoi_lien_he: 'Anh Dũng' }
];

/** Sản phẩm mẫu: [tên, danh mục, ĐVT, giá nhập, giá bán, tồn, tồn tối thiểu, NCC] */
APP.DEMO_PRODUCTS = [
  ['Coca-Cola lon 330ml', 'DM01', 'Lon', 8500, 12000, 48, 12, 'NCC002'],
  ['Pepsi lon 330ml', 'DM01', 'Lon', 8200, 12000, 36, 12, 'NCC002'],
  ['Nước suối Aquafina 500ml', 'DM01', 'Chai', 4500, 7000, 60, 20, 'NCC002'],
  ['Trà xanh Không Độ 455ml', 'DM01', 'Chai', 7000, 10000, 24, 10, 'NCC002'],
  ['Cà phê G7 3in1 (hộp 20 gói)', 'DM01', 'Hộp', 42000, 55000, 10, 4, 'NCC001'],
  ['Bánh Oreo 133g', 'DM02', 'Gói', 22000, 29000, 18, 6, 'NCC003'],
  ['Bánh quy Cosy 200g', 'DM02', 'Gói', 18000, 25000, 14, 6, 'NCC003'],
  ['Kẹo Alpenliebe 200g', 'DM02', 'Gói', 16000, 22000, 9, 6, 'NCC003'],
  ['Socola KitKat 4 thanh', 'DM02', 'Gói', 12000, 18000, 20, 8, 'NCC003'],
  ['Sữa Vinamilk 100% 1L', 'DM03', 'Hộp', 28000, 34000, 12, 6, 'NCC001'],
  ['Sữa chua Vinamilk có đường (lốc 4)', 'DM03', 'Lốc', 20000, 27000, 15, 6, 'NCC001'],
  ['Kem Wall\'s Cornetto', 'DM03', 'Cây', 15000, 22000, 8, 10, 'NCC001'],
  ['Mì Hảo Hảo tôm chua cay', 'DM04', 'Gói', 3800, 5000, 120, 30, 'NCC001'],
  ['Mì Omachi sườn hầm', 'DM04', 'Gói', 7500, 10000, 60, 20, 'NCC001'],
  ['Gạo ST25 5kg', 'DM04', 'Bao', 145000, 175000, 6, 3, 'NCC001'],
  ['Đường trắng Biên Hòa 1kg', 'DM04', 'Gói', 21000, 27000, 20, 8, 'NCC001'],
  ['Dầu gội Clear 650ml', 'DM05', 'Chai', 95000, 125000, 5, 3, 'NCC004'],
  ['Nước rửa chén Sunlight 750ml', 'DM05', 'Chai', 25000, 33000, 10, 5, 'NCC004'],
  ['Xà phòng Lifebuoy 90g', 'DM05', 'Bánh', 9000, 13000, 25, 10, 'NCC004'],
  ['Bút bi Thiên Long TL-027', 'DM06', 'Cây', 3500, 5000, 50, 15, 'NCC003'],
  ['Vở ô ly 200 trang', 'DM06', 'Quyển', 9000, 13000, 30, 10, 'NCC003'],
  ['Nước mắm Nam Ngư 750ml', 'DM07', 'Chai', 28000, 36000, 12, 5, 'NCC001'],
  ['Hạt nêm Knorr 900g', 'DM07', 'Gói', 52000, 65000, 7, 4, 'NCC001'],
  ['Snack Oishi tôm 40g', 'DM08', 'Gói', 5000, 8000, 40, 15, 'NCC003']
];

/** Khách hàng mẫu. */
APP.DEMO_CUSTOMERS = [
  { ma_kh: 'KH0001', ten_kh: 'Chị Ngọc (hẻm 5)', dien_thoai: '0901 234 567', dia_chi: 'Hẻm 5, đường Hồng', ghi_chu: 'Khách quen, mua chịu đầu tháng' },
  { ma_kh: 'KH0002', ten_kh: 'Anh Tuấn (quán cà phê)', dien_thoai: '0912 345 678', dia_chi: '24 Lê Lợi, Quận 1', ghi_chu: 'Lấy sỉ nước ngọt' },
  { ma_kh: 'KH0003', ten_kh: 'Cô Hạnh', dien_thoai: '0987 654 321', dia_chi: '12/3 Nguyễn Văn Cừ', ghi_chu: '' },
  { ma_kh: 'KH0004', ten_kh: 'Chú Bảy (tạp hóa nhỏ)', dien_thoai: '0938 111 222', dia_chi: '90 Trần Hưng Đạo', ghi_chu: 'Bán lại, cần hóa đơn' },
  { ma_kh: 'KH0005', ten_kh: 'Khách lẻ', dien_thoai: '', dia_chi: '', ghi_chu: 'Khách mua lẻ không lưu thông tin' }
];

/** Nhãn hiển thị cho các trường dữ liệu. */
APP.LABELS = {
  ma_sp: 'Mã SP', ten_sp: 'Tên sản phẩm', ma_danh_muc: 'Mã danh mục', ten_danh_muc: 'Danh mục',
  don_vi_tinh: 'Đơn vị tính', gia_nhap: 'Giá nhập', gia_ban: 'Giá bán', ton_kho: 'Tồn kho',
  ton_toi_thieu: 'Tồn tối thiểu', ma_ncc: 'Mã NCC', ten_ncc: 'Nhà cung cấp', trang_thai: 'Trạng thái',
  ghi_chu: 'Ghi chú', ngay_tao: 'Ngày tạo', ngay_cap_nhat: 'Ngày cập nhật', ma_kh: 'Mã KH',
  ten_kh: 'Khách hàng', dien_thoai: 'Điện thoại', dia_chi: 'Địa chỉ', ma_so_thue: 'Mã số thuế',
  nguoi_lien_he: 'Người liên hệ', cong_no: 'Công nợ', so_lan_mua: 'Số lần mua', tong_tien_mua: 'Tổng tiền mua',
  ma_phieu: 'Mã phiếu', ngay_nhap: 'Ngày nhập', tong_tien: 'Tổng tiền', da_thanh_toan: 'Đã thanh toán',
  ma_hoa_don: 'Mã hóa đơn', ngay_ban: 'Ngày bán', giam_gia: 'Giảm giá', thanh_toan: 'Thanh toán',
  phuong_thuc: 'Phương thức', tien_khach_dua: 'Tiền khách đưa', tien_thua: 'Tiền thừa',
  so_luong: 'Số lượng', don_gia: 'Đơn giá', thanh_tien: 'Thành tiền', gia_von: 'Giá vốn',
  thoi_gian: 'Thời gian', loai: 'Loại', so_luong_thay_doi: 'Thay đổi', ton_truoc: 'Tồn trước',
  ton_sau: 'Tồn sau', tham_chieu: 'Tham chiếu', ly_do: 'Lý do', nguoi_thuc_hien: 'Người thực hiện',
  ma_hoa_don_noi_bo: 'Mã hóa đơn nội bộ', mau_so: 'Mẫu số', ky_hieu: 'Ký hiệu', so_hoa_don: 'Số hóa đơn',
  ngay_lap: 'Ngày lập', ma_so_thue_nban: 'MST người bán', ten_nha_cung_cap: 'Tên nhà cung cấp',
  tong_tien_truoc_thue: 'Tiền trước thuế', tien_thue: 'Thuế GTGT', tong_tien_thanh_toan: 'Tổng thanh toán',
  file_id: 'File ID', file_url: 'Link xem', ten_file: 'Tên file', nguon_trich_xuat: 'Nguồn dữ liệu',
  do_tin_cay: 'Độ tin cậy', ma_chi_phi: 'Mã chi phí', loai_chi_phi: 'Loại chi phí', mo_ta: 'Mô tả',
  so_tien: 'Số tiền', khoa: 'Khóa', gia_tri: 'Giá trị', cap_nhat_luc: 'Cập nhật lúc',
  gia_tri_ton: 'Giá trị tồn', hanh_dong: 'Hành động', doi_tuong: 'Đối tượng', chi_tiet: 'Chi tiết'
};
