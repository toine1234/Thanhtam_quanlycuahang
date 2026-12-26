/**
 * PINK MART – Firebase Store (Firestore + Firebase Storage / Firestore-only)
 *
 * Cung cấp cùng giao diện với `Store` của local-dev/gas-mock.js để toàn bộ
 * mã nguồn nghiệp vụ src/*.gs chạy nguyên trạng trên nền Firebase:
 *   - Sheets (dữ liệu bảng)  -> Firestore: meta/, sheets/{id}/chunks/{i}, folders/, files/
 *   - File PDF gốc           -> Firebase Storage (mặc định) HOẶC Firestore collection file_contents (FILE_STORAGE=firestore, không cần Storage)
 *   - Script Properties      -> Firestore: meta/properties
 *
 * Vì mã Apps Script chạy đồng bộ trong khi Firebase Admin bất đồng bộ, mọi thay đổi
 * được đánh dấu "dirty" trong save() và đồng bộ tuần tự qua queue; server.js gọi
 * await store.flush() trước khi phản hồi mỗi request API.
 */

'use strict';

const crypto = require('crypto');

const CHUNK_MAX_ROWS = 200;
const CHUNK_MAX_BYTES = 350 * 1024; // Firestore giới hạn 1 MB / document
const MEM_CACHE_MAX_BYTES = 120 * 1024 * 1024; // Giới hạn base64 PDF giữ trong RAM

function sha256(s) {
  return crypto.createHash('sha256').update(String(s || '')).digest('hex');
}

function safeObjectName(name) {
  return String(name || '').replace(/[^\w.\-]+/g, '_').slice(0, 120);
}

class FirebaseStore {
  constructor(adminApp, options) {
    options = options || {};
    this.admin = adminApp;
    this.db = adminApp.firestore();
    this.fileStorage = options.fileStorage || 'storage'; // 'storage' | 'firestore'
    this.bucket = null;
    if (this.fileStorage === 'storage') {
      try { this.bucket = adminApp.storage().bucket(options.storageBucket || undefined); } catch (e) { this.bucket = null; }
    }
    this.prefix = options.storagePrefix || 'pinkmart-files';
    this.contentCollection = options.contentCollection || 'file_contents';

    this.data = { spreadsheets: {}, activeId: null, files: {}, folders: {}, seq: 1, createdAt: new Date().toISOString() };
    this.props = {};

    // Baseline để chỉ ghi những phần thực sự thay đổi
    this._lastPropsJson = '';
    this._lastConfigJson = '';
    this._lastSheets = {};   // sheetId -> hash(values)
    this._lastFolders = {};  // folderId -> hash(meta)
    this._lastFiles = {};    // fileId -> hash(meta)
    this._lastContents = {}; // fileId -> sha256(base64)

    this._dirtyProps = false;
    this._dirtyConfig = false;
    this._dirtySheets = new Set();
    this._deletedSheets = new Set();
    this._dirtyFolders = new Set();
    this._deletedFolders = new Set();
    this._dirtyFiles = new Set();
    this._deletedFiles = new Set();
    this._dirtyContents = new Set();

    this._queue = Promise.resolve();
    this._lastSyncError = null;
    this._memBytes = 0;
    this._lru = new Map();
  }

  /* ---------------- Tải toàn bộ trạng thái từ Firebase ---------------- */

  async init() {
    const [configSnap, propsSnap, sheetSnaps, chunkSnaps, folderSnaps, fileSnaps] = await Promise.all([
      this.db.collection('meta').doc('config').get(),
      this.db.collection('meta').doc('properties').get(),
      this.db.collection('sheets').get(),
      this.db.collectionGroup('chunks').get(),
      this.db.collection('folders').get(),
      this.db.collection('files').get()
    ]);

    const data = { spreadsheets: {}, activeId: null, files: {}, folders: {}, seq: 1, createdAt: new Date().toISOString() };
    if (configSnap.exists) {
      const c = configSnap.data() || {};
      data.activeId = c.activeId || null;
      data.seq = Number(c.seq) || 1;
      data.createdAt = c.createdAt || data.createdAt;
    }

    const rowsBySheetDoc = {};
    chunkSnaps.forEach(doc => {
      const d = doc.data() || {};
      const sheetDocId = doc.ref.parent.parent && doc.ref.parent.parent.id;
      if (!sheetDocId) return;
      if (!rowsBySheetDoc[sheetDocId]) rowsBySheetDoc[sheetDocId] = [];
      // Firestore không cho phép mảng lồng nhau: mỗi dòng được lưu dưới dạng { v: [...] }
      const rows = (Array.isArray(d.rows) ? d.rows : []).map(r =>
        Array.isArray(r) ? r : (r && Array.isArray(r.v) ? r.v : [])
      );
      rowsBySheetDoc[sheetDocId].push({ index: Number(d.index) || 0, rows: rows });
    });

    sheetSnaps.forEach(doc => {
      const d = doc.data() || {};
      const ssId = d.ssId || doc.id;
      const name = d.name || 'Sheet1';
      const chunks = (rowsBySheetDoc[doc.id] || []).sort((a, b) => a.index - b.index);
      const values = [];
      chunks.forEach(c => { values.push(...c.rows); });
      if (!data.spreadsheets[ssId]) data.spreadsheets[ssId] = { id: ssId, name: d.spreadsheetName || 'Thanh Tâm – CƠ SỞ DỮ LIỆU', sheets: [] };
      data.spreadsheets[ssId].sheets.push({ name: name, values: values });
      this._lastSheets[ssId + '::' + name] = sha256(JSON.stringify(values));
    });

    folderSnaps.forEach(doc => {
      const d = doc.data() || {};
      data.folders[doc.id] = { id: doc.id, name: d.name || '', parentId: d.parentId || null };
      this._lastFolders[doc.id] = this._folderHash(data.folders[doc.id]);
    });

    fileSnaps.forEach(doc => {
      const d = doc.data() || {};
      data.files[doc.id] = {
        id: doc.id, name: d.name || '', mimeType: d.mimeType || 'application/octet-stream',
        content: '', // nạp theo yêu cầu từ Firebase Storage
        text: d.text || '', folderId: d.folderId || null,
        trashed: !!d.trashed, createdAt: d.createdAt || new Date().toISOString(),
        storagePath: d.storagePath || ''
      };
      this._lastFiles[doc.id] = this._fileHash(data.files[doc.id]);
      if (d.contentSha) this._lastContents[doc.id] = d.contentSha;
    });

    this.data = data;
    this.props = propsSnap.exists ? ((propsSnap.data() || {}).values || {}) : {};
    this._lastPropsJson = JSON.stringify(this.props);
    this._lastConfigJson = this._configJson();
    this._dirtyProps = this._dirtyConfig = false;
    this._dirtySheets.clear(); this._deletedSheets.clear();
    this._dirtyFolders.clear(); this._deletedFolders.clear();
    this._dirtyFiles.clear(); this._deletedFiles.clear();
    this._dirtyContents.clear();
    this._lru.clear(); this._memBytes = 0;
    this._lastSyncError = null;
    return this;
  }

  _sheetDocId(ssId, sheetName) {
    return ssId + '__' + encodeURIComponent(String(sheetName || ''));
  }

  _configJson() {
    return JSON.stringify({ activeId: this.data.activeId, seq: this.data.seq, createdAt: this.data.createdAt });
  }
  _folderHash(f) { return sha256(JSON.stringify([f.id, f.name, f.parentId])); }
  _fileHash(f) {
    return sha256(JSON.stringify([f.id, f.name, f.mimeType, f.text, f.folderId, !!f.trashed, f.createdAt, f.storagePath || '']));
  }

  /* ---------------- Giao diện Store dùng bởi gas-mock.js ---------------- */

  nextId(prefix) {
    const n = this.data.seq++;
    this.save();
    return prefix + '_' + n;
  }

  newSpreadsheet(name) {
    const id = this.nextId('ss');
    this.data.spreadsheets[id] = { id, name: name || 'Untitled', sheets: [{ name: 'Sheet1', values: [] }] };
    this.data.activeId = id;
    this.save();
    return this.data.spreadsheets[id];
  }

  newFile({ name, mimeType, content, text, folderId }) {
    const id = this.nextId('file');
    this.data.files[id] = {
      id, name: name || 'Untitled', mimeType: mimeType || 'application/octet-stream',
      content: content || '', text: text || '', folderId: folderId || null,
      trashed: false, createdAt: new Date().toISOString(), storagePath: ''
    };
    this.save();
    return this.data.files[id];
  }

  newFolder(name, parentId) {
    const id = this.nextId('fld');
    this.data.folders[id] = { id, name: name || '', parentId: parentId || null };
    this.save();
    return this.data.folders[id];
  }

  /** Được gọi đồng bộ từ mã .gs: đánh dấu các phần thay đổi rồi xếp hàng đồng bộ. */
  save() {
    if (this._configJson() !== this._lastConfigJson) this._dirtyConfig = true;
    if (JSON.stringify(this.props) !== this._lastPropsJson) this._dirtyProps = true;

    Object.keys(this.data.spreadsheets).forEach(id => {
      const ss = this.data.spreadsheets[id];
      (ss.sheets || []).forEach(sh => {
        const key = id + '::' + sh.name;
        if (this._lastSheets[key] !== sha256(JSON.stringify(sh.values || []))) this._dirtySheets.add(key);
      });
    });
    Object.keys(this._lastSheets).forEach(key => {
      const [ssId, shName] = key.split('::');
      const ss = this.data.spreadsheets[ssId];
      const sh = ss && (ss.sheets || []).find(s => s.name === shName);
      if (!sh) { this._deletedSheets.add(key); this._dirtySheets.delete(key); }
    });

    Object.keys(this.data.folders).forEach(id => {
      if (this._lastFolders[id] !== this._folderHash(this.data.folders[id])) this._dirtyFolders.add(id);
    });
    Object.keys(this._lastFolders).forEach(id => {
      if (!this.data.folders[id]) { this._deletedFolders.add(id); this._dirtyFolders.delete(id); }
    });

    Object.keys(this.data.files).forEach(id => {
      const rec = this.data.files[id];
      if (this._lastFiles[id] !== this._fileHash(rec)) this._dirtyFiles.add(id);
      if (rec.content && this._lastContents[id] !== sha256(rec.content)) this._dirtyContents.add(id);
    });
    Object.keys(this._lastFiles).forEach(id => {
      if (!this.data.files[id]) { this._deletedFiles.add(id); this._dirtyFiles.delete(id); this._dirtyContents.delete(id); }
    });

    this._queue = this._queue.then(() => this._syncDirty()).catch(err => {
      this._lastSyncError = err;
      console.error('[FirebaseStore] lỗi đồng bộ:', err && err.message || err);
    });
  }

  /** Chờ mọi thay đổi trước đó được ghi lên Firebase. */
  async flush() {
    await this._queue;
    if (this._lastSyncError) throw this._lastSyncError;
  }

  async _syncDirty() {
    const dirtyProps = this._dirtyProps; this._dirtyProps = false;
    const dirtyConfig = this._dirtyConfig; this._dirtyConfig = false;
    const sheets = Array.from(this._dirtySheets); this._dirtySheets.clear();
    const delSheets = Array.from(this._deletedSheets); this._deletedSheets.clear();
    const folders = Array.from(this._dirtyFolders); this._dirtyFolders.clear();
    const delFolders = Array.from(this._deletedFolders); this._deletedFolders.clear();
    const files = Array.from(this._dirtyFiles); this._dirtyFiles.clear();
    const delFiles = Array.from(this._deletedFiles); this._deletedFiles.clear();
    const contents = Array.from(this._dirtyContents); this._dirtyContents.clear();

    if (dirtyProps) {
      await this.db.collection('meta').doc('properties').set({ values: this.props });
      this._lastPropsJson = JSON.stringify(this.props);
    }
    if (dirtyConfig) {
      await this.db.collection('meta').doc('config').set({
        activeId: this.data.activeId, seq: this.data.seq, createdAt: this.data.createdAt
      });
      this._lastConfigJson = this._configJson();
    }

    // Mỗi sheet là 1 document con riêng (ssId__encodedSheetName) với các chunk rows,
    // tránh ghi đè giữa các sheet và không vượt giới hạn 1 MB/document của Firestore.
    for (const key of sheets) {
      const [ssId, shName] = key.split('::');
      const ss = this.data.spreadsheets[ssId];
      const sh = ss && (ss.sheets || []).find(s => s.name === shName);
      if (!sh) continue;
      const sheetRef = this.db.collection('sheets').doc(this._sheetDocId(ssId, shName));
      const chunksRef = sheetRef.collection('chunks');
      const oldChunks = await chunksRef.get();
      const groups = this._splitChunks(sh.values || []);
      const batch = this.db.batch();
      batch.set(sheetRef, { ssId: ssId, name: shName, spreadsheetName: ss.name });
      for (let i = 0; i < groups.length; i++) {
        batch.set(chunksRef.doc(String(i)), { index: i, rows: groups[i].map(row => ({ v: row })) });
      }
      for (const old of oldChunks.docs) {
        if (Number(old.id) >= groups.length) batch.delete(old.ref);
      }
      await batch.commit();
      this._lastSheets[key] = sha256(JSON.stringify(sh.values || []));
    }
    for (const key of delSheets) {
      const [ssId, shName] = key.split('::');
      const sheetRef = this.db.collection('sheets').doc(this._sheetDocId(ssId, shName));
      const chunks = await sheetRef.collection('chunks').get();
      const batch = this.db.batch();
      chunks.forEach(d => batch.delete(d.ref));
      batch.delete(sheetRef);
      await batch.commit();
      delete this._lastSheets[key];
    }

    for (const id of folders) {
      const f = this.data.folders[id];
      if (!f) continue;
      await this.db.collection('folders').doc(id).set({ id: f.id, name: f.name, parentId: f.parentId || null });
      this._lastFolders[id] = this._folderHash(f);
    }
    for (const id of delFolders) {
      await this.db.collection('folders').doc(id).delete();
      delete this._lastFolders[id];
    }

    for (const id of contents) {
      const rec = this.data.files[id];
      if (!rec || !rec.content) continue;
      if (this.fileStorage === 'firestore') {
        await this._saveContentToFirestore(rec);
      } else {
        if (!this.bucket) throw new Error('Firebase Storage chưa được cấu hình. Đặt FILE_STORAGE=firestore để lưu PDF miễn phí trong Firestore.');
        const storagePath = rec.storagePath || (this.prefix + '/' + id + '_' + safeObjectName(rec.name));
        await this.bucket.file(storagePath).save(Buffer.from(rec.content, 'base64'), {
          contentType: rec.mimeType || 'application/pdf', resumable: false,
          metadata: { cacheControl: 'private, max-age=0' }
        });
        rec.storagePath = storagePath;
      }
      this._lastContents[id] = sha256(rec.content);
      if (this._lastFiles[id] && this._lastFiles[id] !== this._fileHash(rec)) this._dirtyFiles.add(id);
    }

    for (const id of files) {
      const rec = this.data.files[id];
      if (!rec) continue;
      const meta = {
        id: rec.id, name: rec.name, mimeType: rec.mimeType, text: rec.text || '',
        folderId: rec.folderId || null, trashed: !!rec.trashed,
        createdAt: rec.createdAt, storagePath: rec.storagePath || '',
        contentSha: this._lastContents[id] || ''
      };
      await this.db.collection('files').doc(id).set(meta);
      this._lastFiles[id] = this._fileHash(rec);
    }
    for (const id of delFiles) {
      await this.db.collection('files').doc(id).delete();
      if (this.fileStorage === 'firestore') {
        await this._deleteContentFromFirestore(id);
      }
      delete this._lastFiles[id];
      delete this._lastContents[id];
      this._forgetContent(id);
    }
    // Nếu upload file làm đổi storagePath, cập nhật metadata 1 lần nữa
    if (this._dirtyFiles.size) {
      const again = Array.from(this._dirtyFiles); this._dirtyFiles.clear();
      for (const id of again) {
        const rec = this.data.files[id];
        if (!rec) continue;
        await this.db.collection('files').doc(id).set({
          id: rec.id, name: rec.name, mimeType: rec.mimeType, text: rec.text || '',
          folderId: rec.folderId || null, trashed: !!rec.trashed,
          createdAt: rec.createdAt, storagePath: rec.storagePath || '',
          contentSha: this._lastContents[id] || ''
        });
        this._lastFiles[id] = this._fileHash(rec);
      }
    }
  }

  _splitChunks(rows) {
    const groups = [];
    let cur = [], bytes = 2;
    for (const row of rows) {
      const b = Buffer.byteLength(JSON.stringify(row || [])) + 1;
      if (cur.length && (cur.length >= CHUNK_MAX_ROWS || bytes + b > CHUNK_MAX_BYTES)) {
        groups.push(cur); cur = []; bytes = 2;
      }
      cur.push(row);
      bytes += b;
    }
    if (cur.length || !groups.length) groups.push(cur);
    return groups;
  }

  /* ---------------- Nội dung file PDF (Firebase Storage) ---------------- */

  _rememberContent(id, base64) {
    const bytes = Buffer.byteLength(base64 || '');
    this._lru.delete(id);
    this._lru.set(id, base64);
    this._memBytes += bytes;
    while (this._memBytes > MEM_CACHE_MAX_BYTES && this._lru.size > 1) {
      const oldest = this._lru.keys().next().value;
      this._forgetContent(oldest);
    }
  }
  _forgetContent(id) {
    const old = this._lru.get(id);
    if (old !== undefined) { this._memBytes -= Buffer.byteLength(old); this._lru.delete(id); }
    if (this.data.files[id]) this.data.files[id].content = '';
  }

  async _saveContentToFirestore(rec) {
    const base64 = String(rec.content || '');
    const ref = this.db.collection(this.contentCollection).doc(rec.id);
    // Xóa chunk cũ (nếu có) rồi lưu dạng 1 doc khi nhỏ, hoặc chia chunk khi lớn.
    const oldChunks = await ref.collection('chunks').get();
    const MAX_INLINE = 700 * 1024; // an toàn dưới giới hạn 1MB Firestore
    const CHUNK = 700 * 1024;
    const batch = this.db.batch();
    oldChunks.forEach(d => batch.delete(d.ref));
    if (Buffer.byteLength(base64) <= MAX_INLINE) {
      batch.set(ref, { id: rec.id, name: rec.name || '', mimeType: rec.mimeType || 'application/pdf', contentBase64: base64, chunkCount: 0, updatedAt: new Date().toISOString() });
      await batch.commit();
      return;
    }
    const total = Math.ceil(base64.length / CHUNK);
    batch.set(ref, { id: rec.id, name: rec.name || '', mimeType: rec.mimeType || 'application/pdf', contentBase64: '', chunkCount: total, updatedAt: new Date().toISOString() });
    await batch.commit();
    for (let i = 0; i < total; i++) {
      const part = base64.slice(i * CHUNK, (i + 1) * CHUNK);
      await ref.collection('chunks').doc(String(i)).set({ index: i, data: part });
    }
  }

  async _deleteContentFromFirestore(fileId) {
    const ref = this.db.collection(this.contentCollection).doc(String(fileId));
    const chunks = await ref.collection('chunks').get();
    for (let i = 0; i < chunks.docs.length; i += 400) {
      const batch = this.db.batch();
      chunks.docs.slice(i, i + 400).forEach(d => batch.delete(d.ref));
      await batch.commit();
    }
    try { await ref.delete(); } catch (e) {}
  }

  async _loadContentFromFirestore(fileId) {
    const doc = await this.db.collection(this.contentCollection).doc(String(fileId)).get();
    if (!doc.exists) return '';
    const d = doc.data() || {};
    if (d.contentBase64) return String(d.contentBase64);
    const chunkCount = Number(d.chunkCount || 0);
    if (chunkCount <= 0) return '';
    const snaps = await this.db.collection(this.contentCollection).doc(String(fileId)).collection('chunks').get();
    const parts = [];
    snaps.forEach(s => { const x = s.data() || {}; parts[Number(x.index || s.id) || 0] = String(x.data || ''); });
    return parts.join('');
  }

  async preloadFileContent(fileId) {
    const rec = this.data.files[String(fileId)];
    if (!rec) return null;
    if (rec.content) return rec.content;
    if (this.fileStorage === 'firestore') {
      try {
        const base64 = await this._loadContentFromFirestore(rec.id);
        if (base64) { rec.content = base64; this._rememberContent(rec.id, rec.content); return rec.content; }
      } catch (e) {
        console.warn('[FirebaseStore] không tải được nội dung file ' + fileId + ': ' + (e && e.message || e));
      }
      return '';
    }
    if (!rec.storagePath) return '';
    try {
      const [buf] = await this.bucket.file(rec.storagePath).download();
      rec.content = Buffer.from(buf).toString('base64');
      this._rememberContent(rec.id, rec.content);
      return rec.content;
    } catch (e) {
      console.warn('[FirebaseStore] không tải được nội dung file ' + fileId + ': ' + (e && e.message || e));
      return '';
    }
  }

  async getFileBuffer(fileId) {
    const rec = this.data.files[String(fileId)];
    if (!rec) return null;
    if (rec.content) return Buffer.from(rec.content, 'base64');
    if (this.fileStorage === 'firestore') {
      const b64 = await this.preloadFileContent(fileId);
      return b64 ? Buffer.from(b64, 'base64') : null;
    }
    if (rec.storagePath) {
      try {
        const [buf] = await this.bucket.file(rec.storagePath).download();
        return buf;
      } catch (e) { /* thử từ bộ nhớ */ }
    }
    const b64 = await this.preloadFileContent(fileId);
    return b64 ? Buffer.from(b64, 'base64') : null;
  }

  /** Xóa toàn bộ dữ liệu trên Firestore + Storage/Firestore-file-contents (dùng cho --reset / test). */
  async reset() {
    await this.flush();
    const collections = ['meta', 'sheets', 'folders', 'files', this.contentCollection];
    for (const name of collections) {
      const snaps = await this.db.collection(name).get();
      for (let i = 0; i < snaps.docs.length; i += 400) {
        const batch = this.db.batch();
        snaps.docs.slice(i, i + 400).forEach(d => batch.delete(d.ref));
        await batch.commit();
      }
    }
    const chunks = await this.db.collectionGroup('chunks').get();
    for (let i = 0; i < chunks.docs.length; i += 400) {
      const batch = this.db.batch();
      chunks.docs.slice(i, i + 400).forEach(d => batch.delete(d.ref));
      await batch.commit();
    }
    if (this.fileStorage === 'storage' && this.bucket) {
      try {
        const [objects] = await this.bucket.getFiles({ prefix: this.prefix + '/' });
        for (const f of objects) { try { await f.delete({ ignoreNotFound: true }); } catch (e) {} }
      } catch (e) {
        console.warn('[FirebaseStore] không xóa được file Storage khi reset: ' + (e && e.message || e));
      }
    }

    this.data = { spreadsheets: {}, activeId: null, files: {}, folders: {}, seq: 1, createdAt: new Date().toISOString() };
    this.props = {};
    this._lastSheets = {}; this._lastFolders = {}; this._lastFiles = {}; this._lastContents = {};
    this._lastPropsJson = ''; this._lastConfigJson = '';
    this._dirtyProps = this._dirtyConfig = false;
    this._dirtySheets.clear(); this._deletedSheets.clear();
    this._dirtyFolders.clear(); this._deletedFolders.clear();
    this._dirtyFiles.clear(); this._deletedFiles.clear(); this._dirtyContents.clear();
    this._lru.clear(); this._memBytes = 0; this._lastSyncError = null;
  }
}

module.exports = { FirebaseStore };
