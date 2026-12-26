#!/usr/bin/env node
/**
 * Xóa sạch dữ liệu hiện tại trên Firebase local và nhập dữ liệu thật từ
 * Google Sheets "Thanh Tâm – CƠ SỞ DỮ LIỆU" + thư mục Drive "Thanh Tâm".
 *
 * Dữ liệu nguồn được xuất qua endpoint đọc-only tạm (xem README mục "Nhập dữ liệu thật"):
 *   $PM_IMPORT_DIR/sheets.json  – toàn bộ 14 sheet
 *   $PM_IMPORT_DIR/tree.json    – cây thư mục + danh sách file PDF trên Drive
 *   $PM_IMPORT_DIR/pdfs.json    – base64 nội dung từng PDF (theo Drive file ID)
 *
 * Chạy: node scripts/import-from-google.js
 */

'use strict';

const fs = require('fs');
const path = require('path');

// Nạp .env nếu có
(function loadDotEnv() {
  const envPath = path.join(__dirname, '..', '.env');
  if (!fs.existsSync(envPath)) return;
  fs.readFileSync(envPath, 'utf8').split(/\r?\n/).forEach(line => {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m || line.trim().startsWith('#')) return;
    if (process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  });
})();

const MODE = String(process.env.FIREBASE_MODE || 'emulator').toLowerCase();
const PROJECT_ID = process.env.FIREBASE_PROJECT_ID || 'pink-mart-local';
const FILE_STORAGE = String(process.env.FILE_STORAGE || 'storage').toLowerCase(); // storage | firestore
const STORAGE_BUCKET = process.env.FIREBASE_STORAGE_BUCKET ||
  (FILE_STORAGE === 'storage' ? (PROJECT_ID + '.appspot.com') : '');
if (MODE === 'emulator') {
  process.env.FIRESTORE_EMULATOR_HOST = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080';
  process.env.FIREBASE_STORAGE_EMULATOR_HOST = process.env.FIREBASE_STORAGE_EMULATOR_HOST || '127.0.0.1:9199';
  process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || PROJECT_ID;
} else {
  // Quan trọng: .env local có thể chứa địa chỉ emulator; trong chế độ project phải xóa bỏ
  // để firebase-admin không âm thầm ghi vào emulator thay vì Firestore thật.
  delete process.env.FIRESTORE_EMULATOR_HOST;
  delete process.env.FIREBASE_STORAGE_EMULATOR_HOST;
}

const admin = require('firebase-admin');
const { FirebaseStore } = require('../firebase-store');
const { PinkMartRuntime, extractPdfText } = require('../runtime/gas-mock');

const IMPORT_DIR = process.env.PM_IMPORT_DIR ||
  '/private/var/folders/v9/njgnqfkd4zgd0f3337v40t4r0000gn/T/opencode/pm-export';
const APP_DIR = path.join(__dirname, '..', 'app');
const UI_DIR = path.join(APP_DIR, 'ui');

function initFirebaseApp() {
  if (admin.apps.length) return admin.app();
  const opts = { projectId: PROJECT_ID };
  if (STORAGE_BUCKET) opts.storageBucket = STORAGE_BUCKET;
  if (MODE === 'project') {
    const keyPath = process.env.GOOGLE_APPLICATION_CREDENTIALS;
    const inline = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    if (inline) opts.credential = admin.credential.cert(JSON.parse(inline));
    else if (keyPath) opts.credential = admin.credential.cert(JSON.parse(fs.readFileSync(keyPath, 'utf8')));
    else throw new Error('FIREBASE_MODE=project cần GOOGLE_APPLICATION_CREDENTIALS');
  }
  return admin.initializeApp(opts);
}

async function main() {
  const sheetsExport = JSON.parse(fs.readFileSync(path.join(IMPORT_DIR, 'sheets.json'), 'utf8'));
  const treeExport = JSON.parse(fs.readFileSync(path.join(IMPORT_DIR, 'tree.json'), 'utf8'));
  const pdfsExport = JSON.parse(fs.readFileSync(path.join(IMPORT_DIR, 'pdfs.json'), 'utf8'));
  if (!sheetsExport.ok || !treeExport.ok) throw new Error('File xuất dữ liệu không hợp lệ');

  const store = new FirebaseStore(initFirebaseApp(), { storageBucket: STORAGE_BUCKET, fileStorage: FILE_STORAGE });
  await store.init();
  await store.reset();
  console.log('• Đã xóa sạch dữ liệu hiện tại trên Firebase (' + MODE + ').');

  const driveToLocal = {};
  let fldSeq = 0, fileSeq = 0;

  // 1. Thư mục ảo từ Drive (giữ nguyên cấu trúc + tên tháng YYYY-MM)
  treeExport.items.filter(x => String(x.mimeType).indexOf('folder') >= 0).forEach(item => {
    const localId = 'fld_' + (++fldSeq);
    driveToLocal[item.id] = localId;
    store.data.folders[localId] = {
      id: localId, name: item.name, parentId: driveToLocal[item.parents[0]] || null
    };
  });

  // 2. File PDF gốc từ Drive -> Firebase Storage
  let missingPdf = 0;
  treeExport.items.filter(x => x.mimeType === 'application/pdf').forEach(item => {
    const localId = 'file_' + (++fileSeq);
    driveToLocal[item.id] = localId;
    const payload = pdfsExport[item.id];
    if (!payload || !payload.base64) {
      missingPdf++;
      console.warn('  ⚠ Thiếu nội dung PDF: ' + item.name);
    }
    store.data.files[localId] = {
      id: localId, name: item.name, mimeType: item.mimeType,
      content: payload ? payload.base64 : '',
      text: payload ? extractPdfText(Buffer.from(payload.base64, 'base64')) : '',
      folderId: driveToLocal[item.parents[0]] || null,
      trashed: false, createdAt: new Date().toISOString(), storagePath: ''
    };
  });

  // 3. 14 sheet từ Google Sheets; thay file_id/URL Drive bằng file local
  const ssId = 'ss_1';
  const sheets = sheetsExport.sheets.map(sh => {
    if (sh.name !== 'HOA_DON_PDF') return { name: sh.name, values: sh.values };
    const h = sh.values[0] || [];
    const iFileId = h.indexOf('file_id');
    const iFileUrl = h.indexOf('file_url');
    const values = sh.values.map((row, idx) => {
      if (!idx || iFileId < 0) return row;
      const copy = row.slice();
      const driveId = String(copy[iFileId] || '').trim();
      const localId = driveToLocal[driveId];
      if (localId) {
        copy[iFileId] = localId;
        if (iFileUrl >= 0) copy[iFileUrl] = '/files/' + localId;
      } else if (driveId) {
        console.warn('  ⚠ Hóa đơn ' + copy[0] + ' trỏ tới file Drive không có trong bản xuất: ' + driveId);
      }
      return copy;
    });
    return { name: sh.name, values: values };
  });
  store.data.spreadsheets[ssId] = { id: ssId, name: 'Thanh Tâm – CƠ SỞ DỮ LIỆU', sheets: sheets };
  store.data.activeId = ssId;
  store.data.seq = 10000;

  // 4. Script properties
  const rootName = 'Thanh Tâm';
  const findFolder = name => Object.values(store.data.folders).find(f => f.name === name);
  store.props = {
    PINKMART_SHEET_ID: ssId,
    PINKMART_DRIVE_ROOT_ID: (findFolder(rootName) || {}).id || '',
    PINKMART_FOLDER_HOA_DON_DAU_VAO: (findFolder('HOA_DON_DAU_VAO') || {}).id || '',
    PINKMART_FOLDER_HOA_DON_DAU_RA: (findFolder('HOA_DON_DAU_RA') || {}).id || '',
    PINKMART_FOLDER_BAO_CAO: (findFolder('BAO_CAO') || {}).id || '',
    PINKMART_FOLDER_BACKUP: (findFolder('BACKUP') || {}).id || '',
    PINKMART_SETUP_AT: '2026-12-25',
    PINKMART_SCHEMA_REV: '3'
  };

  store.save();
  await store.flush();
  console.log('• Đã nhập: ' + sheets.length + ' sheet, ' +
    Object.keys(store.data.folders).length + ' thư mục, ' +
    Object.keys(store.data.files).length + ' file PDF' + (missingPdf ? ' (' + missingPdf + ' thiếu nội dung)' : '') + '.');

  // 5. Kiểm tra bằng chính API của ứng dụng (dùng email quản trị lấy từ CAI_DAT)
  const caiDat = sheets.find(s => s.name === 'CAI_DAT');
  const adminRow = caiDat && caiDat.values.find(r => r[0] === 'EMAIL_QUAN_TRI');
  const adminEmail = String(process.env.EMAIL || (adminRow && adminRow[1] || '')).split(',')[0].trim() || 'owner@pinkmart.vn';
  const rt = new PinkMartRuntime({ store, appDir: APP_DIR, uiDir: UI_DIR, email: adminEmail });
  const boot = rt.call('bootstrap', {});
  if (!boot.ok) throw new Error('bootstrap sau khi nhập lỗi: ' + JSON.stringify(boot.error));
  const inv = rt.call('invoices.list', { pageSize: 10 });
  const dash = rt.call('dashboard.get', { mode: 'thang_nay' });
  console.log('• Tên cửa hàng:', boot.data.shop.ten_cua_hang, '| ADMIN:', boot.data.can.admin);
  console.log('• Số dòng sheet:', JSON.stringify(rt.getStats().rows));
  console.log('• Hóa đơn PDF:', inv.data.total, '| Dashboard OK:', !!(dash.ok && dash.data.kpis));
  console.log('• Mẫu file liên kết:', inv.data.items[0] && inv.data.items[0].file_id,
    inv.data.items[0] && inv.data.items[0].ten_file);
}

main().catch(err => { console.error('\nLỖI NHẬP DỮ LIỆU:', err); process.exit(1); });
