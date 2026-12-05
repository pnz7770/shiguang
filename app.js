/* ============================================================
 * 拾光集 · 私人回忆存档
 * 纯前端单页应用：文字存 GitHub 私有仓库，媒体走同一仓库，
 * 本地 IndexedDB 做图片缓存，localStorage 做状态缓存。
 * ============================================================ */
'use strict';

/* ---------------- 常量与状态 ---------------- */

const LS_STATE = 'shiguang_v1';
const LS_LOCK = 'shiguang_lock';
const FILE_MAIN = 'entries.json';
const APP_NAME = '拾光集';

const state = {
  entries: [],
  config: { repo: '', token: '', branch: 'main' },
  sha: null,        // entries.json 在仓库中的 sha
  dirty: false,
  lastSync: null,
  syncError: false,
};

/* ---------------- 小工具 ---------------- */

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

function localDateStr(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

function bytesToBase64(bytes) {
  let bin = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}

function utf8ToBase64(str) {
  return bytesToBase64(new TextEncoder().encode(str));
}

function base64ToUtf8(b64) {
  const bin = atob(b64.replace(/\n/g, ''));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1]);
    r.onerror = reject;
    r.readAsDataURL(blob);
  });
}

async function sha256Hex(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
}

let toastTimer = null;
function toast(msg, ms = 2600) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), ms);
}

/* ---------------- IndexedDB（图片缓存） ---------------- */

const idb = {
  db: null,
  open() {
    if (this.db) return Promise.resolve(this.db);
    return new Promise((resolve, reject) => {
      const req = indexedDB.open('shiguang_media', 1);
      req.onupgradeneeded = () => req.result.createObjectStore('media');
      req.onsuccess = () => { this.db = req.result; resolve(this.db); };
      req.onerror = () => reject(req.error);
    });
  },
  async set(key, blob) {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('media', 'readwrite');
      tx.objectStore('media').put(blob, key);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
  },
  async get(key) {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const req = db.transaction('media').objectStore('media').get(key);
      req.onsuccess = () => resolve(req.result ?? null);
      req.onerror = () => reject(req.error);
    });
  },
  async del(key) {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('media', 'readwrite');
      tx.objectStore('media').delete(key);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
  },
};

/* 本地图片 blob 的存储键 */
const localKey = (imgId) => `l:${imgId}`;
/* 远程图片缓存键 */
const cacheKey = (path) => `c:${path}`;

/* ---------------- 状态持久化 ---------------- */

function persist() {
  localStorage.setItem(LS_STATE, JSON.stringify({
    entries: state.entries,
    config: state.config,
    sha: state.sha,
    dirty: state.dirty,
    lastSync: state.lastSync,
  }));
}

function loadState() {
  try {
    const raw = localStorage.getItem(LS_STATE);
    if (!raw) return;
    const s = JSON.parse(raw);
    if (Array.isArray(s.entries)) state.entries = s.entries;
    if (s.config) state.config = { repo: '', token: '', branch: 'main', ...s.config };
    if (typeof s.sha === 'string' || s.sha === null) state.sha = s.sha;
    state.dirty = !!s.dirty;
    state.lastSync = s.lastSync || null;
  } catch { /* 损坏则重新开始 */ }
}

/* ---------------- GitHub API ---------------- */

function ghHeaders() {
  return {
    'Accept': 'application/vnd.github+json',
    'Authorization': `Bearer ${state.config.token}`,
    'X-GitHub-Api-Version': '2022-11-28',
  };
}

async function ghApi(path, opts = {}) {
  const res = await fetch(`https://api.github.com${path}`, {
    ...opts,
    headers: { ...ghHeaders(), ...(opts.headers || {}) },
  });
  if (res.status === 404 && opts.notFoundOk) return null;
  if (!res.ok) {
    let msg = `GitHub 返回 ${res.status}`;
    try {
      const j = await res.json();
      if (j.message) msg = j.message;
    } catch { /* ignore */ }
    const err = new Error(msg);
    err.status = res.status;
    throw err;
  }
  const ct = res.headers.get('content-type') || '';
  return ct.includes('json') ? res.json() : res;
}

function hasConfig() {
  return !!(state.config.repo && state.config.token);
}

/* ---------------- 同步引擎 ---------------- */

function updateBadge() {
  const dot = $('#sync-dot');
  const text = $('#sync-text');
  dot.className = 'sync-dot';
  if (!hasConfig()) {
    text.textContent = '本地模式';
  } else if (state.syncError) {
    dot.classList.add('error');
    text.textContent = '同步失败 · 点我重试';
  } else if (state.dirty) {
    dot.classList.add('dirty');
    text.textContent = '待同步';
  } else {
    dot.classList.add('ok');
    text.textContent = state.lastSync
      ? `已同步 ${new Date(state.lastSync).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}`
      : '已连接';
  }
}

/** 拉取远端 entries.json 并与本地合并（本地较新的条目保留） */
async function pullRemote() {
  const cfg = state.config;
  const data = await ghApi(`/repos/${cfg.repo}/contents/${FILE_MAIN}?ref=${encodeURIComponent(cfg.branch)}`, { notFoundOk: true });
  if (!data) return false; // 远端还没有文件
  const remote = JSON.parse(base64ToUtf8(data.content));
  state.sha = data.sha;
  if (!Array.isArray(remote.entries)) return false;

  if (state.dirty) {
    // 本地有待推送的改动：按 id 合并，同一 id 取 updatedAt 较新者
    const map = new Map(remote.entries.map(e => [e.id, e]));
    for (const e of state.entries) {
      const r = map.get(e.id);
      if (!r || (e.updatedAt || 0) > (r.updatedAt || 0)) map.set(e.id, e);
    }
    state.entries = [...map.values()];
    await pushEntries(); // 把合并结果推回去
  } else {
    state.entries = remote.entries;
    state.lastSync = Date.now();
  }
  persist();
  return true;
}

/** 把本地 entries 推到仓库（含未上传的本地图片） */
async function pushEntries() {
  const cfg = state.config;

  // 1) 上传所有 local 状态的图片
  for (const entry of state.entries) {
    for (const img of entry.images || []) {
      if (img.status !== 'local') continue;
      const blob = await idb.get(localKey(img.id));
      if (!blob) { img.status = 'error'; continue; }
      const path = `media/${entry.id}/${img.id}.jpg`;
      const res = await ghApi(`/repos/${cfg.repo}/contents/${path}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: `${APP_NAME}: 添加照片 ${img.name || ''}`,
          content: await blobToBase64(blob),
          branch: cfg.branch,
        }),
        notFoundOk: false,
      });
      img.status = 'remote';
      img.path = path;
      img.sha = res.content.sha;
      // 本地 blob 转为缓存
      await idb.set(cacheKey(path), blob);
      await idb.del(localKey(img.id));
    }
  }

  // 2) 更新 entries.json（sha 失效时重新拉取一次再推）
  const payload = JSON.stringify({ app: 'shiguang', version: 1, savedAt: Date.now(), entries: state.entries });
  try {
    const res = await putMainFile(payload, state.sha);
    state.sha = res.content.sha;
  } catch (e) {
    if (e.status === 409 || e.status === 422) {
      const cur = await ghApi(`/repos/${cfg.repo}/contents/${FILE_MAIN}?ref=${encodeURIComponent(cfg.branch)}`, { notFoundOk: true });
      state.sha = cur ? cur.sha : null;
      const res = await putMainFile(payload, state.sha);
      state.sha = res.content.sha;
    } else {
      throw e;
    }
  }
  state.dirty = false;
  state.syncError = false;
  state.lastSync = Date.now();
  persist();
}

async function putMainFile(payload, sha) {
  const body = {
    message: `${APP_NAME}: 更新回忆`,
    content: utf8ToBase64(payload),
    branch: state.config.branch,
  };
  if (sha) body.sha = sha;
  return ghApi(`/repos/${state.config.repo}/contents/${FILE_MAIN}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

/** 保存单条回忆并同步 */
async function saveAndSync(reason) {
  state.dirty = true;
  persist();
  updateBadge();
  if (!hasConfig()) { toast('已保存在本机（配置 GitHub 后自动云端存档）'); return; }
  try {
    await pushEntries();
    toast(reason || '已收好，并同步到云端');
  } catch (e) {
    state.syncError = true;
    persist();
    updateBadge();
    toast('云端同步失败，内容已安全保存在本机，稍后可重试');
  }
  updateBadge();
}

/** 启动 / 手动重试时走这里 */
async function syncNow(showToast) {
  if (!hasConfig()) { updateBadge(); return; }
  try {
    if (state.dirty) {
      await pushEntries();
    } else {
      await pullRemote();
    }
    state.syncError = false;
    if (showToast) toast('同步完成');
  } catch (e) {
    state.syncError = true;
    if (showToast) toast(`同步失败：${e.message}`);
  }
  persist();
  updateBadge();
  renderCurrentRoute();
}

/* ---------------- 图片处理 ---------------- */

const MAX_EDGE = 1600;
const JPEG_QUALITY = 0.82;

function compressImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      let { width, height } = img;
      const scale = Math.min(1, MAX_EDGE / Math.max(width, height));
      width = Math.round(width * scale);
      height = Math.round(height * scale);
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      canvas.getContext('2d').drawImage(img, 0, 0, width, height);
      URL.revokeObjectURL(url);
      canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('压缩失败')), 'image/jpeg', JPEG_QUALITY);
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('读取图片失败')); };
    img.src = url;
  });
}

/** 解析图片为可显示的 objectURL（远程图走 API + IndexedDB 缓存） */
const objectURLs = new Set();
function trackURL(u) { objectURLs.add(u); return u; }
function revokeURLs() {
  for (const u of objectURLs) URL.revokeObjectURL(u);
  objectURLs.clear();
}

async function resolveImageURL(img) {
  if (img.status === 'local' || img.status === 'error-local') {
    const blob = await idb.get(localKey(img.id));
    return blob ? trackURL(URL.createObjectURL(blob)) : '';
  }
  const key = cacheKey(img.path);
  let blob = await idb.get(key);
  if (!blob) {
    const res = await fetch(
      `https://api.github.com/repos/${state.config.repo}/contents/${img.path}?ref=${encodeURIComponent(state.config.branch)}`,
      { headers: { ...ghHeaders(), 'Accept': 'application/vnd.github.raw' } }
    );
    if (!res.ok) return '';
    blob = await res.blob();
    await idb.set(key, blob);
  }
  return trackURL(URL.createObjectURL(blob));
}

/* ---------------- 路由 ---------------- */

const views = ['home', 'write', 'entry', 'settings'];
let currentRoute = { name: 'home', param: null };

function parseRoute() {
  const h = location.hash || '#/home';
  const parts = h.replace(/^#\//, '').split('/');
  const name = parts[0] || 'home';
  return { name: views.includes(name) ? name : 'home', param: parts[1] ? decodeURIComponent(parts[1]) : null };
}

function navigate() {
  currentRoute = parseRoute();
  renderCurrentRoute();
  window.scrollTo(0, 0);
}

function showView(name) {
  for (const v of views) $(`#view-${v}`).classList.toggle('hidden', v !== name);
}

function renderCurrentRoute() {
  revokeURLs();
  const { name, param } = currentRoute;
  showView(name);
  if (name === 'home') renderHome();
  else if (name === 'write') renderWrite(param);
  else if (name === 'entry') renderEntry(param);
  else if (name === 'settings') renderSettings();
  updateBadge();
}

/* ---------------- 首页 / 时间线 ---------------- */

function renderHome() {
  const q = ($('#search-input').value || '').trim().toLowerCase();
  const list = $('#timeline');
  list.innerHTML = '';

  const matched = state.entries
    .filter(e => !q ||
      (e.title || '').toLowerCase().includes(q) ||
      (e.text || '').toLowerCase().includes(q) ||
      (e.tags || []).some(t => t.toLowerCase().includes(q)))
    .sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.createdAt || 0) - (a.createdAt || 0));

  const total = state.entries.length;
  $('#home-count').textContent = total === 0
    ? ''
    : `共收好 ${total} 段回忆${state.dirty ? ' · 有未同步的改动' : ''}`;

  $('#first-run').classList.toggle('hidden', hasConfig() || total > 0);
  const showEmpty = matched.length === 0 && !(total === 0 && !hasConfig());
  $('#empty-state').classList.toggle('hidden', !showEmpty);
  if (showEmpty) {
    $('#empty-state .empty-title').textContent = q ? '没有找到相关回忆' : '这里还空着';
    $('#empty-state .empty-sub').textContent = q ? `换个关键词试试，或清除搜索` : '写下第一段回忆，把时间存起来。';
    $('#empty-state .btn').classList.toggle('hidden', !!q);
  }

  // 按年份分组
  const groups = new Map();
  for (const e of matched) {
    const y = (e.date || '未标注').slice(0, 4);
    if (!groups.has(y)) groups.set(y, []);
    groups.get(y).push(e);
  }

  for (const [year, entries] of groups) {
    const g = document.createElement('div');
    g.className = 'year-group';
    g.innerHTML = `
      <div class="year-head">
        <span class="year-num">${esc(year)}</span>
        <span class="year-note">${entries.length} 段</span>
      </div>`;
    for (const e of entries) {
      const a = document.createElement('a');
      a.className = 'entry-item';
      a.href = `#/entry/${encodeURIComponent(e.id)}`;
      const metaBits = [
        `<span><b>日期</b> ${esc(e.date || '—')}</span>`,
        (e.tags || []).length ? `<span><b>标签</b> ${esc(e.tags.join(', '))}</span>` : '',
        e.mood ? `<span><b>天气</b> ${esc(e.mood)}</span>` : '',
      ].filter(Boolean).join('');
      const unsynced = hasConfig() && e.images?.some(i => i.status === 'local') ? '<span class="entry-flag">↻ 照片待同步</span>' : '';
      a.innerHTML = `
        <div class="entry-meta">${metaBits}${unsynced}</div>
        <h3 class="entry-title">${esc(e.title || '未命名')}</h3>
        <p class="entry-snippet">${esc((e.text || '').replace(/\n+/g, ' '))}</p>
        <div class="entry-thumbs" hidden></div>`;
      g.appendChild(a);

      // 异步填缩略图
      const thumbs = a.querySelector('.entry-thumbs');
      (e.images || []).slice(0, 3).forEach(async img => {
        try {
          const url = await resolveImageURL(img);
          if (!url) return;
          const im = document.createElement('img');
          im.src = url;
          im.alt = esc(img.name || '配图');
          im.loading = 'lazy';
          thumbs.appendChild(im);
          thumbs.hidden = false;
        } catch { /* 单张失败不影响列表 */ }
      });
    }
    list.appendChild(g);
  }
}

/* ---------------- 写作 / 编辑 ---------------- */

let editingId = null;
let draftImages = []; // {id, name, status, path?, sha?}

async function renderWrite(id) {
  editingId = id;
  draftImages = [];
  const isEdit = !!id;
  const entry = isEdit ? state.entries.find(e => e.id === id) : null;
  if (isEdit && !entry) { location.hash = '#/home'; return; }

  $('#write-title').value = entry ? entry.title || '' : '';
  $('#write-date').value = entry ? entry.date || localDateStr() : localDateStr();
  $('#write-tags').value = entry ? (entry.tags || []).join(', ') : '';
  $('#write-mood').value = entry ? entry.mood || '' : '';
  $('#write-text').value = entry ? entry.text || '' : '';
  $('#write-delete').classList.toggle('hidden', !isEdit);
  $('#write-save').disabled = false;

  if (entry) {
    draftImages = (entry.images || []).map(i => ({ ...i }));
  }
  renderImageList();
}

function renderImageList() {
  const list = $('#image-list');
  list.innerHTML = '';
  for (const img of draftImages) {
    const cell = document.createElement('div');
    cell.className = 'image-cell';
    cell.innerHTML = `
      <img alt="${esc(img.name || '配图')}">
      <button class="image-del" aria-label="移除照片">×</button>
      <span class="image-state">${img.status === 'local' ? '待同步' : '已存档'}</span>`;
    cell.querySelector('.image-del').addEventListener('click', async () => {
      draftImages = draftImages.filter(x => x.id !== img.id);
      await idb.del(localKey(img.id));
      renderImageList();
    });
    list.appendChild(cell);
    idb.get(localKey(img.id)).then(b => {
      if (b) cell.querySelector('img').src = trackURL(URL.createObjectURL(b));
    });
  }
}

async function onImagesPicked(files) {
  for (const file of files) {
    try {
      toast('正在压缩照片…', 1500);
      const blob = await compressImage(file);
      const img = { id: uid(), name: file.name, status: 'local' };
      await idb.set(localKey(img.id), blob);
      draftImages.push(img);
    } catch (e) {
      toast(`「${file.name}」处理失败：${e.message}`);
    }
  }
  renderImageList();
}

async function onSaveClick() {
  const btn = $('#write-save');
  const title = $('#write-title').value.trim();
  const text = $('#write-text').value.trim();
  if (!title && !text) { toast('写点什么再收好——标题或正文至少填一个'); return; }

  btn.disabled = true;
  btn.querySelector('span').textContent = '正在收好…';

  const tags = $('#write-tags').value.split(/[,，]/).map(t => t.trim()).filter(Boolean);
  const now = Date.now();
  let entry;
  if (editingId) {
    entry = state.entries.find(e => e.id === editingId);
    Object.assign(entry, {
      title, text, tags,
      date: $('#write-date').value || localDateStr(),
      mood: $('#write-mood').value.trim(),
      images: draftImages.map(i => ({ ...i })),
      updatedAt: now,
    });
  } else {
    entry = {
      id: uid(),
      title, text, tags,
      date: $('#write-date').value || localDateStr(),
      mood: $('#write-mood').value.trim(),
      images: draftImages.map(i => ({ ...i })),
      createdAt: now,
      updatedAt: now,
    };
    state.entries.unshift(entry);
  }

  await saveAndSync(editingId ? '已更新，并同步到云端' : undefined);

  btn.disabled = false;
  btn.querySelector('span').textContent = '收好这段回忆';
  location.hash = `#/entry/${encodeURIComponent(entry.id)}`;
}

async function onDeleteClick() {
  const ok = await showConfirm('删除这段回忆？', '照片文件会保留在仓库里不占正文位置，但这条文字记录删除后只能从「历史版本」找回。');
  if (!ok) return;
  const entry = state.entries.find(e => e.id === editingId);
  state.entries = state.entries.filter(e => e.id !== editingId);
  for (const img of entry?.images || []) await idb.del(localKey(img.id));
  await saveAndSync('已删除');
  location.hash = '#/home';
}

/* ---------------- 阅读视图 ---------------- */

async function renderEntry(id) {
  const entry = state.entries.find(e => e.id === id);
  const reader = $('#reader');
  if (!entry) {
    reader.innerHTML = `
      <a class="btn btn-ghost reader-back" href="#/home">← 返回</a>
      <p class="empty-sub">这段回忆不存在或已被删除。</p>`;
    return;
  }
  const metaBits = [
    `<span><b>日期</b> ${esc(entry.date || '—')}</span>`,
    (entry.tags || []).length ? `<span><b>标签</b> ${esc(entry.tags.join(', '))}</span>` : '',
    entry.mood ? `<span><b>天气</b> ${esc(entry.mood)}</span>` : '',
  ].filter(Boolean).join('');

  const paras = (entry.text || '').split(/\n{2,}/).map(p => `<p>${esc(p)}</p>`).join('');

  reader.innerHTML = `
    <a class="btn btn-ghost reader-back" href="#/home">
      <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m15 18-6-6 6-6"/></svg>
      <span>返回</span>
    </a>
    <div class="reader-meta">${metaBits}</div>
    <h1 class="reader-title">${esc(entry.title || '未命名')}</h1>
    <div class="reader-text">${paras || '<p>（没有正文）</p>'}</div>
    <div class="reader-images"></div>
    <div class="reader-actions">
      <a class="btn btn-ghost" href="#/write/${encodeURIComponent(entry.id)}">
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>
        <span>编辑</span>
      </a>
    </div>`;

  const box = reader.querySelector('.reader-images');
  for (const img of entry.images || []) {
    try {
      const url = await resolveImageURL(img);
      if (!url) continue;
      const im = document.createElement('img');
      im.src = url;
      im.alt = esc(img.name || '配图');
      box.appendChild(im);
    } catch { /* 跳过加载失败的图 */ }
  }
}

/* ---------------- 设置 ---------------- */

function renderSettings() {
  $('#cfg-repo').value = state.config.repo;
  $('#cfg-token').value = state.config.token;
  $('#cfg-branch').value = state.config.branch;
  $('#cfg-status').textContent = '';
  $('#cfg-status').className = 'cfg-status';
  $('#btn-lock-off').classList.toggle('hidden', !localStorage.getItem(LS_LOCK));
}

async function onConfigSave() {
  const repo = $('#cfg-repo').value.trim().replace(/^https?:\/\/github\.com\//, '').replace(/\/+$/, '');
  const token = $('#cfg-token').value.trim();
  const branch = $('#cfg-branch').value.trim() || 'main';
  const status = $('#cfg-status');

  if (!repo || !token) { status.textContent = '仓库和令牌都要填'; status.className = 'cfg-status err'; return; }
  if (!/^[^/\s]+\/[^/\s]+$/.test(repo)) { status.textContent = '仓库格式应为 用户名/仓库名'; status.className = 'cfg-status err'; return; }

  status.textContent = '正在测试连接…'; status.className = 'cfg-status';
  const old = state.config;
  state.config = { repo, token, branch };
  try {
    await ghApi(`/repos/${repo}`);
    // 连接 OK，尝试把本地内容推上去（有远端则以远端为准合并）
    state.sha = null;
    const remote = await ghApi(`/repos/${repo}/contents/${FILE_MAIN}?ref=${encodeURIComponent(branch)}`, { notFoundOk: true });
    if (remote && !state.dirty && state.entries.length === 0) {
      const parsed = JSON.parse(base64ToUtf8(remote.content));
      state.entries = parsed.entries || [];
      state.sha = remote.sha;
      state.lastSync = Date.now();
    } else if (remote && state.entries.length > 0) {
      // 两边都有内容：按 updatedAt 合并
      const map = new Map((JSON.parse(base64ToUtf8(remote.content)).entries || []).map(e => [e.id, e]));
      for (const e of state.entries) {
        const r = map.get(e.id);
        if (!r || (e.updatedAt || 0) > (r.updatedAt || 0)) map.set(e.id, e);
      }
      state.entries = [...map.values()];
      state.sha = remote.sha;
      state.dirty = true;
      await pushEntries();
    } else if (!remote) {
      state.dirty = true;
      await pushEntries();
    }
    persist();
    status.textContent = '连接成功，已同步';
    status.className = 'cfg-status ok';
    toast('云端存档已就绪');
    updateBadge();
  } catch (e) {
    state.config = old;
    status.textContent = `连接失败：${e.message}`;
    status.className = 'cfg-status err';
  }
}

function onConfigClear() {
  state.config = { repo: '', token: '', branch: 'main' };
  state.sha = null;
  state.dirty = state.entries.length > 0;
  persist();
  renderSettings();
  updateBadge();
  toast('已清除云端配置，内容仍保留在本机');
}

/* ---------------- 历史版本 ---------------- */

async function openHistory() {
  const listEl = $('#history-list');
  listEl.innerHTML = '<p class="section-desc">正在读取…</p>';
  openModal('#history-modal');
  if (!hasConfig()) {
    listEl.innerHTML = '<p class="section-desc">先配置 GitHub 云端存档，才能查看历史版本。</p>';
    return;
  }
  try {
    const commits = await ghApi(`/repos/${state.config.repo}/commits?path=${FILE_MAIN}&per_page=30`);
    if (!commits.length) {
      listEl.innerHTML = '<p class="section-desc">还没有历史版本。</p>';
      return;
    }
    listEl.innerHTML = '';
    for (const c of commits) {
      const row = document.createElement('div');
      row.className = 'history-item';
      const d = new Date(c.commit.committer.date);
      row.innerHTML = `
        <div class="h-info">
          <div class="h-msg">${esc(c.commit.message.split('\n')[0])}</div>
          <div class="h-time">${d.toLocaleString('zh-CN')}</div>
        </div>
        <button class="btn btn-ghost">恢复此版本</button>`;
      row.querySelector('button').addEventListener('click', async () => {
        const ok = await showConfirm('恢复这个版本？', '当前的全部回忆会被替换为这个版本的内容（当前版本也会进入历史，可再次恢复）。');
        if (!ok) return;
        try {
          const data = await ghApi(`/repos/${state.config.repo}/contents/${FILE_MAIN}?ref=${c.sha}`);
          const parsed = JSON.parse(base64ToUtf8(data.content));
          state.entries = parsed.entries || [];
          state.dirty = true;
          await saveAndSync('已恢复该版本');
          closeAllModals();
          renderCurrentRoute();
        } catch (e) {
          toast(`恢复失败：${e.message}`);
        }
      });
      listEl.appendChild(row);
    }
  } catch (e) {
    listEl.innerHTML = `<p class="section-desc">读取失败：${esc(e.message)}</p>`;
  }
}

/* ---------------- 备份：导出 / 导入 ---------------- */

async function exportAll() {
  const media = [];
  for (const e of state.entries) {
    for (const img of e.images || []) {
      if (img.status !== 'local') continue; // 已上传的无需备份
      const blob = await idb.get(localKey(img.id));
      if (blob) media.push({ entryId: e.id, imgId: img.id, name: img.name, data: await blobToBase64(blob) });
    }
  }
  const payload = {
    app: 'shiguang', kind: 'full-backup', version: 1,
    exportedAt: new Date().toISOString(),
    entries: state.entries,
    media,
  };
  const blob = new Blob([JSON.stringify(payload)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = trackURL(URL.createObjectURL(blob));
  a.download = `拾光集备份-${localDateStr()}.json`;
  a.click();
  toast('备份文件已开始下载，建议存到网盘');
}

async function importAll(file) {
  try {
    const data = JSON.parse(await file.text());
    if (data.app !== 'shiguang' || !Array.isArray(data.entries)) throw new Error('不是有效的拾光集备份文件');
    const ok = await showConfirm('导入备份？', `备份包含 ${data.entries.length} 段回忆，将与现有内容合并（同 id 的以备份为准）。`);
    if (!ok) return;
    const map = new Map(state.entries.map(e => [e.id, e]));
    for (const e of data.entries) map.set(e.id, e);
    state.entries = [...map.values()];
    for (const m of data.media || []) {
      const bin = atob(m.data);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      await idb.set(localKey(m.imgId), new Blob([bytes], { type: 'image/jpeg' }));
    }
    await saveAndSync('备份导入完成');
    renderCurrentRoute();
  } catch (e) {
    toast(`导入失败：${e.message}`);
  }
}

/* ---------------- 密码锁 ---------------- */

async function setLock() {
  const v = $('#lockset-input').value.trim();
  if (v.length < 4) { $('#lockset-error').classList.remove('hidden'); return; }
  localStorage.setItem(LS_LOCK, await sha256Hex(v));
  closeAllModals();
  $('#btn-lock-off').classList.remove('hidden');
  toast('访问密码已设置');
}

function checkLockOnBoot() {
  const hash = localStorage.getItem(LS_LOCK);
  if (!hash) return;
  $('#page').classList.add('hidden');
  $('#lock-overlay').classList.remove('hidden');
  const tryUnlock = async () => {
    const v = $('#lock-input').value;
    if (await sha256Hex(v) === hash) {
      $('#lock-overlay').classList.add('hidden');
      $('#page').classList.remove('hidden');
      $('#lock-error').classList.add('hidden');
    } else {
      $('#lock-error').classList.remove('hidden');
      $('#lock-input').value = '';
      $('#lock-input').focus();
    }
  };
  $('#lock-unlock').addEventListener('click', tryUnlock);
  $('#lock-form').addEventListener('submit', e => { e.preventDefault(); tryUnlock(); });
  setTimeout(() => $('#lock-input').focus(), 50);
}

/* ---------------- 弹层 ---------------- */

function openModal(sel) { $(sel).classList.remove('hidden'); }
function closeAllModals() { $$('.modal-backdrop').forEach(m => m.classList.add('hidden')); }

let confirmResolve = null;
function showConfirm(title, text) {
  $('#confirm-title').textContent = title;
  $('#confirm-text').textContent = text;
  openModal('#confirm-modal');
  return new Promise(resolve => { confirmResolve = resolve; });
}

/* ---------------- 事件绑定与启动 ---------------- */

function bindEvents() {
  window.addEventListener('hashchange', navigate);
  $('#search-input').addEventListener('input', renderHome);

  // 同步徽标点击重试
  $('#sync-badge').style.cursor = 'pointer';
  $('#sync-badge').addEventListener('click', () => {
    if (state.syncError) syncNow(true);
  });

  // 写作
  $('#write-save').addEventListener('click', onSaveClick);
  $('#write-delete').addEventListener('click', onDeleteClick);
  $('#image-input').addEventListener('change', e => {
    if (e.target.files.length) onImagesPicked([...e.target.files]);
    e.target.value = '';
  });

  // 设置
  $('#cfg-save').addEventListener('click', onConfigSave);
  $('#cfg-clear').addEventListener('click', onConfigClear);
  $('#btn-history').addEventListener('click', openHistory);
  $('#btn-export').addEventListener('click', exportAll);
  $('#import-input').addEventListener('change', e => {
    if (e.target.files[0]) importAll(e.target.files[0]);
    e.target.value = '';
  });

  // 密码锁
  $('#btn-lock-set').addEventListener('click', () => {
    $('#lockset-input').value = '';
    $('#lockset-error').classList.add('hidden');
    openModal('#lockset-modal');
    setTimeout(() => $('#lockset-input').focus(), 50);
  });
  $('#lockset-ok').addEventListener('click', setLock);
  $('#lockset-form').addEventListener('submit', e => { e.preventDefault(); setLock(); });
  $('#btn-lock-off').addEventListener('click', async () => {
    const ok = await showConfirm('取消访问密码？', '取消后打开页面不再需要密码。');
    if (ok) { localStorage.removeItem(LS_LOCK); $('#btn-lock-off').classList.add('hidden'); toast('已取消访问密码'); }
  });

  // 弹层通用关闭
  $$('[data-close]').forEach(b => b.addEventListener('click', () => {
    b.closest('.modal-backdrop').classList.add('hidden');
    if (confirmResolve) { confirmResolve(false); confirmResolve = null; }
  }));
  $$('.modal-backdrop').forEach(m => m.addEventListener('click', e => {
    if (e.target === m) {
      m.classList.add('hidden');
      if (confirmResolve) { confirmResolve(false); confirmResolve = null; }
    }
  }));
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      closeAllModals();
      if (confirmResolve) { confirmResolve(false); confirmResolve = null; }
    }
  });
  $('#confirm-ok').addEventListener('click', () => {
    closeAllModals();
    if (confirmResolve) { confirmResolve(true); confirmResolve = null; }
  });
}

async function boot() {
  loadState();
  bindEvents();
  checkLockOnBoot();
  updateBadge();
  navigate();
  // 有配置则后台静默同步一次
  if (hasConfig()) syncNow(false);
}

boot();
