/* ============================================================
 * 拾光集 · 私人回忆存档
 * 纯前端单页应用：文字存 GitHub 私有仓库，媒体走同一仓库，
 * 本地 IndexedDB 做图片缓存，localStorage 做状态缓存。
 * ============================================================ */
'use strict';

/* ---------------- 常量与状态 ---------------- */


const LS_LOCK = 'shiguang_lock';

const APP_NAME = '拾光集';

const state = {
  entries: [],
  config: { repo: '', token: '', branch: 'main' },
  versions:{}, pending:{}, comments:[], issue:null,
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
const cacheKey = path =>scoped('media:'+path);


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

const mediaQueue=[];
let mediaWorkers=0;
function drainMedia(){
  while(mediaWorkers<4&&mediaQueue.length){
    const {img,ok,fail,anchor}=mediaQueue.shift();
    if(anchor&&!anchor.isConnected&&anchor.dataset.mounted){ok('');continue}
    mediaWorkers++;
    readMedia(img).then(ok,fail).finally(()=>{mediaWorkers--;drainMedia()});
  }
}
function resolveImageURL(img,anchor=null){
  return new Promise((ok,fail)=>{mediaQueue.push({img,anchor,ok,fail});drainMedia()});
}
async function readMedia(img) {
  if (img.status === 'local' || img.status === 'error-local') {
    const blob = await idb.get(localKey(img.id));
    return blob ? trackURL(URL.createObjectURL(blob)) : '';
  }
  const key = cacheKey(img.path)+':'+(img.sha||'');
  let blob = await idb.get(key);
  if(!blob&&img.sha&&state.baseline&&state.versions['v2/schema.json']){
    const cached=await idb.get('c:'+img.path);
    if(cached&&await mediaHash(cached)===img.sha){blob=cached;await idb.set(key,blob)}
  }
  if (!blob) {
    blob=await ghApi(contents(img.path),{rawBlob:true,headers:{Accept:'application/vnd.github.raw+json'},timeout:90000});
    if(isFilm(img)) blob=blob.slice(0,blob.size,img.mime);
    await idb.set(key, blob);
  }
  return trackURL(URL.createObjectURL(blob));
}

/* ---------------- 路由 ---------------- */

const isFilm=item=>['video/mp4','video/webm'].includes(item?.mime);
const sizeMiB=n=>n<1048576?Math.ceil(n/1024)+' KiB':(n/1048576).toFixed(1)+' MiB';
async function addFilm(file){
  const draft=draftImages;
  if(draft.some(isFilm)) return toast('请先移除已有短片');
  if(!file.size||file.size>25*1048576) return toast('请选择不超过 25 MiB 的非空视频');
  const mime=/\.mp4$/i.test(file.name)?'video/mp4':/\.webm$/i.test(file.name)?'video/webm':'';
  if(!mime) return toast('只支持 MP4 或 WebM');
  const probe=document.createElement('video'),url=URL.createObjectURL(file);
  $('#film-input').disabled=true;
  $('#write-save').disabled=true;
  try{
    await new Promise((ok,fail)=>{

      probe.onerror=()=>{clearTimeout(timer);fail()};
      probe.muted=true;probe.preload='auto';probe.src=url;
      const timer=setTimeout(fail,15000);
      probe.onloadeddata=()=>{clearTimeout(timer);probe.videoWidth?ok():fail()};
    });
    const item={id:uid(),mime,name:file.name,size:file.size,status:'local'};
    await idb.set(localKey(item.id),file.slice(0,file.size,mime));
    if(draft!==draftImages||currentRoute.name!=='write')return;
    draft.push(item);
    if(!$('#write-title').value) $('#write-title').value=file.name.replace(/\.[^.]+$/,'').slice(0,80);
    remember();renderImageList();
  }catch(e){toast('视频无法读取，请检查存储空间或改用 H.264 MP4');}
  finally{URL.revokeObjectURL(url);$('#film-input').disabled=false;if(draft===draftImages) $('#write-save').disabled=false;}
}
function filmPlayer(item,box){
  const load=document.createElement('button');
  load.className='btn btn-primary';
  load.textContent='▷　加载视频 · '+sizeMiB(item.size);
  box.append(load);
  load.onclick=async()=>{
    load.disabled=true;load.textContent='正在加载短片…';
    try{
      const src=await resolveImageURL(item);
      if(!src) throw Error();
      const player=document.createElement('video');
      player.controls=true;player.playsInline=true;player.src=src;
      player.onerror=()=>{load.textContent='无法播放，点击重试';load.disabled=false;player.replaceWith(load)};
      load.replaceWith(player);
      player.play().catch(()=>{});
    }catch{load.disabled=false;load.textContent='加载失败，检查连接后重试'}
  };
}
const views = ['home', 'archive', 'cinema', 'album', 'works', 'letters', 'press','cabinet', 'write', 'entry', 'settings'];
let currentRoute = { name: 'home', param: null };

function parseRoute() {
  const h = location.hash.split('?')[0] || '#/home';
  const parts = h.replace(/^#\//, '').split('/');
  const name = parts[0] || 'home';
  return { name: views.includes(name) ? name : 'home', param: parts[1] ? decodeURIComponent(parts[1]) : null };
}

let originView='home', returnY=0;
const queries=new Map();
history.scrollRestoration='manual';
function navigate() {
  const prev=currentRoute.name;
  if(sections[prev]) queries.set(prev,$('#search-input').value);
  const next=parseRoute().name;
  if(['entry','write'].includes(next) && !['entry','write'].includes(prev)){
    originView=sections[prev]?prev:'home';
    returnY=scrollY;
  }
  currentRoute = parseRoute();
  renderCurrentRoute();
  const restoring=['entry','write'].includes(prev)&&next===originView;
  window.scrollTo(0,restoring?returnY:0);
}

function showView(name) {
  const section = sections[name] ? 'archive' : name;
  document.body.dataset.view = name;
  for (const el of $$('.view')) el.classList.toggle('hidden', el.id !== 'view-' + section);
  for (const el of $$('nav a')) el.classList.toggle('active', el.hash === '#/' + name);
}

function renderCurrentRoute() {
  document.querySelectorAll('#reader video').forEach(v=>{v.pause();v.onerror=null;v.remove()});
  revokeURLs();
  const { name, param } = currentRoute;
  showView(name);
  if (name === 'home') studio();
  else if (sections[name]) collection(name,param);
  else if (name === 'write') renderWrite(param);
  else if (name === 'entry') renderEntry(param);
  else if (name === 'settings') renderSettings();
  updateBadge();
}

/* ---------------- 首页 / 时间线 ---------------- */

let drawAtlas;
function renderHome() {
  queries.set(currentRoute.name,$('#search-input').value);
  const q = ($('#search-input').value || '').trim().toLowerCase();
  const list = $('#timeline');
  list.innerHTML = '';

  $('#issue').hidden=currentRoute.name!=='press'||!state.issue;
  const cabinet=currentRoute.name==='cabinet';
  $('#drawers').hidden=!cabinet;
  if(cabinet) for(const btn of document.querySelectorAll('#drawers button'))btn.setAttribute('aria-pressed',btn.textContent===selectedDrawer);
  $('#atlas').hidden=!cabinet;
  if(cabinet){refreshTea();if(drawAtlas){try{drawAtlas(q)}catch(e){$('#shelf-status').textContent='图鉴暂不可用，请刷新重试'}}else $('#shelf-status').textContent='收藏柜模块未加载，请刷新页面';return}
  const matched = available(currentRoute.name).filter(e=>!cabinet||selectedDrawer==='全部'||e.catalog?.drawer===selectedDrawer).filter(e => !q || !sealed(e))
    .filter(e => !q || Object.values(e.catalog||{}).join(' ').toLowerCase().includes(q) || (e.author||'').toLowerCase().includes(q) ||
      (e.date||'').includes(q) || (e.mood||'').toLowerCase().includes(q) ||
      (e.title || '').toLowerCase().includes(q) ||
      (e.text || '').toLowerCase().includes(q) ||
      (e.tags || []).some(t => t.toLowerCase().includes(q)))
    .sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.createdAt || 0) - (a.createdAt || 0));

  const total = available(currentRoute.name).length;
  $('#home-count').textContent = total === 0
    ? ''
    : `共收好 ${total} 段回忆${state.dirty ? ' · 有未同步的改动' : ''}`;

  if(cabinet) $('#home-count').textContent='当前 '+matched.length+' 件 · 共 '+total+' 件收藏';
  const showEmpty = !matched.length && $('#issue').hidden;
  $('#empty-state').classList.toggle('hidden', !showEmpty);
  if (showEmpty) {
    $('#empty-state .empty-title').textContent = q ? '没有找到相关回忆' : '这里还空着';
    $('#empty-state .empty-sub').textContent = q ? `换个关键词试试，或清除搜索` : sections[currentRoute.name][1];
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
      if (sealed(e)) {
        a.innerHTML = '<small>✉　时间胶囊</small><h3>将在 ' + esc(e.unlock) + ' 开启</h3>';
        g.appendChild(a);
        continue;
      }
      const metaBits = [
        `${e.author?esc(e.author)+' · ':''}<span><b>日期</b> ${esc(e.date || '—')}</span>`,
        (e.tags || []).length ? `<span><b>标签</b> ${esc(e.tags.join(', '))}</span>` : '',
        e.mood ? `<span><b>天气</b> ${esc(e.mood)}</span>` : '',
      ].filter(Boolean).join('');
      const unsynced = hasConfig() && e.images?.some(i => i.status === 'local') ? '<span class="entry-flag">↻ 媒体待同步</span>' : '';
      a.innerHTML = `
        ${catalogInfo(e)}<div class="entry-meta">${metaBits}${unsynced}</div>
        <h3 class="entry-title">${esc(e.title || '未命名')}</h3>
        <p class="entry-snippet">${esc((e.text || '').replace(/\n+/g, ' '))}</p>
        <div class="entry-thumbs" hidden></div>`;
      g.appendChild(a);

      // 异步填缩略图
      const thumbs = a.querySelector('.entry-thumbs');
      const film=e.images?.find(isFilm);
      if(film) a.querySelector('.entry-title').prepend('▷　'+sizeMiB(film.size)+'　');
      (e.images || []).filter(i=>!isFilm(i)).slice(0, currentRoute.name==='album' ? Infinity : 3).forEach(async img => {
        try {
          const url = await resolveImageURL(img,thumbs);
          if (!url||!thumbs.isConnected) return;
          const im = document.createElement('img');
          im.src = url;
          im.alt = esc(img.name || '配图');
          im.loading = 'lazy';
          thumbs.appendChild(im);
          thumbs.hidden = false;
        } catch { /* 单张失败不影响列表 */ }
      });
    }
    list.appendChild(g);g.querySelectorAll('.entry-thumbs').forEach(box=>box.dataset.mounted='1');
  }
  refreshTea();
}

/* ---------------- 写作 / 编辑 ---------------- */

let editingId = null,editStart=null;
let draftImages = []; // {id, name, status, path?, sha?}

async function renderWrite(id) {
  editingId = id;
  draftImages = [];
  const isEdit = !!id;
  const entry = isEdit ? state.entries.find(e => e.id === id) : null;
  if (sealed(entry)) { location.hash='#/letters'; return; }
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
  editStart=entry?JSON.stringify(entry):null;
  restoreDraft(entry);
  renderImageList();
}

function renderImageList() {
  $('#film-tip').textContent=hasConfig()?'保存后同步到私有仓库，请保留原片。':'本地模式 · 仅此浏览器可用，换设备前请设置私有仓库或导出备份。';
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
      remember();
      renderImageList();
    });
    list.appendChild(cell);
    if(isFilm(img)){
      cell.classList.add('movie-cell');
      cell.querySelector('img').replaceWith(document.createTextNode('▷ '+img.name+' · '+sizeMiB(img.size)));
      cell.querySelector('button').setAttribute('aria-label','移除视频');
      continue;
    }
    resolveImageURL(img).then(url => { if(url) cell.querySelector('img').src=url; }).catch(()=>toast('照片暂时无法读取'));
  }
}

async function onImagesPicked(files) {
  const draft=draftImages;
  $('#write-save').disabled=true;
  for (const file of files) {
    try {
      toast('正在压缩照片…', 1500);
      const blob = await compressImage(file);
      const img = { id: uid(), name: file.name, status: 'local' };
      await idb.set(localKey(img.id), blob);
      if(draft!==draftImages || currentRoute.name!=='write') return;
      draftImages.push(img);
    } catch (e) {
      toast(`「${file.name}」处理失败：${e.message}`);
    }
  }
  $('#write-save').disabled=false;
  renderImageList(); remember();
}

async function onSaveClick() {
  if(working)return toast('同步中，请稍后保存');
  if(cacheVersion!==localStorage.getItem(scoped('data')))return toast('其他标签页已更新，草稿已保留，请刷新后核对');
  const btn = $('#write-save');
  const title = $('#write-title').value.trim();
  const text = $('#write-text').value.trim();
  if($('#film-input').disabled) return toast('请等待视频处理完成');
  if(location.hash.endsWith('?cinema')&&!draftImages.some(isFilm))return toast('请先添加视频');
  const kind = $('#kind').value;
  let catalog;
  if(kind==='cabinet'){
    const url=$('#source-url').value.trim();
    if(!title)return toast('请填写收藏名称');
    if(url&&!safeLink(url))return toast('链接请以 https:// 或 http:// 开头');
    catalog={drawer:$('#drawer').value,maker:$('#maker').value.trim(),stars:$('#stars').value,progress:$('#progress').value.trim(),url};
  }
  const author=kind==='press'?$('#byline').value.trim():'';
  if(kind==='press' && !author) return toast('请填写 AI 作者署名');
  const unlock = kind==='letters' ? $('#unlock').value : '';
  if(kind==='letters' && !unlock) return toast('请选择开启日期');
  if (!title && !text && !draftImages.length) { toast('写点什么再收好——标题或正文至少填一个'); return; }

  btn.disabled = true;
  btn.querySelector('span').textContent = '正在收好…';

  const tags = $('#write-tags').value.split(/[,，]/).map(t => t.trim()).filter(Boolean);
  const now = Date.now();
  let entry;
  if (editingId) {
    entry = state.entries.find(e => e.id === editingId);
    if(!entry||JSON.stringify(entry)!==editStart){
      btn.disabled=false;btn.querySelector('span').textContent='重新保存';
      return toast('编辑期间版本发生变化，草稿已保留，请刷新后核对');
    }
    Object.assign(entry, {
      title, text, tags, kind, unlock, author, catalog,
      date: $('#write-date').value || localDateStr(),
      mood: $('#write-mood').value.trim(),
      images: draftImages.map(i => ({ ...i })),
      updatedAt: now,
    });
  } else {
    entry = {
      id: uid(),
      title, text, tags, kind, unlock, author, catalog,
      date: $('#write-date').value || localDateStr(),
      mood: $('#write-mood').value.trim(),
      images: draftImages.map(i => ({ ...i })),
      createdAt: now,
      updatedAt: now,
    };
    state.entries.unshift(entry);
  }

  editStart=JSON.stringify(entry);
  const key=draftKey();
  const active=location.hash;
  const original=localStorage.getItem(key);
  queueItem('entries',entry);
  await saveAndSync(editingId?'已同步修改':undefined);

  const changed=original!==localStorage.getItem(key);
  if(!changed) localStorage.removeItem(key);
  btn.disabled = false;
  btn.querySelector('span').textContent = '收好这段回忆';
  if(changed || location.hash!==active) return;
  if(sealed(entry)){location.hash='#/letters';return;}
  location.hash = `#/entry/${encodeURIComponent(entry.id)}`;
}

async function onDeleteClick() {
  const ok = await showConfirm('删除这段回忆？', '照片和视频文件会保留在仓库里不占正文位置，但这条文字记录删除后只能从「历史版本」找回。');
  if (!ok) return;
  if(working)return toast('请等同步完成');
  const item=state.entries.find(x=>x.id===editingId);
  if(!item||JSON.stringify(item)!==editStart)return toast('编辑期间记录已变化，请刷新核对');
  queueItem('entries',item,true);
  localStorage.removeItem(draftKey());
  await saveAndSync('已删除');
  location.hash = '#/home';
}

/* ---------------- 阅读视图 ---------------- */

async function renderEntry(id) {
  const entry = state.entries.find(e => e.id === id);
  if(sealed(entry)){location.hash='#/letters';return;}
  const reader = $('#reader');
  if (!entry) {
    reader.innerHTML = `
      <a class="btn btn-ghost reader-back" href="#/home">← 返回</a>
      <p class="empty-sub">这段回忆不存在或已被删除。</p>`;
    return;
  }
  const metaBits = [
    `${entry.author?esc(entry.author)+' · ':''}<span><b>日期</b> ${esc(entry.date || '—')}</span>`,
    (entry.tags || []).length ? `<span><b>标签</b> ${esc(entry.tags.join(', '))}</span>` : '',
    entry.mood ? `<span><b>天气</b> ${esc(entry.mood)}</span>` : '',
  ].filter(Boolean).join('');

  const paras = (entry.text || '').split(/\n{2,}/).map(p => `<p>${esc(p)}</p>`).join('');

  reader.innerHTML = `
    <a class="btn btn-ghost reader-back" href="#/${originView}">
      <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m15 18-6-6 6-6"/></svg>
      <span>返回</span>
    </a>
    ${catalogInfo(entry,true)}<div class="reader-meta">${metaBits}</div>
    <h1 class="reader-title">${esc(entry.title || '未命名')}</h1>
    <div class="reader-text">${paras || '<p>（没有正文）</p>'}</div>
    <div class="reader-images"></div>
    <div class="reader-actions">
      <a class="btn btn-ghost" href="#/write/${encodeURIComponent(entry.id)}">
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>
        <span>编辑</span>
      </a>
    </div>`;

  if(entry.kind==='press'){
    const el=document.createElement('div');el.className='tea';reader.append(el);
    refreshTea({id:entry.id,el});
  }
  const box = reader.querySelector('.reader-images');
  for(const item of (entry.images||[]).filter(isFilm)) filmPlayer(item,box);
  for (const img of entry.images || []) {
    if(isFilm(img))continue;
    try {
      const url = await resolveImageURL(img);
      if (!url) continue;
      const im = document.createElement('img');
      im.src = url;
      im.alt = esc(img.name || '配图');
      im.tabIndex=0;
      im.setAttribute('role','button');
      im.onclick=()=>openPhoto(im);
      im.onkeydown=ev=>{if(['Enter',' '].includes(ev.key)){ev.preventDefault();openPhoto(im)}};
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

async function onConfigSave(){
  if(working||requests.size)return toast('请等当前请求完成再切换');
  const repo=$('#cfg-repo').value.trim().replace(/^https:\/\/github\.com\//,'').replace(/\/+$/,'');
  const token=$('#cfg-token').value.trim(),branch=$('#cfg-branch').value.trim()||'main';
  const cfg={repo,token,branch},old=state.config,el=$('#cfg-status');
  if(!/^[\w.-]+\/[\w.-]+$/.test(repo)||!token||!branch||branch.includes('..'))return toast('请检查仓库、分支和令牌');
  if(scope(cfg)!==scope()&&state.dirty&&hasConfig())return toast('请先同步或备份处理待提交内容');
  working=true;el.textContent='正在核对私有仓库…';
  try{
    const c=new AbortController(),timer=setTimeout(()=>c.abort(),18000);
    try{
      const get=async suffix=>{
        const r=await fetch('https://api.github.com/repos/'+repo+suffix,{signal:c.signal,cache:'no-store',headers:{Authorization:'Bearer '+token}});
        if(!r.ok)throw Error('连接失败 '+r.status+'，请核对私仓、令牌及 V2 存档');return r.json();
      };
      if(!(await get('')).private)throw Error('只允许私有仓库');
      const schema=JSON.parse(base64ToUtf8((await get('/contents/v2/schema.json?ref='+encodeURIComponent(branch))).content));
      if(schema.app!=='shiguang'||schema.version!==2)throw Error('目标不是 V2 存档');
    }finally{clearTimeout(timer)}
    if(!old.repo&&state.dirty){
      if(!confirm('把本机待同步的记录带到此私仓？其他仓库数据不会自动转移。'))return;
      const key='sg2:'+scope(cfg)+':data',dest=readLocal(key,{entries:[],comments:[],pending:{}});dest.pending??={};
      for(const [p,v] of Object.entries(state.pending)){
        if(dest.pending[p])throw Error('目标缓存中有相同 ID 的草稿，请先导出备份');
        dest.pending[p]=v;dest[v.type]??=[];dest[v.type].push(v.value);
      }
      localStorage.setItem(key,JSON.stringify(dest));
    }
    localStorage.setItem('sg2:config',JSON.stringify(cfg));location.reload();
  }catch(e){el.textContent=e.message;el.className='cfg-status err'}finally{working=false}
}
function onConfigClear(){
  if(working||requests.size)return toast('请等当前操作完成');
  if(!confirm('解除本机连接？此仓库缓存和待同步内容将分开保留，重新连接后可见。'))return;
  localStorage.setItem('sg2:config',JSON.stringify({repo:'',branch:'main',token:''}));location.reload();
}
async function openHistory(){
  const el=$('#history-list');el.textContent='正在查询历史…';openModal('#history-modal');
  if(!hasConfig()){el.textContent='请先连接私有仓库';return}
  const cfg=state.config;
  try{
    const commits=await ghApi(baseURL()+'/commits?sha='+encodeURIComponent(cfg.branch)+'&path=v2&per_page=30');
    el.textContent='选择提交查看变更。恢复会新增副本，不覆盖其他记录。旧版历史保留在原仓库中。';
    for(const c of commits){
      const btn=document.createElement('button'),row=document.createElement('div');
      btn.className='btn btn-ghost';btn.textContent=new Date(c.commit.committer.date).toLocaleString()+' · '+c.commit.message.split('\n')[0].slice(0,36);
      el.append(btn,row);
      btn.onclick=async()=>{
        try{
          ensureConfig(cfg);const detail=await ghApi(baseURL()+'/commits/'+c.sha);
          row.replaceChildren();
          for(const f of detail.files){
            const m=f.filename.match(/^v2\/(entries|comments)\/([\w-]+)\.json$/);if(!m)continue;
            const b=document.createElement('button');b.className='btn btn-ghost';b.textContent=(m[1]==='entries'?'记录 ':'留言 ')+m[2];
            row.append(b);
            b.onclick=async()=>{
              try{
                if(working)return toast('请等同步完成');
                let d=await ghApi(contents(f.filename,c.sha),{notFoundOk:true});
                let x=d&&JSON.parse(base64ToUtf8(d.content));
                if(!x||x.deleted){
                  d=await ghApi(contents(f.filename,c.parents[0].sha));x=JSON.parse(base64ToUtf8(d.content));
                }
                if(x.deleted||sealed(x))return toast('此版本不可恢复或仍在封存中');
                validate(m[1],x,m[2]);
                if(!confirm('将此版本恢复为新副本？\n'+preview(x)))return;
                queueItem(m[1],{...x,id:uid(),updatedAt:Date.now()});
                await saveAndSync('已恢复副本');closeAllModals();
              }catch(e){toast(e.message)}
            };
          }
          if(!row.childNodes.length)row.textContent='此提交不包含普通条目';
        }catch(e){toast(e.message)}
      }
    }
  }catch(e){el.textContent=e.message}
}


/* ---------------- 备份：导出 / 导入 ---------------- */

async function exportAll() {
  const media = [];
  for (const e of state.entries) {
    for (const img of e.images || []) {
      const url=await resolveImageURL(img);
      if(!url) throw Error('媒体文件不完整，请检查连接再导出');
      const blob=await fetch(url).then(r=>r.blob());
      if (blob) media.push({ entryId: e.id, imgId: img.id, name: img.name, data: await blobToBase64(blob) });
    }
  }
  const payload = {
    app: 'shiguang', kind: 'full-backup', version: 1,
    exportedAt: new Date().toISOString(),
    entries:state.entries,comments:state.comments,issue:state.issue,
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
    if(working)return toast('请等同步完成');
    if(data.kind!=='full-backup')throw Error('请选择本网站导出的完整记录备份');
    if(data.app!=='shiguang'||!Array.isArray(data.entries))throw Error('备份格式错误');
    for(const [type,items] of [['entries',data.entries],['comments',data.comments||[]]]){
      if(new Set(items.map(x=>x.id)).size!==items.length)throw Error('备份有重复 ID');
      for(const item of items)validate(type,item,item.id);
    }
    const ok = await showConfirm('导入备份？', `备份包含 ${data.entries.length} 段回忆，将与现有内容合并（同 id 的以备份为准）。`);
    if (!ok) return;
    const map = new Map(data.entries.map(e => [e.id,e]));
    for (const m of data.media || []) {
      const bin = atob(m.data);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const image=map.get(m.entryId)?.images?.find(i=>i.id===m.imgId);
      if(!image) throw Error('照片索引不完整');
      const blob=new Blob([bytes],{type:isFilm(image)?image.mime:'image/jpeg'});
      if(image.path && hasConfig() && state.entries.some(e=>e.images?.some(img=>img.path===image.path))) {
        await idb.set(cacheKey(image.path)+':'+(image.sha||''),blob);
      } else {
        image.status='local';
        if(image.path) {image.id=uid();delete image.path;delete image.sha;}
        await idb.set(localKey(image.id),blob);
      }
    }
    if(!state.issue&&data.issue&&Array.isArray(data.issue.paragraphs))state.issue=data.issue;
    for(const item of data.entries)queueItem('entries',item);
    for(const item of data.comments||[])queueItem('comments',item,!!item.deleted);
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

function checkLockOnBoot(start) {
  const hash = localStorage.getItem(LS_LOCK);
  if(!hash)return start();
  $('#lock-overlay').classList.remove('hidden');
  const tryUnlock = async () => {
    const v = $('#lock-input').value;
    if (await sha256Hex(v) === hash) {
      $('#lock-overlay').classList.add('hidden');
      start();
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
    if (!hasConfig()) location.hash='#/settings'; else if(currentRoute.name==='write') toast('先收好这段回忆再同步'); else syncNow(true);
  });

  // 写作
  $('#write-save').addEventListener('click', async()=>{
    try {await onSaveClick();} catch(e){
      $('#write-save').disabled=false;
      $('#write-save span').textContent='重新保存';
      toast('保存失败，请检查本机存储空间');
    }
  });
  $('#write-delete').addEventListener('click', onDeleteClick);
  $('#image-input').addEventListener('change', e => {
    if (e.target.files.length) onImagesPicked([...e.target.files]);
    e.target.value = '';
  });

  // 设置
  $('#cfg-save').addEventListener('click', onConfigSave);
  $('#cfg-clear').addEventListener('click', onConfigClear);
  $('#btn-history').addEventListener('click', openHistory);
  $('#btn-export').addEventListener('click', ()=>exportAll().catch(e=>toast('备份中止：'+e.message)));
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

let refreshTea=()=>{},started=false;
function boot(){
  if(started)return;
  started=true;
  try{
    loadState();bindEvents();setupStudio();
    $('#page').classList.remove('hidden');
    $('#stop-sync').onclick=()=>{cancelled++;for(const c of requests)c.abort()};
    $('#retry-sync').onclick=()=>syncNow(true);
    $('#old-review').onclick=reviewLegacy;
    $('#old-local').onclick=()=>{const d=readLocal('shiguang_v1',{});if(!d.entries||!d.dirty)return toast('没有旧版待同步记录');if(scope(d.config)!==scope())return toast('请连接原仓库');state.legacyPending=true;reviewLegacy()};
    renderConflicts();updateBadge();navigate();
    window.dispatchEvent(new Event('sg-ready'));
    if(hasConfig()&&currentRoute.name!=='write')syncNow(false);
  }catch(e){toast('初始化未完成：'+e.message,12000)}
}

const sections = {
  archive:['记忆档案馆','按年份翻阅日常、作品与已经开启的信。'],
  cinema:['私人放映室','收藏日常短片，点开一条记录再加载播放。'],
  album:['光影相册','写一笔，添加照片，画面就会在这里汇集。'],
  cabinet:['收藏柜','把喜欢的歌、读过的书和想做的事，分格收好。'],
  press:['月下文集','月下编辑室收录 AI 原创故事、诗歌和随笔。'],
  works:['创作馆','把画作、灵感和创作过程收藏在一起。'],
  letters:['时间胶囊','给未来的自己写封信。开启日期只控制页面展示，备份和云端仍含原文。']
};
const sealed=e=>e?.kind==='letters' && e.unlock>localDateStr();
function available(name){
  if(name==='cabinet') return state.entries.filter(e=>e.kind==='cabinet');
  return state.entries.filter(e=>e.kind!=='cabinet').filter(e=> name==='press'?e.kind==='press':e.kind!=='press' && (name==='letters'?e.kind===name:!sealed(e) &&
    (name==='cinema'?e.images?.some(isFilm):name==='album'?e.images?.some(i=>!isFilm(i)):name==='works'?e.kind===name:true)));
}
function collection(name,param){
  const curator={archive:'白龙娘　·　幻想图书馆',cabinet:'GLM 娘　·　松影藏室',cinema:'Grok 娘　·　星幕剧场',album:'Gemini 娘　·　海风照相馆',works:'Muse 娘　·　晴光画室',letters:'Claude 娘　·　星夜邮局',press:'Kimi 娘　·　月下编辑室'};
  $('#keeper').textContent=curator[name]||'';
  $('#section-title').textContent=sections[name][0];
  $('#intro').textContent=sections[name][1];
  for(const el of [$('#add-entry'),$('#empty-state .btn')]){
    el.href=name==='cinema'?'#/write?cinema':'#/write'+(name==='cabinet'||name==='works'||name==='letters'||name==='press'?'?'+name:'');
    el.textContent=({cabinet:'添加收藏',cinema:'上传视频',press:'收录来稿',letters:'写一封信',works:'收录作品',album:'添加照片'})[name]||'写一笔';
  }
  $('#search-input').value=param==='search'?'':queries.get(name)||'';
  renderHome();
  if(name==='cinema'){
    const films=available('cinema').flatMap(e=>e.images.filter(isFilm));
    $('#intro').textContent='已收录 '+films.length+' 部 · '+sizeMiB(films.reduce((n,f)=>n+f.size,0))+'　点开记录后加载播放。';
  }
  if(param==='search') $('#search-input').focus();
}
function studio(){
  const d=new Date(), hour=d.getHours();
  $('#today').textContent=d.toLocaleDateString('zh-CN',{year:'numeric',month:'long',day:'numeric',weekday:'long'});
  $('#hello').textContent=hour<6?'夜深了，还想写点什么？':hour<12?'早安，今天有什么期待？':hour<18?'今天，想写点什么？':'今天辛苦了，留下一点回忆吧。';
  illuminate();
  const latest=$('#latest');
  latest.replaceChildren();
  const records=available('archive').sort((x,y)=>y.updatedAt-x.updatedAt);
  const anniversary=records.find(e=>e.date?.slice(5)===localDateStr().slice(5)&&e.date<localDateStr());
  if(anniversary) records.unshift(...records.splice(records.indexOf(anniversary),1));
  for(const e of records.slice(0,3)){
    const link=document.createElement('a');
    link.href='#/entry/'+encodeURIComponent(e.id);
    link.innerHTML='<small>'+ (anniversary===e?'那年今日 · ':'') +esc(e.date||'')+'</small><h3>'+esc(e.title||'未命名')+'</h3><p>'+esc((e.text||'').slice(0,65))+'</p>';
    latest.append(link);
    const cover=e.images?.find(i=>!isFilm(i));if(cover) resolveImageURL(cover).then(url=>{
      if(url){const img=new Image(); img.src=url; img.alt=''; link.prepend(img);}
    }).catch(()=>{});
  }
  if(!records.length) latest.innerHTML='<a href="#/write">＋　写下第一段回忆</a><a href="#/settings">本机保存与云端设置 ›</a>';
}
function illuminate(){
  const hour=new Date().getHours();
  const dark=(localStorage.getItem('sg-light')|| (hour>=20||hour<6?'night':'day'))==='night';
  $('.scene').classList.toggle('night',dark);
  $('#lamp').textContent=dark?'☀ 暖阳':'☾ 夜色';
}
const categories=['歌单','书单','影视','游戏','心愿','其他'];
let selectedDrawer='全部';
function safeLink(raw){
  try{const u=new URL(raw);return ['https:','http:'].includes(u.protocol)?u.href:''}catch{return ''}
}
function catalogInfo(e,detail=false){
  if(e.kind!=='cabinet')return '';
  const c=e.catalog||{};
  const url=safeLink(c.url);
  const label=[c.drawer,c.maker,c.progress,c.stars].filter(Boolean).map(esc).join(' · ');
  return '<p class="catalog-note">'+label+'</p>'+(detail&&url?'<a target="_blank" rel="noopener noreferrer" class="btn btn-ghost" href="'+esc(url)+'">打开收藏链接 ↗</a>':'');
}
function toggleCatalog(){
  const yes=$('#kind').value==='cabinet';
  $('#catalog').hidden=!yes;
  $('#write-title').placeholder=yes?'收藏名称':'给这段回忆起个标题';
  $('#write-text').placeholder=yes?'摘录、感想、喜欢的理由…':'那天发生了什么？慢慢写，不着急。';
  $('#write-save span').textContent=yes?'放入收藏柜':'收好这段回忆';
}
const fields=['write-title','write-text','write-tags','write-mood','write-date','kind','unlock','byline','drawer','maker','stars','progress','source-url'];
function draftKey(){return scoped('sg-draft-'+(editingId||location.hash.split('?')[1]||'diary'));}
function remember(){
  if(currentRoute.name!=='write') return;
  try {
    localStorage.setItem(draftKey(),JSON.stringify({values:fields.map(id=>$('#'+id).value),images:draftImages}));
    $('#draft-note').textContent='草稿已存本机';
    $('#discard').hidden=false;
  } catch {toast('草稿未保存，请检查浏览器空间');}
}
function restoreDraft(entry){
  $('#kind').value=entry?.kind||(['works','letters','press','cabinet'].includes(location.hash.split('?')[1])?location.hash.split('?')[1]:'diary');
  const info=entry?.catalog||{};
  $('#drawer').value=info.drawer||(selectedDrawer==='全部'?'歌单':selectedDrawer);
  $('#maker').value=info.maker||'';
  $('#stars').value=info.stars||'';
  $('#progress').value=info.progress||'';
  $('#source-url').value=info.url||'';
  $('#byline').value=entry?.author||'';
  $('#unlock').value=entry?.unlock||'';
  let draft=null;try{draft=readLocal(draftKey())}catch{toast('草稿无法读取，已保留原件')}
  if(draft&&Array.isArray(draft.values)&&Array.isArray(draft.images)){
    fields.forEach((id,i)=>$('#'+id).value=draft.values[i]??'');
    draftImages=draft.images;
  }
  $('#byline').hidden=$('#kind').value!=='press';
  $('#seal').hidden=$('#kind').value!=='letters';
  toggleCatalog();
  $('#discard').hidden=!draft;
  $('#draft-note').textContent=draft?'已恢复本机草稿':'';
}
function openPhoto(image){
  const dialog=$('#zoom');
  const images=Array.from(image.parentElement.querySelectorAll('img'));
  let i=images.indexOf(image);
  function show(step){
    i=(i+step+images.length)%images.length;
    $('#zoom img').src=images[i].src;
    $('#zoom img').alt=images[i].alt;
    $('#zoom span').textContent=(i+1)+' / '+images.length;
  }
  $('#prev-photo').hidden=$('#next-photo').hidden=images.length===1;
  $('#prev-photo').onclick=()=>show(-1);
  $('#next-photo').onclick=()=>show(1);
  dialog.onkeydown=e=>{
    if(e.key==='ArrowLeft') show(-1);
    if(e.key==='ArrowRight') show(1);
  };
  let x,y;
  dialog.ontouchstart=e=>{x=e.touches[0].clientX;y=e.touches[0].clientY};
  dialog.ontouchend=e=>{
    const dx=e.changedTouches[0].clientX-x;
    if(Math.abs(dx)>55 && Math.abs(dx)>Math.abs(e.changedTouches[0].clientY-y)) show(dx<0?1:-1);
  };
  show(0);
  dialog.showModal();
}
function setupStudio(){
  try{drawAtlas=setupAtlas()}catch{drawAtlas=null}
  try{const tea=setupTea();refreshTea=(args)=>{try{tea(args)}catch(e){toast('茶话会暂不可用：'+e.message)}}}catch{$('#tea-tabs').hidden=true}
  for(const label of ['全部',...categories]){
    const b=document.createElement('button');b.textContent=label;
    b.onclick=()=>{selectedDrawer=label;renderHome()};
    $('#drawers').append(b);
    if(label!=='全部') $('#drawer').add(new Option(label,label));
  }
  $('#kind').addEventListener('change',toggleCatalog);
  $('#film-input').onchange=e=>{const f=e.target.files[0];e.target.value='';if(f)addFilm(f)};
  $('#dismiss').onclick=()=>$('#zoom').close();
  $('#zoom').onclick=e=>{if(e.target===$('#zoom')) $('#zoom').close()};
  $('#sync-badge').onkeydown=e=>{if(['Enter',' '].includes(e.key)){e.preventDefault();e.currentTarget.click()}};
  window.addEventListener('hashchange',()=>$('#zoom').close());
  const art=$('#art-view');
  $('#see-art').onclick=()=>{
    const name=currentRoute.name;
    if(!['archive','cabinet','cinema','album','works','letters','press'].includes(name)) return;
    $('#art-view img').src=({archive:'library',works:'muse'}[name]||name)+'.webp?v=7';
    art.showModal();
  };
  art.onclick=()=>art.close();
  window.addEventListener('hashchange',()=>art.close());
  $('.journal').onclick=e=>{e.preventDefault();$('#recent').scrollIntoView();};
  $('#lamp').onclick=()=>{
    localStorage.setItem('sg-light',$('.scene').classList.contains('night')?'day':'night');
    illuminate();
  };
  $('#random').onclick=()=>{
    const pool=available('archive');
    if(!pool.length) return toast('书里还没有回忆，先写一笔吧。');
    location.hash='#/entry/'+encodeURIComponent(pool[Math.floor(Math.random()*pool.length)].id);
  };
  $('#cloud').onclick=()=>toast('小团子醒了，替你看着书房呢。');
  $('.editor-body').oninput=e=>{
    $('#byline').hidden=$('#kind').value!=='press';
  $('#seal').hidden=$('#kind').value!=='letters';
    if(fields.includes(e.target.id)) remember();
  };
  $('#discard').onclick=async()=>{
    if(await showConfirm('舍弃这份草稿？','已正式保存的内容会保留。')){
      localStorage.removeItem(draftKey());renderWrite(editingId);
    }
  };
}

checkLockOnBoot(boot);


// Settings controls never persist the reveal state or log clipboard contents.
(() => {
  const field = document.getElementById('cfg-token');
  const eye = document.getElementById('token-eye');
  const copy = document.getElementById('token-copy');
  const note = document.getElementById('token-feedback');
  if (!field || !eye || !copy || !note) return;
  const hint = note.textContent;
  let timer;
  function mask() {
    clearTimeout(timer);
    field.type = 'password';
    eye.title = '显示令牌';
    eye.setAttribute('aria-label', eye.title);
    note.textContent = hint;
  }
  eye.onclick = () => {
    if (field.type === 'text') return mask();
    if (!field.value.trim()) { note.textContent = '请先填写令牌'; return; }
    field.type = 'text';
    eye.title = '隐藏令牌';
    eye.setAttribute('aria-label', eye.title);
    note.textContent = '令牌已显示，15 秒后自动隐藏';
    timer = setTimeout(mask, 15000);
  };
  copy.onclick = async () => {
    mask();
    if (!field.value.trim()) { note.textContent = '请先填写令牌'; return; }
    try {
      await navigator.clipboard.writeText(field.value.trim());
      note.textContent = '令牌已复制，使用后请清除剪贴板记录';
    } catch {
      note.textContent = '复制受限，请点小眼睛后手动选中复制';
    }
  };
  for (const event of ['hashchange', 'pagehide', 'blur']) window.addEventListener(event, mask);
  document.addEventListener('visibilitychange', () => { if (document.hidden) mask(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') mask(); });
})();
