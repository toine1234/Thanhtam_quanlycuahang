/**
 * Xác thực & phân quyền.
 *
 * Vai trò:
 *  - ADMIN : toàn quyền (xóa, hủy giao dịch, điều chỉnh kho, xem giá vốn/lợi nhuận, cài đặt).
 *  - STAFF : bán hàng, nhập hàng, xem sản phẩm/kho/hóa đơn; không xóa, không hủy,
 *            không điều chỉnh kho, không xem lợi nhuận, không đổi cài đặt.
 *
 * Danh sách email được cấu hình trong sheet CAI_DAT (EMAIL_QUAN_TRI, EMAIL_NHAN_VIEN).
 * Khi chưa cấu hình email nào, hệ thống chạy ở "chế độ khởi tạo": người đang đăng nhập
 * được xem là quản trị để hoàn tất thiết lập ban đầu.
 */

function splitEmails_(text) {
  return String(text || '')
    .split(/[,;\s]+/)
    .map(function (s) { return s.trim().toLowerCase(); })
    .filter(function (s) { return s.length > 0; });
}

function getUser_() {
  // Chỉ dùng email của NGƯỜI ĐANG ĐĂNG NHẬP. Không bao giờ fallback sang email người triển khai
  // (Session.getEffectiveUser) vì như vậy khách truy cập ẩn danh sẽ bị nhận nhầm là chủ cửa hàng.
  var email = '';
  try { email = Session.getActiveUser().getEmail() || ''; } catch (e) { email = ''; }
  email = String(email || '').trim().toLowerCase();

  var admins = splitEmails_(getSetting_('EMAIL_QUAN_TRI', ''));
  var staffs = splitEmails_(getSetting_('EMAIL_NHAN_VIEN', ''));
  var configured = admins.length + staffs.length > 0;
  var role;

  if (!configured) {
    // Chế độ khởi tạo: người đã đăng nhập Google (có email) được quyền quản trị để thiết lập.
    role = email ? 'ADMIN' : 'NONE';
  } else if (admins.indexOf(email) >= 0) {
    role = 'ADMIN';
  } else if (staffs.indexOf(email) >= 0) {
    role = 'STAFF';
  } else {
    role = 'NONE';
  }

  var displayName = email ? email.split('@')[0] : 'Người dùng';
  return {
    email: email,
    name: displayName,
    role: role,
    isAdmin: role === 'ADMIN',
    canAccess: role === 'ADMIN' || role === 'STAFF',
    setupMode: !configured,
    configured: configured
  };
}

function requireUser_() {
  var user = getUser_();
  if (!user.canAccess) {
    throw appError_('FORBIDDEN',
      'Tài khoản ' + (user.email || '(không xác định)') +
      ' chưa được cấp quyền sử dụng ' + APP.STORE_NAME + '. Vui lòng liên hệ quản trị viên.');
  }
  return user;
}

function requireAdmin_() {
  var user = requireUser_();
  if (!user.isAdmin) {
    throw appError_('FORBIDDEN_ADMIN', 'Chức năng này chỉ dành cho quản trị viên.');
  }
  return user;
}

/** Kiểm tra nhanh quyền, trả về true/false thay vì ném lỗi. */
function can_(permission) {
  var user = getUser_();
  if (user.isAdmin) return true;
  if (!user.canAccess) return false;
  var staffDenied = [
    'product.delete', 'product.cost', 'purchase.cancel', 'sale.cancel',
    'inventory.adjust', 'invoice.delete', 'settings.write', 'backup.run',
    'report.profit', 'report.export', 'purchase.edit'
  ];
  return staffDenied.indexOf(permission) < 0;
}
