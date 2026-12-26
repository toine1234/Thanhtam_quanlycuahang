#!/usr/bin/env node
/**
 * Kiểm thử FirebaseStore + toàn bộ nghiệp vụ .gs trên nền Firebase (không cần emulator/Java).
 * Dùng bản mô phỏng Firebase Admin (Firestore + Storage) trong bộ nhớ để kiểm tra
 * đọc/ghi, chunk sheet, tải PDF từ Storage và khôi phục sau khi khởi động lại.
 */

'use strict';

const assert = require('assert');
const path = require('path');
const { FirebaseStore } = require('../firebase-store');
const { PinkMartRuntime, makeSimplePdf } = require('../runtime/gas-mock');

/* ---------------- Firebase Admin stub (in-memory) ---------------- */

function createFakeFirebase() {
  const docs = new Map();    // fullPath -> data
  const objects = new Map(); // storagePath -> Buffer

  function joinPath() { return Array.prototype.slice.call(arguments).filter(Boolean).join('/'); }

  class DocRef {
    constructor(segments) {
      this.segments = segments;
      this.id = segments[segments.length - 1] || '';
      this.parent = segments.length > 1
        ? { id: segments[segments.length - 2], path: joinPath.apply(null, segments.slice(0, -1)) }
        : null;
      this.path = joinPath.apply(null, segments);
    }
    collection(name) { return new CollectionRef(this.segments.concat([name])); }
    async get() {
      const data = docs.get(this.path);
      return { id: this.id, exists: data !== undefined, data: () => data ? JSON.parse(JSON.stringify(data)) : undefined, ref: this };
    }
    async set(data) { docs.set(this.path, JSON.parse(JSON.stringify(data))); }
    async delete() { docs.delete(this.path); }
  }

  class CollectionRef {
    constructor(segments) { this.segments = segments; this.path = joinPath.apply(null, segments); }
    doc(id) { return new DocRef(this.segments.concat([String(id)])); }
    async get() {
      const prefix = this.path + '/';
      const list = [];
      for (const [p, data] of docs.entries()) {
        if (!p.startsWith(prefix)) continue;
        const rest = p.slice(prefix.length).split('/');
        if (rest.length === 1) list.push({ id: rest[0], data: () => JSON.parse(JSON.stringify(data)), ref: new DocRef(this.segments.concat(rest)) });
      }
      return { docs: list, forEach(fn) { list.forEach(fn); } };
    }
  }

  class GroupRef {
    constructor(segment) { this.segment = segment; }
    async get() {
      const list = [];
      for (const [p, data] of docs.entries()) {
        const parts = p.split('/');
        if (parts.length === 4 && parts[2] === this.segment) {
          list.push({
            id: parts[3],
            data: () => JSON.parse(JSON.stringify(data)),
            ref: { path: p, parent: { parent: { id: parts[1], path: joinPath(parts[0], parts[1]) } } }
          });
        }
      }
      return { docs: list, forEach(fn) { list.forEach(fn); } };
    }
  }

  class Batch {
    constructor() { this.ops = []; }
    set(ref, data) { this.ops.push(['set', ref, JSON.parse(JSON.stringify(data))]); return this; }
    delete(ref) { this.ops.push(['delete', ref]); return this; }
    async commit() {
      for (const op of this.ops) {
        if (op[0] === 'set') docs.set(op[1].path, op[2]);
        else docs.delete(op[1].path);
      }
    }
  }

  const firestore = {
    collection(name) { return new CollectionRef([name]); },
    collectionGroup(name) { return new GroupRef(name); },
    batch() { return new Batch(); }
  };

  const storage = {
    bucket() {
      return {
        file(objectPath) {
          return {
            async save(buf) { objects.set(objectPath, Buffer.from(buf)); },
            async download() {
              if (!objects.has(objectPath)) throw new Error('Object not found: ' + objectPath);
              return [Buffer.from(objects.get(objectPath))];
            },
            async delete() { objects.delete(objectPath); }
          };
        },
        async getFiles() {
          return [Array.from(objects.keys()).map(p => ({ name: p, async delete() { objects.delete(p); } }))];
        }
      };
    }
  };

  return {
    firestore,
    storage,
    stats() { return { docs: docs.size, objects: objects.size, docPaths: Array.from(docs.keys()), objectPaths: Array.from(objects.keys()) }; }
  };
}

/* ---------------- Kiểm thử ---------------- */

let passed = 0;
function check(name, fn) {
  return Promise.resolve().then(fn).then(() => { passed++; console.log('  ✓ ' + name); });
}

async function main() {
  const fake = createFakeFirebase();
  const appDir = path.join(__dirname, '..', 'app');
  const uiDir = path.join(appDir, 'ui');
  const adminApp = { firestore: () => fake.firestore, storage: () => fake.storage };

  let store = new FirebaseStore(adminApp, { storageBucket: 'pink-mart-test.appspot.com' });
  await store.init();
  let rt = new PinkMartRuntime({ store, appDir, uiDir, email: 'owner@pinkmart.vn' });

  const ok = (action, payload) => {
    const r = rt.call(action, payload || {});
    if (!r.ok) throw new Error(action + ': ' + (r.error && r.error.message));
    return r.data;
  };

  await check('khởi tạo hệ thống & lưu cấu hình lên Firestore', async () => {
    const init = ok('setup.initialize', { withDemo: false });
    assert.ok(init);
    await store.flush();
    assert.ok(store.props.PINKMART_SHEET_ID, 'Phải có SHEET_ID trong properties');
    assert.ok(fake.stats().docPaths.includes('meta/properties'));
  });

  await check('tải lại Store từ Firebase vẫn giữ nguyên cấu hình & sheets', async () => {
    store = new FirebaseStore(adminApp, { storageBucket: 'pink-mart-test.appspot.com' });
    await store.init();
    rt = new PinkMartRuntime({ store, appDir, uiDir, email: 'owner@pinkmart.vn' });
    assert.strictEqual(rt.isConfigured(), true);
    const boot = ok('bootstrap', {});
    assert.strictEqual(boot.shop.ten_cua_hang, 'Thanh Tâm');
    assert.ok(boot.can.admin);
  });

  await check('tạo danh mục, nhà cung cấp, sản phẩm & đọc lại sau reload', async () => {
    ok('categories.save', { ten_danh_muc: 'Nước giải khát' });
    ok('suppliers.save', { ten_ncc: 'Công ty TNHH Thử Nghiệm', ma_so_thue: '0310471746' });
    const p = ok('products.save', { ten_sp: 'Trà xanh chai 455ml', don_vi_tinh: 'Chai', gia_nhap: 5000, gia_ban: 7000, ton_kho: 0 });
    assert.ok(p.ma_sp);
    await store.flush();
    store = new FirebaseStore(adminApp, { storageBucket: 'pink-mart-test.appspot.com' });
    await store.init();
    rt = new PinkMartRuntime({ store, appDir, uiDir, email: 'owner@pinkmart.vn' });
    assert.strictEqual(ok('products.list', {}).items.length, 1);
    assert.strictEqual(ok('suppliers.list', {}).items.length, 1);
    assert.strictEqual(ok('categories.list', {}).items.length, 1);
  });

  const pdfBuffer = makeSimplePdf(['HOA DON TEST FIREBASE', 'So hoa don: FB0001', 'Ngay lap: 20/12/2026', 'Tong tien: 104400']);
  const pdfB64 = pdfBuffer.toString('base64');

  await check('upload PDF hóa đơn -> lưu file lên Firebase Storage + thư mục theo tháng', async () => {
    const inv = ok('invoices.upload', {
      loai: 'DAU_VAO', base64: pdfB64, fileName: 'fb.pdf', mimeType: 'application/pdf',
      meta: { so_hoa_don: 'FB0001', ky_hieu: 'C26TAA', ngay_lap: '2026-12-20', tong_tien_thanh_toan: 104400 }
    });
    assert.ok(inv.file_id && inv.file_id.startsWith('file_'));
    const rec = store.data.files[inv.file_id];
    const folder = store.data.folders[rec.folderId];
    assert.strictEqual(folder.name, '2026-12');
    assert.strictEqual(store.data.folders[folder.parentId].name, 'HOA_DON_DAU_VAO');
    await store.flush();
    assert.ok(fake.stats().objectPaths.some(p => p.includes(inv.file_id)), 'PDF phải nằm trong Firebase Storage');
    const fileDoc = fake.stats().docPaths.filter(p => p === 'files/' + inv.file_id);
    assert.ok(fileDoc.length === 1, 'Metadata file phải nằm trong Firestore');
  });

  await check('đọc lại PDF từ Firebase Storage sau khi khởi động lại store', async () => {
    const inv = ok('invoices.list', { q: 'FB0001', pageSize: 10 }).items[0];
    store = new FirebaseStore(adminApp, { storageBucket: 'pink-mart-test.appspot.com' });
    await store.init();
    rt = new PinkMartRuntime({ store, appDir, uiDir, email: 'owner@pinkmart.vn' });
    assert.strictEqual(store.data.files[inv.file_id].content, '', 'Nội dung phải nạp lười từ Storage');
    const buf = await store.getFileBuffer(inv.file_id);
    assert.ok(buf && buf.length > 50);
    await store.preloadFileContent(inv.file_id); // server.js làm việc này trước khi gọi API
    const extract = ok('invoices.extract', { fileId: inv.file_id });
    assert.ok(extract && extract.source);
  });

  await check('sắp xếp file cũ vào thư mục con theo tháng, không mất nội dung', async () => {
    const inv = ok('invoices.upload', {
      loai: 'DAU_RA', base64: pdfB64, fileName: 'legacy.pdf', mimeType: 'application/pdf',
      meta: { so_hoa_don: 'FB0002', ngay_lap: '2026-10-05', tong_tien_thanh_toan: 22000 }
    });
    const parentId = Object.values(store.data.folders).find(f => f.name === 'HOA_DON_DAU_RA').id;
    store.data.files[inv.file_id].folderId = parentId;
    store.save();
    await store.flush();
    const r = ok('invoices.organizeFolders', {});
    assert.ok(r.moved >= 1);
    const dest = store.data.folders[store.data.files[inv.file_id].folderId];
    assert.strictEqual(dest.name, '2026-10');
    const buf = await store.getFileBuffer(inv.file_id);
    assert.strictEqual(buf.toString('base64'), pdfB64, 'Nội dung PDF không đổi sau khi di chuyển');
  });

  await check('bán hàng & cộng trừ tồn kho hoạt động bình thường trên Firebase', async () => {
    ok('products.save', { ten_sp: 'Nước mắm 500ml', don_vi_tinh: 'Chai', gia_nhap: 20000, gia_ban: 25000, ton_kho: 10 });
    const prods = ok('products.list', {}).items;
    const p = prods.find(x => x.ten_sp === 'Nước mắm 500ml');
    ok('sales.create', {
      items: [{ ma_sp: p.ma_sp, ten_sp: p.ten_sp, so_luong: 2, don_gia: 25000 }],
      thanh_toan: 50000, phuong_thuc: 'TIEN_MAT'
    });
    assert.strictEqual(ok('products.get', { ma_sp: p.ma_sp }).ton_kho, 8);
    const dash = ok('dashboard.get', { mode: 'thang_nay' });
    assert.ok(dash && dash.kpis);
    await store.flush();
  });

  await check('reset xóa sạch dữ liệu Firestore + Storage', async () => {
    await store.reset();
    assert.strictEqual(fake.stats().docs, 0);
    assert.strictEqual(fake.stats().objects, 0);
  });

  console.log('\n  Kết quả: ' + passed + '/' + passed + ' bài kiểm thử FirebaseStore đạt');
}

main().catch(err => { console.error('\nLỖI:', err); process.exit(1); });
