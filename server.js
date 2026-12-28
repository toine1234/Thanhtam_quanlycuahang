#!/usr/bin/env node
/**
 * PINK MART – Phiên bản chạy trên localhost, lưu dữ liệu tại Firebase
 * (Firestore cho bảng dữ liệu + Firebase Storage cho file PDF hóa đơn).
 *
 *   npm run emulators   # khởi chạy Firebase Emulator Suite (Firestore + Storage)
 *   npm start           # chạy web tại http://localhost:8788 (nối emulator)
 *   FIREBASE_MODE=project GOOGLE_APPLICATION_CREDENTIALS=/path/key.json npm start
 *   ALLOW_RESET=1 npm run reset
 */

'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

// Nạp .env nếu có (không ghi đè biến đã đặt trên command line)
(function loadDotEnv() {
  const envPath = path.join(__dirname, '.env');
  if (!fs.existsSync(envPath)) return;
  fs.readFileSync(envPath, 'utf8').split(/\r?\n/).forEach(line => {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m || line.trim().startsWith('#')) return;
    const val = m[2].replace(/^["']|["']$/g, '');
    if (process.env[m[1]] === undefined) process.env[m[1]] = val;
  });
})();

const MODE = String(process.env.FIREBASE_MODE || 'emulator').toLowerCase();
const PROJECT_ID = process.env.FIREBASE_PROJECT_ID || 'pink-mart-local';
const FILE_STORAGE = String(process.env.FILE_STORAGE || 'storage').toLowerCase(); // storage | firestore
const STORAGE_BUCKET = process.env.FIREBASE_STORAGE_BUCKET ||
  (FILE_STORAGE === 'storage' ? (PROJECT_ID + '.appspot.com') : '');
const PORT = Number(process.env.PORT || 8788);
const HOST = process.env.HOST || '0.0.0.0';
const DEFAULT_EMAIL = process.env.EMAIL || 'owner@pinkmart.vn';
const WITH_DEMO = process.env.PINKMART_DEMO === '1';
// Chế độ project (dữ liệu thật) KHÔNG BAO GIỜ tự khởi tạo để tránh ghi đè dữ liệu đã import.
const AUTO_SEED = process.env.PINKMART_NO_AUTOSEED !== '1' && MODE !== 'project';
const READ_ONLY = process.env.READ_ONLY === '1';

// Khi PUBLIC_EDIT=1 (web public ai cũng chỉnh sửa được), chỉ chặn các action nguy hiểm.
// Mặc định (không đặt PUBLIC_EDIT): khóa ghi như trước (READ_ONLY=1) để chỉ xem.
const PUBLIC_EDIT = process.env.PUBLIC_EDIT === '1';
const BLOCKED_IN_PUBLIC = new Set([
  'settings.save','setup.reset','setup.initialize','backup.run','admin.reset'
]);

// Phải đặt biến môi trường emulator TRƯỚC khi nạp firebase-admin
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
const { FirebaseStore } = require('./firebase-store');
const { PinkMartRuntime } = require('./runtime/gas-mock');

const UI_DIR = path.join(__dirname, 'app', 'ui');
const APP_DIR = path.join(__dirname, 'app');
const MAX_BODY = 80 * 1024 * 1024;

function initFirebaseApp() {
  if (admin.apps.length) return admin.app();
  const opts = { projectId: PROJECT_ID };
  if (STORAGE_BUCKET) opts.storageBucket = STORAGE_BUCKET;
  if (MODE === 'project') {
    const keyPath = process.env.GOOGLE_APPLICATION_CREDENTIALS;
    const inline = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    const inlineB64 = process.env.FIREBASE_SERVICE_ACCOUNT_BASE64;
    if (inline) {
      opts.credential = admin.credential.cert(JSON.parse(inline));
    } else if (inlineB64) {
      const json = Buffer.from(inlineB64, 'base64').toString('utf8');
      opts.credential = admin.credential.cert(JSON.parse(json));
    } else if (keyPath) {
      if (!fs.existsSync(keyPath)) throw new Error('Không tìm thấy file service account: ' + keyPath);
      opts.credential = admin.credential.cert(JSON.parse(fs.readFileSync(keyPath, 'utf8')));
    } else {
      throw new Error('Chế độ project cần GOOGLE_APPLICATION_CREDENTIALS (đường dẫn file JSON) hoặc FIREBASE_SERVICE_ACCOUNT_JSON.');
    }
  }
  return admin.initializeApp(opts);
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body)
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', chunk => {
      size += chunk.length;
      if (size > MAX_BODY) { reject(new Error('Payload quá lớn')); req.destroy(); return; }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function readUiFile(name) {
  return fs.readFileSync(path.join(UI_DIR, name + '.html'), 'utf8');
}

function renderPage() {
  let html = fs.readFileSync(path.join(UI_DIR, 'index.html'), 'utf8');
  let guard = 0;
  while (/<\?!=?\s*include\(['"]([\w-]+)['"]\);?\s*\?>/.test(html) && guard < 50) {
    html = html.replace(/<\?!=?\s*include\(['"]([\w-]+)['"]\);?\s*\?>/g, (_, name) => {
      try { return readUiFile(name); } catch (e) { return '<!-- missing include: ' + name + ' -->'; }
    });
    guard++;
  }
  const now = new Intl.DateTimeFormat('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh', dateStyle: 'short', timeStyle: 'medium'
  }).format(new Date());
  return html
    .replace(/<\?=\s*appName\s*\?>/g, 'Thanh Tâm')
    .replace(/<\?=\s*appVersion\s*\?>/g, 'Firebase Local 1.0')
    .replace(/<\?=\s*bootTime\s*\?>/g, now)
    .replace(/window\.PINKMART_LOCAL\s*=\s*false\s*;?/g, 'window.PINKMART_LOCAL = true;');
}

async function main() {
  const fbApp = initFirebaseApp();
  const store = new FirebaseStore(fbApp, { storageBucket: STORAGE_BUCKET, fileStorage: FILE_STORAGE });
  await store.init();
  const runtime = new PinkMartRuntime({ store, appDir: APP_DIR, uiDir: UI_DIR, email: DEFAULT_EMAIL });

  if (!runtime.isConfigured() && AUTO_SEED) {
    const res = runtime.initialize({ withDemo: WITH_DEMO });
    await store.flush();
    console.log(WITH_DEMO ? '• Đã khởi tạo dữ liệu mẫu trên Firebase.' : '• Đã khởi tạo dữ liệu trống trên Firebase.');
    if (!res.ok) console.error('Không khởi tạo được:', res.error);
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://' + HOST);
    const pathname = decodeURIComponent(url.pathname);
    try {
      if (req.method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
        const html = renderPage();
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'Content-Length': Buffer.byteLength(html)
        });
        res.end(html);
        return;
      }

      if (req.method === 'GET' && pathname === '/api/health') {
        await store.flush();
        sendJson(res, 200, {
          ok: true,
          data: Object.assign({ mode: MODE, projectId: PROJECT_ID, storageBucket: STORAGE_BUCKET, fileStorage: FILE_STORAGE }, runtime.getStats())
        });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/reset') {
        if (process.env.ALLOW_RESET !== '1') { sendJson(res, 403, { ok: false, error: { code: 'FORBIDDEN', message: 'Reset bị tắt. Cần ALLOW_RESET=1.' } }); return; }
        await store.reset();
        try { vm.runInContext('__rowsCache = {}; __settingsCache = null;', runtime.context); } catch (e) {}
        if (AUTO_SEED) { runtime.initialize({ withDemo: WITH_DEMO }); await store.flush(); }
        sendJson(res, 200, { ok: true, data: { reset: true } });
        return;
      }

      if (req.method === 'POST' && pathname === '/api') {
        const raw = await readBody(req);
        let payload = {};
        if (raw.length) {
          try { payload = JSON.parse(raw.toString('utf8')); } catch (e) {
            sendJson(res, 400, { ok: false, error: { code: 'BAD_JSON', message: 'Dữ liệu gửi lên không hợp lệ.' } });
            return;
          }
        }
        const action = String(payload.action || '');
        const body = payload.payload || payload.data || {};

        // Vai trò giả lập cho local: mặc định ADMIN, đổi bằng header X-PM-Email
        const headerEmail = String(req.headers['x-pm-email'] || '').trim();
        runtime.email = headerEmail || DEFAULT_EMAIL;

        const readOnlyAllowed = new Set([
          'bootstrap','dashboard.stats','categories.list','products.list','products.get','suppliers.list','suppliers.get',
          'customers.list','customers.get','purchases.list','purchases.get','sales.list','sales.get','sales.receipt',
          'inventory.list','inventory.movements','invoices.list','invoices.get','invoices.extract','reports.run','reports.export',
          'expenses.list','settings.get','ui.pages','health'
        ]);
        if (PUBLIC_EDIT) {
          if (BLOCKED_IN_PUBLIC.has(action)) {
            sendJson(res, 403, { ok: false, error: { code: 'FORBIDDEN', message: 'Chức năng này bị khóa trên bản web công khai.' } });
            return;
          }
        } else if (READ_ONLY) {
          if (!readOnlyAllowed.has(action)) {
            sendJson(res, 403, { ok: false, error: { code: 'READ_ONLY', message: 'Trang web đang ở chế độ chỉ xem. Không thể thay đổi dữ liệu.' } });
            return;
          }
        }

        await store.flush();
        if (body && body.fileId) await store.preloadFileContent(body.fileId);
        const result = runtime.call(action, body);
        await store.flush();
        sendJson(res, 200, result);
        return;
      }

      const fileMatch = pathname.match(/^\/(files|download)\/([A-Za-z0-9_-]+)$/);
      if (req.method === 'GET' && fileMatch) {
        const disposition = fileMatch[1] === 'download' ? 'attachment' : 'inline';
        const buf = await store.getFileBuffer(fileMatch[2]);
        if (!buf) { res.writeHead(404); res.end('File not found'); return; }
        const rec = store.data.files[fileMatch[2]] || {};
        res.writeHead(200, {
          'Content-Type': rec.mimeType || 'application/pdf',
          'Content-Disposition': disposition + '; filename*=UTF-8\'\'' + encodeURIComponent(rec.name || 'invoice.pdf'),
          'Content-Length': buf.length,
          'Cache-Control': 'private, no-store'
        });
        res.end(buf);
        return;
      }

      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
    } catch (e) {
      console.error('[server]', e);
      sendJson(res, 500, { ok: false, error: { code: 'SERVER_ERROR', message: e && e.message ? e.message : String(e) } });
    }
  });

  server.listen(PORT, HOST, () => {
    console.log('• Thanh Tâm (Firebase) chạy tại http://' + HOST + ':' + PORT);
    console.log('• Chế độ: ' + MODE + ' | Project: ' + PROJECT_ID + ' | Bucket: ' + (STORAGE_BUCKET || '(mặc định)'));
    console.log('• Firestore: ' + (process.env.FIRESTORE_EMULATOR_HOST || '(thật)') +
      ' | Storage: ' + (process.env.FIREBASE_STORAGE_EMULATOR_HOST || '(thật)'));
    console.log('• User mặc định: ' + DEFAULT_EMAIL + ' (đổi vai trò qua header X-PM-Email khi gọi /api)');
    if (PUBLIC_EDIT) console.log('• PUBLIC_EDIT=1: ai có link cũng có thể chỉnh sửa (đã chặn action nguy hiểm).');
    else if (READ_ONLY) console.log('• READ_ONLY=1: web đang ở chế độ chỉ xem.');
  });
}

main().catch(err => {
  console.error('\nKhông khởi động được: ' + (err && err.message ? err.message : String(err)));
  if (MODE === 'emulator') {
    console.error('Hãy chạy `npm run emulators` ở cửa sổ khác trước, hoặc dùng FIREBASE_MODE=project với service account.\n');
  }
  process.exit(1);
});
