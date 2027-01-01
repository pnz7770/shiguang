/* 音乐档案 · 网易云所有时间 Top100
 * 独立自包含模块：不修改 atlas.js / app.js / styles.css。
 * 数据存于私有数据仓 cabinet/music-archive.json（与豆瓣图鉴同目录）。
 * 任何异常都被隔离在本模块内部，不影响既有图鉴、Steam 与网易云年鉴。
 */
(function () {
  'use strict';

  function init(){
  try {
    if (window.__musicArchiveLoaded) return;
    window.__musicArchiveLoaded = true;

    const FILE_PATH = '/contents/cabinet/music-archive.json';
    const LS_CACHE=scoped('music-cache'),DRAFT=scoped('music-draft');
    let generation=0;
    const STALE_MS = 15000;

    let currentData = null;
    let fileSha = null;
    let lastFetch = 0;
    let lastConfigKey = '';
    let fetching = false;
    let saving = false;
    let cardEl = null;
    let dialogEl = null;
    let searchQuery = '';

    const $esc = (s) => {
      if (typeof window.esc === 'function') return window.esc(s);
      return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
      }[c]));
    };

    function toastMsg(msg, ms) {
      if (typeof window.toast === 'function') window.toast(msg, ms);
    }

    function appState() {
      try { return (typeof state !== 'undefined' && state) ? state : null; } catch (_) { return null; }
    }
    function hasCloud() {
      const st = appState();
      return typeof window.hasConfig === 'function' && window.hasConfig()
        && typeof window.ghApi === 'function' && !!(st && st.config);
    }

    function toB64Utf8(str) {
      if (typeof window.utf8ToBase64 === 'function') return window.utf8ToBase64(str);
      return btoa(unescape(encodeURIComponent(str)));
    }

    function fromB64Utf8(b64) {
      if (typeof window.base64ToUtf8 === 'function') return window.base64ToUtf8(b64);
      return decodeURIComponent(escape(atob(String(b64).replace(/\s/g, ''))));
    }

    function saveCache() {
      try {
        if (currentData) localStorage.setItem(LS_CACHE, JSON.stringify({ data: currentData, sha: fileSha }));
      } catch (_) {}
    }

    function loadCache() {
      try {
        const raw = localStorage.getItem(LS_CACHE);
        if (!raw) return;
        const obj = JSON.parse(raw);
        if (obj && obj.data && Array.isArray(obj.data.tracks) && obj.data.tracks.length) {
          currentData = obj.data;
          fileSha = obj.sha || null;
        }
      } catch (_) {}
    }

    function normalizeData(raw) {
      const tracksIn = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.tracks) ? raw.tracks : null);
      if (!tracksIn || !tracksIn.length) throw new Error('榜单文件中没有 tracks 列表');
      if (tracksIn.length > 1000) throw new Error('榜单条目不能超过 1000 首');

      const key=t=>JSON.stringify([t.title,t.artist,t.version||''].map(s=>String(s||'').trim().toLowerCase()));
      const existing=new Map(),incoming=new Map();
      for(const t of tracksIn){const k=key(t||{});incoming.set(k,(incoming.get(k)||0)+1)}
      if (currentData && Array.isArray(currentData.tracks)) {
        currentData.tracks.forEach((t) => { const k=key(t);existing.set(k,existing.has(k)?null:t); });
      }

      const seen = new Set();
      const out = tracksIn.map((item, i) => {
        if (!item || typeof item !== 'object') throw new Error('第 ' + (i + 1) + ' 条格式不正确');
        const rank = Number(item.rank != null ? item.rank : i + 1);
        const title = String(item.title == null ? '' : item.title).trim();
        const artist = String(item.artist == null ? '' : item.artist).trim();
        const plays = Number(item.plays == null ? 0 : item.plays);
        if (!title) throw new Error('第 ' + (i + 1) + ' 首缺少歌名 title');
        if (!Number.isSafeInteger(rank) || rank <= 0 || seen.has(rank)) throw new Error('名次 rank 无效或重复：' + item.rank);
        seen.add(rank);
        const prev=incoming.get(key(item))===1?existing.get(key(item)):null;
        let coverUrl = typeof item.coverUrl === 'string' ? item.coverUrl : '';
        if (!Object.hasOwn(item,"coverUrl") && prev && prev.coverUrl) coverUrl = prev.coverUrl;
        if (coverUrl&&!/^https:\/\//i.test(coverUrl)) coverUrl='';
        let color = typeof item.color === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(item.color) ? item.color : '';
        if (!Object.hasOwn(item,"color") && prev && prev.color) color = prev.color;
        return {
          ...(typeof item.version==='string'?{version:item.version}:{}),rank,
          title: title,
          artist: artist,
          plays: Number.isFinite(plays) && plays >= 0 ? Math.round(plays) : 0,
          coverUrl: coverUrl,
          color: color || '#5a4a52'
        };
      });
      out.sort((a, b) => a.rank - b.rank);
      return {
        app: 'shiguang-music-archive',
        version: 1,
        title: (raw && typeof raw.title === 'string' && raw.title) ? raw.title : '网易云音乐 · 所有时间听歌排行',
        source: (raw && typeof raw.source === 'string') ? raw.source : '',
        updatedAt: (raw && typeof raw.updatedAt === 'string') ? raw.updatedAt : new Date().toISOString().slice(0, 10),
        tracks: out
      };
    }

    async function loadRemote(force) {
      if(fetching)return;
      if(saving||readLocal(DRAFT)){updateCard('本机稿待同步');return}
      const ticket=generation,origin=appState().config;
      if (!hasCloud()) { updateCard(); return; }
      if (typeof window.verifyPrivate === 'function') {
        try { await window.verifyPrivate(); } catch (e) { updateCard('需私有仓库'); return; }
      }
      const cfg = appState().config;
      const ck = cfg.repo + '@' + cfg.branch;
      const now = Date.now();
      if(fetching||ticket!==generation||saving)return;
      if (!force && ck === lastConfigKey && now - lastFetch < STALE_MS) return;
      fetching = true;
      updateCard('读取中…');
      try {
        const res = await window.ghApi('/repos/' + cfg.repo + FILE_PATH + '?ref=' + encodeURIComponent(cfg.branch), { cache: 'no-store' });
        if(ticket!==generation||origin!==appState().config||saving||readLocal(DRAFT))return;
        const data = normalizeData(JSON.parse(fromB64Utf8(res.content)));
        currentData = data;
        fileSha = res.sha;
        lastFetch = Date.now();
        lastConfigKey = ck;
        saveCache();
        updateCard();
        renderDialogList();
      } catch (e) {
        if (e && e.status === 404) {
          updateCard('云端尚无榜单，可导入 JSON');
        } else {
          updateCard(currentData ? '使用本机缓存显示' : '云端读取失败，可重试');
        }
      } finally {
        fetching = false;
      }
    }

    async function saveData(next) {
      if (saving) { toastMsg('正在保存中，请稍候'); return false; }
      saving=true;generation++;
      updateCard('正在保存…');
      try {
        const prior=readLocal(DRAFT);
        if(prior&&!same(prior.data,next))throw Error('请先处理待同步的本机稿');
        localStorage.setItem(DRAFT,JSON.stringify({data:next,sha:fileSha}));
        currentData = next;
        if (!hasCloud()) {
          saveCache();
          toastMsg('已更新本机显示（连接私有仓库后可保存到云端）');
          updateCard('本机临时保存');
          return true;
        }
        if (typeof window.verifyPrivate === 'function') await window.verifyPrivate();
        const cfg = appState().config;
        const bodyObj = {
          message: '拾光集：更新音乐档案榜单',
          branch: cfg.branch,
          content: toB64Utf8(JSON.stringify(next))
        };
        const remote=await window.ghApi('/repos/'+cfg.repo+FILE_PATH+'?ref='+encodeURIComponent(cfg.branch),{notFoundOk:true});
        ensureConfig(cfg);
        if(remote&&same(JSON.parse(fromB64Utf8(remote.content)),next)){
          fileSha=remote.sha;localStorage.removeItem(DRAFT);saveCache();updateCard('已核对云端');return true;
        }
        if((remote?.sha||null)!==fileSha)throw Error('云端已变化，请先导出本机稿，再刷新核对');
        if (fileSha) bodyObj.sha = fileSha;
        const res = await window.ghApi('/repos/' + cfg.repo + FILE_PATH, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(bodyObj)
        });
        ensureConfig(cfg);
        fileSha=res.content.sha;localStorage.removeItem(DRAFT);
        lastFetch = Date.now();
        lastConfigKey = cfg.repo + '@' + cfg.branch;
        saveCache();
        toastMsg('音乐档案已更新并同步到私有仓库');
        updateCard('已同步私有仓库');
        return true;
      } catch (e) {
        toastMsg('云端保存失败：' + (e && e.message ? e.message : '请检查网络') + (readLocal(DRAFT)?'（待同步稿已保留）':'（请保留原文件）'), 5000);
        updateCard('同步失败，已存本机');
        return false;
      } finally {
        saving = false;updateCard();
      }
    }

    function downloadJSON(data) {
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = '音乐档案-听歌排行.json';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    }

    function handleFile(file) {
      if (!file) return;
      const reader = new FileReader();
      reader.onload = async () => {
        let parsed, next;
        try {
          parsed = JSON.parse(String(reader.result || ''));
          next = normalizeData(parsed);
        } catch (err) {
          toastMsg('导入失败：' + (err && err.message ? err.message : '不是有效的榜单 JSON'), 5000);
          return;
        }
        const ok = window.confirm('导入 ' + next.tracks.length + ' 首歌曲，替换当前音乐档案榜单？\n（原榜单已被本次导入覆盖的部分不可自动撤销，建议先导出备份）');
        if (!ok) return;
        const prev = currentData;
        const saved = await saveData(next);
        if (!saved && !hasCloud()) currentData = prev;
        updateCard();
        renderDialogList();
      };
      reader.readAsText(file, 'utf-8');
    }

    function injectStyles() {
      if (document.getElementById('ma-style')) return;
      const st = document.createElement('style');
      st.id = 'ma-style';
      st.textContent = [
        '#music-archive-section{margin:14px 0 18px;padding:19px 22px;border-radius:16px;border:1px solid rgba(255,216,161,.28);background:linear-gradient(110deg,#1b1930,#28213d 58%,#35233c);color:#fff5e8;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:14px;box-shadow:0 12px 30px rgba(22,14,35,.18),0 0 0 1px rgba(255,216,161,.06) inset}',
        '#music-archive-section .ma-title{font-family:"Iowan Old Style","Palatino Linotype",Palatino,"Songti SC","Noto Serif CJK SC",serif;font-size:21px;font-weight:700;letter-spacing:.04em;margin:0 0 5px;color:#ffe0ae}',
        '#music-archive-section .ma-sub{font-size:12.5px;color:#c9bbd2;margin:0}',
        '#music-archive-section .ma-actions{display:flex;flex-wrap:wrap;gap:8px;align-items:center}',
        '#music-archive-section button,#ma-dialog button{font-family:inherit;cursor:pointer;border-radius:100px;padding:8px 15px;min-height:40px;font-size:13.5px;border:1px solid rgba(255,216,161,.42);background:rgba(255,255,255,.04);color:#ffe0ae;transition:background-color .2s,color .2s,border-color .2s,transform .2s}',
        '#music-archive-section button:hover,#ma-dialog button:hover{background:rgba(255,216,161,.16);border-color:#ffd8a1;color:#fff;transform:translateY(-1px)}',
        '#music-archive-section button.ma-primary,#ma-dialog button.ma-primary{background:#f5992c;border-color:#f5992c;color:#211629;font-weight:700;box-shadow:0 5px 16px rgba(245,153,44,.22)}',
        '#music-archive-section button.ma-primary:hover,#ma-dialog button.ma-primary:hover{background:#d97d12;border-color:#d97d12;color:#fff}',
        '#music-archive-section button:focus-visible,#ma-dialog button:focus-visible,#ma-dialog input:focus-visible{outline:2px solid #4e7f9d;outline-offset:2px}',
        'dialog#ma-dialog{padding:0;border:1px solid rgba(255,216,161,.42);border-radius:22px;width:min(920px,95vw);max-width:95vw;height:min(88dvh,840px);max-height:94dvh;background:linear-gradient(145deg,#19152a,#25203a 58%,#30213d);color:#fff5e8;margin:auto;overflow:hidden;box-shadow:0 28px 90px rgba(10,7,20,.55),0 0 0 1px rgba(255,216,161,.1) inset}',
        'dialog#ma-dialog::backdrop{background:rgba(10,8,20,.68);backdrop-filter:blur(5px)}',
        '#ma-dialog .ma-head{padding:18px 24px 14px;border-bottom:1px solid rgba(255,216,161,.18);display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;background:linear-gradient(90deg,rgba(255,216,161,.08),transparent 62%)}',
        '#ma-dialog .ma-h-title{font-family:"Iowan Old Style","Palatino Linotype",Palatino,"Songti SC",serif;font-size:22px;font-weight:700;letter-spacing:.04em;margin:0;color:#ffe0ae}',
        '#ma-dialog .ma-h-sub{font-size:12px;color:#c9bbd2;margin-top:5px}',
        '#ma-dialog .ma-tools{padding:12px 24px;display:flex;gap:10px;align-items:center;border-bottom:1px solid rgba(255,216,161,.12);background:rgba(8,7,18,.18)}',
        '#ma-dialog .ma-search{flex:1;min-width:140px;background:rgba(255,255,255,.05);border:1px solid rgba(255,216,161,.2);border-radius:999px;padding:10px 16px;font-size:14.5px;color:#fff5e8}',
        '#ma-dialog .ma-search:focus{outline:none;border-color:#ffd8a1;box-shadow:0 0 0 3px rgba(255,216,161,.12)}',
        '#ma-dialog .ma-list{height:calc(100% - 158px);overflow-y:auto;padding:10px 16px 24px;box-sizing:border-box}',
        '#ma-dialog .ma-row{display:flex;align-items:center;gap:14px;padding:11px 12px;margin:3px 0;border:1px solid transparent;border-radius:13px;transition:background .2s,border-color .2s,transform .2s}',
        '#ma-dialog .ma-row:hover{background:linear-gradient(90deg,rgba(255,216,161,.12),rgba(108,159,190,.08));border-color:rgba(255,216,161,.18);transform:translateX(3px)}',
        '#ma-dialog .ma-rank{width:34px;flex-shrink:0;text-align:center;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:14px;color:#b9a9c8}',
        '#ma-dialog .ma-rank.top{font-weight:700;color:#c97812;font-size:16px}',
        '#ma-dialog .ma-cover{position:relative;width:54px;height:54px;flex-shrink:0;border-radius:8px;overflow:hidden;border:1px solid rgba(87,80,63,.18);background:#e9dfd3}',
        '#ma-dialog .ma-cover img{position:relative;z-index:1;width:100%;height:100%;object-fit:cover;display:block;background:transparent}',
        '#ma-dialog .ma-fb{position:absolute;inset:0;z-index:0;display:flex;flex-direction:column;align-items:center;justify-content:center;color:rgba(255,255,255,.92);font-weight:700;font-size:20px;text-shadow:0 1px 3px rgba(0,0,0,.35)}',
        '#ma-dialog .ma-fb small{font-size:11px;font-weight:400;line-height:1;margin-bottom:2px}',
        '#ma-dialog .ma-info{flex:1;min-width:0}',
        '#ma-dialog .ma-song{font-size:15px;font-weight:600;line-height:1.45;color:#fff5e8;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
        '#ma-dialog .ma-artist{font-size:12.5px;color:#c9bbd2;margin-top:3px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
        '#ma-dialog .ma-plays{flex-shrink:0;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12.5px;color:#ffe0ae;white-space:nowrap;background:rgba(255,216,161,.1);border:1px solid rgba(255,216,161,.28);border-radius:999px;padding:6px 10px}',
        '#ma-dialog .ma-row.podium-row{background:linear-gradient(90deg,rgba(245,153,44,.08),transparent 55%)}',
        '#ma-dialog .ma-row.place-1 .ma-rank{color:#b56a00}',
        '#ma-dialog .ma-row.place-2 .ma-rank{color:#71808c}',
        '#ma-dialog .ma-row.place-3 .ma-rank{color:#9b684b}',
        '#ma-dialog .ma-empty{text-align:center;color:#6f6656;padding:40px 0;font-size:14px}',
        '@media (max-width:640px){#music-archive-section{padding:14px}#ma-dialog .ma-head{padding:12px 14px 10px}#ma-dialog .ma-tools{padding:8px 12px}#ma-dialog .ma-list{padding:6px 6px 18px}#ma-dialog .ma-row{gap:8px;padding:8px 5px}#ma-dialog .ma-cover{width:46px;height:46px}#ma-dialog .ma-song{font-size:14px}#ma-dialog .ma-plays{font-size:11px;padding:4px 6px}#ma-dialog .ma-rank{width:28px;font-size:12px}}'
      ].join('\n');
      document.head.appendChild(st);
    }

    function ensureCard() {
      const yearbook = document.getElementById('yearbook');
      if (!yearbook || !yearbook.parentNode) return;
      cardEl = document.getElementById('music-archive-section');
      if (!cardEl) {
        cardEl = document.createElement('section');
        cardEl.id = 'music-archive-section';
        cardEl.innerHTML =
          '<div>' +
          '<p class="ma-title">♫　音乐档案</p>' +
          '<p class="ma-sub">网易云音乐 · 所有时间听歌排行 Top 100　·　<span id="ma-card-status">待读取</span></p>' +
          '</div>' +
          '<div class="ma-actions">' +
          '<button type="button" class="ma-primary" data-ma="open">查看 Top 100</button>' +
          '<button type="button" data-ma="import">导入 / 更新</button>' +
          '<button type="button" data-ma="export">导出备份</button><button hidden data-ma="retry">重试</button><button hidden data-ma="reset">放弃本机稿</button><button hidden data-ma="stop">取消同步</button>' +
          '</div>';
        yearbook.insertAdjacentElement('afterend', cardEl);
        cardEl.addEventListener('click', (e) => {
          const btn = e.target.closest('button[data-ma]');
          if (!btn) return;
          const act = btn.getAttribute('data-ma');
          if(act==='retry')saveData(readLocal(DRAFT).data);
          if(act==='stop'){cancelled++;for(const c of requests)c.abort()}
          if(act==='reset'&&confirm('请先导出本机稿。确定放弃修改并重新读取云端？')){
            localStorage.removeItem(DRAFT);currentData=null;fileSha=null;loadCache();loadRemote(true);renderDialogList();updateCard();
          }
          if (act === 'open') openDialog();
          else if (act === 'import') triggerImport();
          else if (act === 'export') {
            if (!currentData || !currentData.tracks.length) { toastMsg('暂无榜单可导出'); return; }
            downloadJSON(currentData);
          }
        });
      }
      updateCard();
    }

    function updateCard(msgOverride) {
      const pending=readLocal(DRAFT);
      if(cardEl){
        cardEl.querySelector('[data-ma=retry]').hidden=!pending||saving;
        cardEl.querySelector('[data-ma=reset]').hidden=!pending||saving;
        cardEl.querySelector('[data-ma=stop]').hidden=!saving;
      }
      if(pending&&!saving)msgOverride='本机稿待同步，请重试或导出';
      const s = cardEl && cardEl.querySelector('#ma-card-status');
      if (!s) return;
      if (msgOverride) { s.textContent = msgOverride; return; }
      if (currentData && currentData.tracks && currentData.tracks.length) {
        s.textContent = '共 ' + currentData.tracks.length + ' 首 · 更新于 ' + (currentData.updatedAt || '—');
      } else if (hasCloud()) {
        s.textContent = '正在从私有仓库读取榜单…';
      } else {
        s.textContent = '连接私有仓库后自动读取，或手动导入 JSON';
      }
    }

    function ensureDialog() {
      if (dialogEl && document.body.contains(dialogEl)) return;
      dialogEl = document.createElement('dialog');
      dialogEl.id = 'ma-dialog';
      dialogEl.setAttribute('aria-label', '音乐档案听歌排行');
      dialogEl.innerHTML =
        '<div class="ma-head">' +
          '<div><p class="ma-h-title">♫　音乐档案 · 听歌排行</p><p class="ma-h-sub" id="ma-dlg-sub"></p></div>' +
          '<div class="ma-actions">' +
            '<button type="button" data-dlg="import">导入更新</button>' +
            '<button type="button" data-dlg="export">导出</button>' +
            '<button type="button" data-dlg="close">关闭</button>' +
          '</div>' +
        '</div>' +
        '<div class="ma-tools"><input type="search" class="ma-search" placeholder="搜索歌名、歌手或名次…" aria-label="搜索榜单"></div>' +
        '<div class="ma-list" id="ma-list"></div>';
      document.body.appendChild(dialogEl);
      dialogEl.querySelector('[data-dlg="close"]').addEventListener('click', () => dialogEl.close());
      dialogEl.querySelector('[data-dlg="import"]').addEventListener('click', triggerImport);
      dialogEl.querySelector('[data-dlg="export"]').addEventListener('click', () => {
        if (!currentData || !currentData.tracks.length) { toastMsg('暂无榜单可导出'); return; }
        downloadJSON(currentData);
      });
      dialogEl.querySelector('.ma-search').addEventListener('input', (e) => {
        searchQuery = e.target.value || '';
        renderDialogList();
      });
      window.addEventListener('hashchange', () => { if (dialogEl.open) dialogEl.close(); });
    }

    function openDialog() {
      ensureDialog();
      updateCard();
      renderDialogList();
      if (!dialogEl.open) dialogEl.showModal();
      if (currentRouteIsCabinet()&&hasCloud()) loadRemote(false);
    }

    function renderDialogList() {
      if (!dialogEl) return;
      const list = dialogEl.querySelector('#ma-list');
      const sub = dialogEl.querySelector('#ma-dlg-sub');
      if (!list) return;
      list.replaceChildren();
      if (!currentData || !currentData.tracks || !currentData.tracks.length) {
        sub.textContent = '榜单数据未加载';
        const d = document.createElement('p');
        d.className = 'ma-empty';
        d.textContent = hasCloud() ? '正在读取云端榜单，或稍候再试…' : '尚未载入榜单。请确认已在设置中连接私有存档仓库，或点击「导入更新」选择榜单 JSON。';
        list.appendChild(d);
        return;
      }
      const total = currentData.tracks.length;
      const totalPlays = currentData.tracks.reduce((sum, t) => sum + Number(t.plays || 0), 0);
      const top = currentData.tracks[0];
      sub.textContent = '共 ' + total + ' 首 · 合计 ' + totalPlays.toLocaleString('zh-CN') + ' 次 · 榜首 ' + (top ? top.title : '—') + ' · 更新于 ' + (currentData.updatedAt || '—') + (hasCloud() ? '' : '（本机显示）');
      const q = searchQuery.trim().toLowerCase();
      const rows = currentData.tracks.filter((t) =>
        !q || String(t.title).toLowerCase().includes(q) || String(t.artist).toLowerCase().includes(q) || String(t.rank) === q
      );
      if (!rows.length) {
        const d = document.createElement('p');
        d.className = 'ma-empty';
        d.textContent = '没有匹配「' + searchQuery + '」的歌曲';
        list.appendChild(d);
        return;
      }
      const frag = document.createDocumentFragment();
      rows.forEach((t) => {
        const row = document.createElement('div');
        row.className='ma-row'+(t.rank<=3?' podium-row place-'+t.rank:'');

        const rk = document.createElement('div');
        rk.className = 'ma-rank' + (t.rank <= 3 ? ' top' : '');
        rk.textContent = String(t.rank).padStart(2, '0');

        const cov = document.createElement('div');
        cov.className = 'ma-cover';
        const fb = document.createElement('div');
        fb.className = 'ma-fb';
        fb.style.background = t.color || '#5a4a52';
        const note = document.createElement('small');
        note.textContent = '♪';
        fb.appendChild(note);
        fb.appendChild(document.createTextNode((t.title || '♪').trim().charAt(0)));
        cov.appendChild(fb);

        if (t.coverUrl) {
          const img = document.createElement('img');
          img.loading = 'lazy';
          img.referrerPolicy = 'no-referrer';
          img.alt = t.title + ' 封面';
          img.src = t.coverUrl;
          img.addEventListener('error', () => { img.style.display = 'none'; });
          img.addEventListener('load', () => { if (img.naturalWidth > 0) img.style.display = 'block'; else img.style.display = 'none'; });
          cov.appendChild(img);
        }

        const info = document.createElement('div');
        info.className = 'ma-info';
        const song = document.createElement('div');
        song.className = 'ma-song';
        song.textContent = t.title;
        song.title = t.title;
        const art = document.createElement('div');
        art.className = 'ma-artist';
        art.textContent = t.artist || '—';
        art.title = t.artist || '';
        info.appendChild(song);
        info.appendChild(art);

        const pl = document.createElement('div');
        pl.className = 'ma-plays';
        pl.textContent = '▷ ' + Number(t.plays || 0).toLocaleString('en-US');

        row.appendChild(rk); row.appendChild(cov); row.appendChild(info); row.appendChild(pl);
        frag.appendChild(row);
      });
      list.appendChild(frag);
    }

    let fileInput = null;
    function triggerImport() {
      if (!fileInput) {
        fileInput = document.createElement('input');
        fileInput.id = 'ma-import-input';
        fileInput.type = 'file';
        fileInput.accept = '.json,application/json';
        fileInput.style.display = 'none';
        fileInput.addEventListener('change', () => {
          if (fileInput.files && fileInput.files[0]) handleFile(fileInput.files[0]);
          fileInput.value = '';
        });
        document.body.appendChild(fileInput);
      }
      fileInput.click();
    }

    loadCache();
    const pending=readLocal(DRAFT);
    if(pending){currentData=pending.data;fileSha=pending.sha}
    injectStyles();
    ensureCard();
    ensureDialog();
    if (hasCloud()) loadRemote(false);

    // 路由切换或图鉴重渲染后，确保卡片仍在 yearbook 之后
    window.addEventListener('hashchange', () => {
      ensureCard();
      if (currentRouteIsCabinet() && hasCloud()) loadRemote(false);
    });
    function currentRouteIsCabinet() {
      return (location.hash || '').split('?')[0].indexOf('cabinet') !== -1;
    }
  } catch (err) {
    // 隔离保护：绝不抛出影响主站
    if (window.console && console.warn) console.warn('[music-archive] isolated error:', err && err.message);
  }
  }
  if(typeof started!=='undefined'&&started&&!document.querySelector('#page.hidden'))init();
  else window.addEventListener('sg-ready',init,{once:true});
})();
