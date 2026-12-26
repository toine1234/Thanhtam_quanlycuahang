# Thanh Tâm – Bản localhost + Firebase

Web quản lý cửa hàng tạp hóa **Thanh Tâm** chạy hoàn toàn trên **localhost**, lưu dữ liệu tại **Firebase**:

- **Firestore**: toàn bộ 14 bảng dữ liệu (`SAN_PHAM`, `NHAP_HANG`, `BAN_HANG`, `HOA_DON_PDF`, `CAI_DAT`, …), thư mục ảo, metadata file PDF, script properties.
- **Firebase Storage**: file PDF hóa đơn gốc (không lưu base64 trong Firestore để tránh vượt giới hạn 1 MB/document).

Giao diện và **100% logic nghiệp vụ** được dùng lại nguyên trạng từ bản Google Apps Script (`../pink-mart/src/*.gs` → `app/*.gs`, `app/ui/*.html`): Dashboard, Sản phẩm, Nhập hàng, Bán hàng POS, Hóa đơn điện tử PDF, Nhà cung cấp, Khách hàng, Tồn kho, Báo cáo, Cài đặt, Hướng dẫn.

---

## 1. Cài đặt

Yêu cầu: **Node.js ≥ 18**, và **Java ≥ 11** nếu chạy Firestore Emulator (`java -version`).

```bash
cd pink-mart-firebase
npm install
cp .env.example .env
```

## 2. Chạy với Firebase Emulator (mặc định, không cần khóa)

Mở **2 cửa sổ terminal**:

```bash
# Cửa sổ 1: Firestore + Storage emulator
npm run emulators

# Cửa sổ 2: web localhost
npm start
```

Mở **http://127.0.0.1:8788**. Lần đầu chạy, hệ thống tự khởi tạo 14 sheet trống. Xem dữ liệu đang lưu tại **http://127.0.0.1:4000** (Emulator UI).

> Nếu máy chưa có Java, có thể tải JRE độc lập (không cần cài đặt hệ thống), ví dụ Adoptium Temurin JRE 21 macOS aarch64, rồi chạy emulator với `JAVA_HOME=<đường dẫn>/Contents/Home PATH=$JAVA_HOME/bin:$PATH npm run emulators`.

## 3. Chạy với dự án Firebase thật

1. Tạo project tại [Firebase Console](https://console.firebase.google.com/), bật **Cloud Firestore** và **Storage**.
2. Vào **Project settings → Service accounts → Generate new private key**, lưu file JSON (giữ riêng tư, không commit).
3. Cập nhật `.env`:

```env
FIREBASE_MODE=project
FIREBASE_PROJECT_ID=id-project-cua-ban
FIREBASE_STORAGE_BUCKET=id-project-cua-ban.appspot.com
GOOGLE_APPLICATION_CREDENTIALS=/đường/dẫn/serviceAccountKey.json
```

4. Chạy `npm start` → http://127.0.0.1:8788.

Service account cần vai trò **Firebase Admin SDK Administrator Service Agent** hoặc quyền `Cloud Datastore User` + `Storage Admin` trên project.

> `firestore.rules` và `storage.rules` trong thư mục này **mở thoáng để tiện thử nghiệm local** (backend dùng Firebase Admin SDK nên bỏ qua rules). Khi đưa dự án thật vào dùng nhiều người, hãy siết rules theo Firebase Auth và không mở public.

---

## 4. Đăng nhập / phân quyền

Giống bản `local-dev` hiện tại: **giả lập user local**, không dùng Firebase Auth.

- Mặc định `EMAIL=owner@pinkmart.vn` → **ADMIN** (đầy đủ quyền).
- Đổi vai trò khi gọi API qua header `X-PM-Email`, ví dụ:
  - `staff@pinkmart.vn` → STAFF (không xóa/hủy/điều chỉnh/cài đặt)
  - `guest@pinkmart.vn` → NONE (bị chặn `FORBIDDEN`)
- Trong trình duyệt, để thử STAFF/NONE chỉ cần đổi `EMAIL` trong `.env` rồi khởi động lại server.

## 5. Cấu trúc dữ liệu trên Firebase

| Firebase | Nội dung |
|---|---|
| `meta/config` | `activeId`, `seq` (bộ đếm mã tự động), `createdAt` |
| `meta/properties` | Script properties (`PINKMART_SHEET_ID`, `PINKMART_FOLDER_*`, …) |
| `sheets/<ssId>__<tên sheet>/` | 1 document + các con `chunks/0`, `chunks/1`, … (mỗi chunk tối đa 200 dòng / 350 KB; mỗi dòng lưu `{ v: [...] }` vì Firestore không cho mảng lồng nhau) |
| `folders/<id>` | Thư mục ảo `Thanh Tâm/HOA_DON_DAU_VAO/YYYY-MM`, … |
| `files/<id>` | Metadata PDF + `storagePath` + `contentSha` |
| `pinkmart-files/<id>_<tên>.pdf` | Nội dung file PDF gốc trên Firebase Storage |

Nội dung PDF được **nạp lười** từ Storage khi cần trích xuất/xem/tải; không giữ toàn bộ 10.000 PDF trong RAM và không lưu base64 vào Firestore.

## 6. Kiểm thử & dọn dẹp

```bash
npm run check   # 100 bài nghiệp vụ + 8 bài FirebaseStore + kiểm tra cú pháp
npm test        # chỉ chạy kiểm thử
```

Xóa sạch dữ liệu trên emulator/project (cần bật khóa an toàn):

```bash
ALLOW_RESET=1 npm run reset
```

### Nhập dữ liệu thật từ Google Sheets + Drive
`scripts/import-from-google.js` xóa sạch dữ liệu Firebase hiện tại rồi nạp nguyên dữ liệu từ
`Thanh Tâm – CƠ SỞ DỮ LIỆU` (14 sheet) và thư mục Drive `Thanh Tâm` (cây thư mục + 18 PDF):

```bash
node scripts/import-from-google.js
```

Nguồn xuất nằm ở `$PM_IMPORT_DIR` (mặc định thư mục tạm `pm-export`) gồm `sheets.json`, `tree.json`, `pdfs.json`.
File PDF được lưu nguyên byte vào Firebase Storage và ánh xạ `file_id` trong `HOA_DON_PDF` sang `file_<n>` để xem/tải qua `/files/<id>`, `/download/<id>`. Email quản trị được lấy từ `CAI_DAT.EMAIL_QUAN_TRI`.

---

## 7. Khác biệt với bản Google Apps Script

| Thành phần | Bản Apps Script | Bản localhost + Firebase |
|---|---|---|
| Bảng dữ liệu | Google Sheets | Firestore (`sheets/.../chunks`) |
| File PDF | Google Drive | Firebase Storage |
| Trích xuất text PDF | `09b_PdfText.gs` (chính) + Drive OCR (scanned, tùy chọn) | `09b_PdfText.gs` (chính); OCR qua Drive **không dùng** (không có Google Drive) |
| Xem trước / tải PDF | Link Drive | `/files/<id>` (inline) và `/download/<id>` |
| Đăng nhập | `Session.getActiveUser()` | Email giả lập qua `EMAIL` / header `X-PM-Email` |
| Lịch sử kho, công nợ, báo cáo, xuất Excel, backup JSON | Giữ nguyên | Giữ nguyên |

Toàn bộ mã nguồn `.gs` nằm trong `app/`; nếu cập nhật bản gốc, đồng bộ lại bằng:

```bash
cp ../pink-mart/src/*.gs app/
cp ../pink-mart/src/ui/*.html app/ui/
```
# Thanhtam_quanlycuahang
