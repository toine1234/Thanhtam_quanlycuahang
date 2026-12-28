# Deploy web (Firebase project thật) cho Thanh Tâm

App này là Node server (`server.js`) dùng Firebase Admin + Firestore.
Để public "ai cũng xem được", nên chạy với `READ_ONLY=1`.

## Bạn muốn dùng MIỄN PHÍ (không bật Firebase Storage)?
Được. Đặt `FILE_STORAGE=firestore` để lưu file PDF hóa đơn trực tiếp trong Firestore (không cần Firebase Storage / không cần gói Blaze cho Storage).

- Phù hợp khi PDF nhỏ (hóa đơn của bạn hiện ~90KB–300KB/file, tổng 18 file ~2.5MB) => nằm gọn trong hạn mức Firestore miễn phí (Spark).
- Lưu ý: Firestore giới hạn 1MB/document, code đã tự chia chunk nên PDF < ~900KB là an toàn; nếu sau này có PDF rất lớn thì nên chuyển sang Storage.

## Chuẩn bị (1 lần)
1. Tạo Firebase project (Firebase Console), bật **Firestore Database**.
   - Nếu dùng `FILE_STORAGE=firestore` (miễn phí): **KHÔNG cần** bật Storage.
   - Nếu dùng `FILE_STORAGE=storage`: bật Storage (có thể yêu cầu gói Blaze).
2. Tạo Service Account JSON (Project settings > Service accounts > Generate new private key).
3. Đăng nhập CLI:
   ```bash
   cd /Users/sarahtruc/Documents/pink-mart-firebase
   npx firebase-tools login
   ```

## (Quan trọng) Đưa dữ liệu thật hiện tại lên Firebase project thật
Dữ liệu bạn đang xem ở local nằm trên **Firebase emulator**. Web public phải dùng **Firebase project thật**.
Chạy 1 lần (cần file export có sẵn ở `/private/var/folders/v9/njgnqfkd4zgd0f3337v40t4r0000gn/T/opencode/pm-export/`):

```bash
cd /Users/sarahtruc/Documents/pink-mart-firebase
FIREBASE_MODE=project \
FILE_STORAGE=firestore \
FIREBASE_PROJECT_ID=<your-project-id> \
GOOGLE_APPLICATION_CREDENTIALS=/absolute/path/service-account.json \
node scripts/import-from-google.js
```

## Chạy thử local với project thật
```bash
export FIREBASE_MODE=project
export FILE_STORAGE=firestore
export FIREBASE_PROJECT_ID=<your-project-id>
export GOOGLE_APPLICATION_CREDENTIALS=/absolute/path/service-account.json
export READ_ONLY=1
export PORT=8788
npm start
# mở http://127.0.0.1:8788
```

## Deploy public (Cách B – host Node miễn phí, khuyến nghị Render)

Repo đã có `Dockerfile` (dễ deploy nhất). Mình đã đặt server lắng nghe `0.0.0.0` và dùng biến `PORT` của nền tảng.

### B1. Đưa code lên GitHub (private repo)
```bash
cd /Users/sarahtruc/Documents/pink-mart-firebase
git init
git add .
git commit -m "Thanh Tam web"
# tạo repo GitHub private rồi:
# git remote add origin <repo-url>
# git push -u origin main
```
> Không commit `.env` / file service account JSON (đã có trong `.gitignore`).

### B2. Tạo Web Service trên Render
1. Vào https://render.com → New + → **Web Service** → kết nối repo GitHub.
2. Chọn runtime **Docker** (Render sẽ dùng `Dockerfile`).
3. Chọn plan **Free** (nếu còn).
4. Thêm Environment Variables:
   - `FIREBASE_MODE` = `project`
   - `FILE_STORAGE` = `firestore`
   - `FIREBASE_PROJECT_ID` = `<your-project-id>`
   - `FIREBASE_SERVICE_ACCOUNT_JSON` = *(dán toàn bộ nội dung file service-account JSON trên 1 dòng)*
   - `READ_ONLY` = `1` (chỉ xem) **hoặc** `PUBLIC_EDIT` = `1` (ai có link cũng chỉnh sửa được)
   - `PINKMART_NO_AUTOSEED` = `1`
   - `EMAIL` = `tranthuythanhtruc2003@gmail.com` (email quản trị mặc định)
5. Deploy. Render sẽ cấp URL public dạng `https://...onrender.com`.

### Lưu ý Render free
- Service free có thể “ngủ” khi không có truy cập (lần mở đầu sẽ chậm).
- Dữ liệu nằm trên Firestore (đã import ở bước 3), nên không bị mất khi service ngủ.

## (Tuỳ chọn) Cloud Run
```bash
gcloud auth login
gcloud config set project <your-project-id>
gcloud run deploy thanh-tam \
  --source . \
  --region asia-southeast1 \
  --allow-unauthenticated \
  --set-env-vars FIREBASE_MODE=project,FILE_STORAGE=firestore,FIREBASE_PROJECT_ID=<your-project-id>,READ_ONLY=1
```
Cấp quyền service account runtime: **Cloud Datastore User** (Firestore).

## Lưu ý bảo mật
- `READ_ONLY=1` chặn các thao tác ghi/xóa qua API (phù hợp khi public).
- Không commit service account JSON / `.env`.
- Nếu cần cho phép chỉnh sửa trên web public, phải thêm đăng nhập thật (Firebase Auth) trước.
