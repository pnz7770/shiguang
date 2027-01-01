'use strict';
// State is scoped to one repository and branch. No writes to legacy entries.json.
const scope = (cfg=state.config)=>JSON.stringify([cfg.repo,cfg.branch]);
const scoped = name=>'sg2:'+scope()+':'+name;
const jsonCopy=x=>JSON.parse(JSON.stringify(x));
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const safeId=id=>typeof id==='string' && /^[A-Za-z0-9_-]{1,120}$/.test(id) && !Object.hasOwn(Object.prototype,id);
const pathFor=(type,id)=>'v2/'+type+'/'+id+'.json';
const requests=new Set();
let activeSync=null, cancelled=0, working=false, remoteWarnings=[], cacheVersion;
function ensureConfig(cfg){if(state.config!==cfg)throw Error('连接已切换，已忽略旧请求')}
function readLocal(key,otherwise=null){
  const raw=localStorage.getItem(key);
  if(!raw)return otherwise;
  try{return JSON.parse(raw)}catch{throw Error('本地存档无法解析，请保留浏览器数据并检查备份')}
}
function persist(){
  const key=scoped('data'),previous=localStorage.getItem(key);
  if(previous!==cacheVersion)throw Error('另一标签页已更新，请保留草稿并刷新页面');
  const {entries,comments,issue,versions,pending,lastSync,legacyPending,legacyChanged,baseline,reviewedLegacy}=state;
  const raw=JSON.stringify({entries,comments,issue,versions,pending,lastSync,legacyPending,legacyChanged,baseline,reviewedLegacy});
  localStorage.setItem(key,raw);cacheVersion=raw;
}
function loadState(){
  const v1=readLocal('shiguang_v1',{}),cfg=readLocal('sg2:config',v1.config||state.config);
  state.config=cfg;
  const old=scope(v1.config||{repo:'',branch:'main'})===scope()?v1:{};
  cacheVersion=localStorage.getItem(scoped('data'));
  const local=readLocal(scoped('data'),{entries:old.entries||[],legacyPending:!!old.dirty});
  Object.assign(state,{comments:[],versions:{},pending:{},issue:null,legacyPending:false,legacyChanged:false},local);
  state.dirty=!!Object.keys(state.pending).length||state.legacyPending;
  if(!localStorage.getItem('sg2:config'))localStorage.setItem('sg2:config',JSON.stringify(cfg));
  if(old.config?.token)localStorage.setItem('shiguang_v1',JSON.stringify({...old,config:{...old.config,token:''}}));
  if(!localStorage.getItem(scoped('drafts-moved')) && old.entries){
    for(const k of Object.keys(localStorage).filter(x=>x.startsWith('sg-draft-'))){
      const target=scoped(k);
      if(!localStorage.getItem(target))localStorage.setItem(target,localStorage.getItem(k));
    }
    localStorage.setItem(scoped('drafts-moved'),'1');
  }
}
function ghHeaders(){
  return {Accept:'application/vnd.github+json',Authorization:'Bearer '+state.config.token,'X-GitHub-Api-Version':'2022-11-28'};
}
async function ghApi(path,opts={}){
  const cfg=state.config,epoch=cancelled,read=!opts.method||opts.method==='GET';
  for(let n=0;n<3;n++){
    if(cancelled!==epoch)throw Error('操作已取消');
    ensureConfig(cfg);
    const c=new AbortController();requests.add(c);
    const timer=setTimeout(()=>c.abort(),opts.timeout||(read?18000:60000));
    try{
      const res=await fetch('https://api.github.com'+path,{cache:'no-store',...opts,signal:c.signal,headers:{...ghHeaders(),...opts.headers}});
      ensureConfig(cfg);
      if(res.status===404&&opts.notFoundOk)return null;
      if(!res.ok){
        const limit=res.status===429||res.headers.get('x-ratelimit-remaining')==='0'||res.headers.has('Retry-After');
        const retry=res.headers.get('Retry-After'),reset=res.headers.get('x-ratelimit-reset');
        const reason=limit?'GitHub 限流'+(retry?'，请在 '+retry+' 秒后重试':reset?'，请于 '+new Date(Number(reset)*1000).toLocaleTimeString()+' 后重试':'，请稍后重试'):
          ({401:'令牌过期或无效',403:'权限不足或访问频繁',404:'未找到文件或分支',409:'版本冲突',422:'文件版本或内容不符'})[res.status]||'GitHub 服务异常';
        throw Object.assign(Error(reason+' ('+res.status+')'),{status:res.status,limit});
      }
      const body=opts.rawBlob?await res.blob():await res.json();
      ensureConfig(cfg);return body;
    }catch(e){
      ensureConfig(cfg);
      if(cancelled!==epoch)throw Error('已取消，请重试核对云端状态');
      if(!read||n===2||e.limit||(e.status&&e.status<500)){
        if(e.name==='AbortError')throw Error('请求超时，请重试核对云端状态');
        if(e instanceof TypeError)throw Error('连接中断，请检查网络后重试');
        throw e;
      }
    }finally{clearTimeout(timer);requests.delete(c)}
    await new Promise(ok=>setTimeout(ok,450*(2**n)));
  }
}
function hasConfig(){return !!(state.config.repo&&state.config.token)}
async function verifyPrivate(){
  const cfg=state.config,info=await ghApi('/repos/'+cfg.repo);
  ensureConfig(cfg);if(info.private!==true)throw Error('请使用私有仓库');
}
function baseURL(){return '/repos/'+state.config.repo}
function contents(path,ref=state.config.branch){return baseURL()+'/contents/'+path+'?ref='+encodeURIComponent(ref)}
async function readObject(path,sha){
  const f=await ghApi(sha?baseURL()+'/git/blobs/'+sha:contents(path));
  if(!f.content||sha&&f.sha!==sha)throw Error('文件校验失败');
  return {data:JSON.parse(base64ToUtf8(f.content)),sha:f.sha};
}
function validate(type,item,id){
  if(!safeId(id)||item?.id!==id)throw Error('ID 与文件名不符');
  if(item.deleted===true&&Number.isFinite(item.updatedAt))return item;
  if(item.author!=null&&typeof item.author!=='string'||item.mood!=null&&typeof item.mood!=='string'||typeof item.text!=='string'||!Number.isFinite(item.createdAt)||!Number.isFinite(item.updatedAt))throw Error('缺少正文或时间');
  if(type==='entries'){
    if(!['press','diary','works','letters','cabinet'].includes(item.kind)||typeof item.title!=='string'||typeof item.date!=='string'||!Array.isArray(item.tags)||!Array.isArray(item.images)||item.tags.some(t=>typeof t!=='string')||item.images.some(x=>!x||!safeId(x.id)||!['local','remote'].includes(x.status)||x.status==='remote'&&!/^media\/[\w-]+\/[\w.-]+$/.test(x.path)))throw Error('记录或媒体结构异常');
    if(item.kind==='letters'&&!/^\d{4}-\d\d-\d\d$/.test(item.unlock))throw Error('缺少开启日期');
    if(item.kind==='press'&&!item.author)throw Error('缺少署名');
  }else if(!item.author||typeof item.author!=='string'||(item.article&&!safeId(item.article))||(item.parent&&!safeId(item.parent)))throw Error('留言信息不完整');
  return item;
}
function notice(message='',busy=false){
  const el=$('#sync-notice');el.hidden=!message&&!busy;
  $('#sync-message').textContent=message;$('#stop-sync').hidden=!busy;
  $('#retry-sync').hidden=busy||!hasConfig();
}
function updateBadge(){
  const dot=$('#sync-dot'),desc=$('#sync-text');
  state.dirty=!!Object.keys(state.pending||{}).length||!!state.legacyPending;
  dot.className='sync-dot '+(state.syncError?'error':state.dirty?'dirty':'ok');
  desc.textContent=!hasConfig()?'本地模式':state.syncError?'同步需检查':state.dirty?'待同步':state.lastSync?'已同步 '+new Date(state.lastSync).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'}):'已连接';
}
async function directory(){
  const url=baseURL()+'/git/trees/',root=await ghApi(url+encodeURIComponent(state.config.branch)+'?recursive=1');
  if(!root.truncated)return root.tree;
  const walk=async (sha,prefix='')=>{
    const d=await ghApi(url+sha);if(d.truncated)throw Error('目录不完整，已停止合并');
    const rows=[];
    for(const x of d.tree){
      const p=prefix+x.path;
      if(x.type==='blob')rows.push({...x,path:p});
      else if(p==='v2'||p.startsWith('v2/'))rows.push(...await walk(x.sha,p+'/'));
    }
    return rows;
  };
  return walk(root.sha);
}
function queueItem(type,item,remove=false){
  const id=item.id,path=pathFor(type,id);
  if(!remove)validate(type,item,id);
  if(!safeId(id))throw Error('记录 ID 无效');
  const prev=state.pending[path];
  if(prev?.conflict)throw Error('请先在设置中解决该记录的版本冲突');
  const value=remove?{id,deleted:true,updatedAt:Date.now(),...(type==='comments'?{article:item.article||'',parent:item.parent||'',createdAt:item.createdAt}:{})}:jsonCopy(item);
  state.pending[path]={type,id,value,base:prev?prev.base:state.versions[path]||null};
  replaceLocal(type,value);
}
function replaceLocal(type,item){
  state[type]=state[type].filter(x=>x.id!==item.id);
  if(!item.deleted||type==='comments')state[type].unshift(jsonCopy(item));
}
async function pool(items,fn){
  let pos=0;
  await Promise.all(Array.from({length:Math.min(4,items.length)},async()=>{while(pos<items.length)await fn(items[pos++])}));
}

async function mediaHash(data){
  const header=new TextEncoder().encode('blob '+data.size+String.fromCharCode(0));
  const bytes=await new Blob([header,data]).arrayBuffer();
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-1',bytes)),v=>v.toString(16).padStart(2,'0')).join('');
}
async function uploadMedia(change,epoch){
  for(const img of change.value.images||[]){
    if(img.status!=='local')continue;
    const data=await idb.get(localKey(img.id));
    if(!data)throw Error('缺少本机媒体文件，已暂停');
    const ext=img.mime==='video/mp4'?'mp4':img.mime==='video/webm'?'webm':'jpg';
    const path='media/'+change.id+'/'+img.id+'.'+ext;
    const url=baseURL()+'/contents/'+path;
    const old=await ghApi(contents(path),{notFoundOk:true});
    let sha=old?.sha;
    if(sha){
      if(sha!==await mediaHash(data))throw Error('云端存在同名不同内容的媒体');
    }else{
      const content=await blobToBase64(data);
      if(cancelled!==epoch)throw Error('已取消');
      const res=await ghApi(url,{method:'PUT',headers:{'Content-Type':'application/json'},timeout:150000,
        body:JSON.stringify({branch:state.config.branch,message:'拾光集 · 添加媒体',content})});
      sha=res.content.sha;if(sha!==await mediaHash(data))throw Error('媒体写入校验未通过');
    }
    Object.assign(img,{status:'remote',path,sha});
    await idb.set(cacheKey(path)+':'+sha,data);
    replaceLocal(change.type,change.value);persist();
  }
}
async function putRecord(path,change){
  const {value,base}=change;
  const r=await ghApi(baseURL()+'/contents/'+path,{method:'PUT',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({message:'拾光集 · '+(value.deleted?'移入回收站':'保存')+(change.type==='entries'?'记录':'留言'),
      branch:state.config.branch,content:utf8ToBase64(JSON.stringify(value,null,2)+'\n'),...(base?{sha:base}:{})})});
  if(!r.content?.sha)throw Error('未收到写入确认');
  return r.content.sha;
}
function finishChange(path,c,sha){
  replaceLocal(c.type,c.value);state.versions[path]=sha;delete state.pending[path];persist();
}
async function synchronize(){
  const epoch=cancelled;
  remoteWarnings=[];
  const check=()=>{if(epoch!==cancelled)throw Error('已取消，未完成的更改已保留')};
  notice('正在核对云端目录…',true);
  await verifyPrivate();check();
  const tree=await directory();check();
  const files=new Map(tree.filter(x=>x.type==='blob').map(x=>[x.path,x.sha]));
  const schema='v2/schema.json',issue='v2/issue.json';
  if(!files.has(schema))throw Error('未找到 V2 存档，已保留本地记录，不写入旧文件');
  if(state.versions[schema]!==files.get(schema)){
    const {data}=await readObject(schema,files.get(schema));
    if(data.app!=='shiguang'||data.version!==2||!data.legacy?.blob)throw Error('存档版本不兼容');
    state.baseline=data.legacy.blob;state.versions[schema]=files.get(schema);
  }
  state.legacyChanged=files.get('entries.json')!==state.baseline&&files.get('entries.json')!==state.reviewedLegacy;
  if(state.legacyChanged)remoteWarnings.push('旧版存档已变化，请在设置中核对旧稿');
  if(files.has(issue)&&files.get(issue)!==state.versions[issue]){
    try{
      const {data}=await readObject(issue,files.get(issue));
      if(typeof data.summary!=='string'||!Array.isArray(data.paragraphs)||data.paragraphs.some(x=>typeof x!=='string'))throw Error();
      state.issue=data;state.versions[issue]=files.get(issue);
    }catch{remoteWarnings.push('创刊号读取失败')}
  }
  if(state.legacyPending)throw Error('检测到旧版未同步记录，请在设置中核对旧稿');
  for(const [path,c] of Object.entries(state.pending)){
    check();
    const sha=files.get(path)||null;
    notice('正在同步，剩余 '+Object.keys(state.pending).length+' 项',true);
    if(sha!==c.base){
      if(sha){
        const {data}=await readObject(path,sha);
        if(same(data,c.value)){finishChange(path,c,sha);continue}
        validate(c.type,data,c.id);
      }
      c.conflict=true;remoteWarnings.push('版本冲突，请到设置处理');continue;
    }
    if(c.conflict){remoteWarnings.push('版本冲突，请到设置处理');continue}
    await uploadMedia(c,epoch);check();
    if(!c.base&&c.value.deleted){delete state.pending[path];continue}
    const written=await putRecord(path,c);
    files.set(path,written);finishChange(path,c,written);
  }
  const work=[];
  for(const [path,sha] of files){
    const m=path.match(/^v2\/(entries|comments)\/([^/]+)\.json$/);
    if(!m||state.pending[path]||state.versions[path]===sha)continue;
    work.push({path,sha,type:m[1],id:m[2]});
  }
  let done=0;
  await pool(work,async ({path,sha,type,id})=>{
    if(epoch!==cancelled)return;
    try{
      const {data}=await readObject(path,sha);check();
      validate(type,data,id);
      if(!state.pending[path]){replaceLocal(type,data);state.versions[path]=sha}
    }catch(e){remoteWarnings.push(path+' 读取失败，已保留本机版本')}
    notice('正在读取变化的记录 '+(++done)+' / '+work.length,true);
  });
  check();
  for(const path of Object.keys(state.versions))if(!files.has(path))remoteWarnings.push('云端文件缺失，保留缓存 '+path);
  state.entries.sort((a,b)=>b.createdAt-a.createdAt);
  if(!remoteWarnings.length)state.lastSync=Date.now();
  persist();
}
function syncNow(showToast=false){
  if(activeSync)return activeSync;
  if(!hasConfig()){updateBadge();return Promise.resolve(false)}
  if(localStorage.getItem(scoped('data'))!==cacheVersion){notice('其他标签页已更新，保留草稿并刷新后再同步');return Promise.resolve(false)}
  working=true;
  activeSync=(async()=>{
    try{
      await synchronize();
      state.syncError=!!remoteWarnings.length;
      notice([...new Set(remoteWarnings)].slice(0,3).join(' · '));
      if(showToast&&!state.syncError)toast('同步完成');
      return !state.syncError;
    }catch(e){state.syncError=true;notice(e.message);return false}
    finally{
      working=false;activeSync=null;updateBadge();
      if(currentRoute.name!=='write'&&!document.querySelector('.tea-form textarea:not(:placeholder-shown)'))renderCurrentRoute();
      renderConflicts();
    }
  })();
  return activeSync;
}
async function saveAndSync(reason){
  persist();updateBadge();
  if(!hasConfig()){toast('已保存在本机');return}
  if(await syncNow())toast(reason||'已收好，并同步到云端');
  else toast('已保留本机更改，请查看同步提示',5000);
}
function renderConflicts(){
  const el=$('#conflicts');el.replaceChildren();
  for(const [path,c] of Object.entries(state.pending))if(c.conflict){
    const row=document.createElement('p');
    row.textContent='冲突 · '+(c.value.title||c.value.text?.slice(0,30)||c.id)+' ';
    const btn=document.createElement('button');btn.className='btn btn-ghost';btn.textContent='比较两个版本';
    btn.onclick=async()=>{
      try{
        if(working)return;
        const {data,sha}=await readObject(path);
        if(!confirm('云端：'+preview(data)+'\n本机：'+preview(c.value)+'\n确定使用本机版本？取消将继续选择。')) {
          if(!confirm('接受云端版本？本机版本保存在本机冲突备份中。'))return;
          localStorage.setItem(scoped('conflict-'+uid()),JSON.stringify(c.value));
          validate(c.type,data,c.id);finishChange(path,{...c,value:data},sha);
        }else{c.base=sha;c.conflict=false;persist()}
        await syncNow(true);
      }catch(e){toast(e.message)}
    };
    row.append(btn);el.append(row);
  }
}
function preview(x){return x.deleted?'已删除':sealed(x)?'封存中':(x.title||x.author||'')+' '+x.text.slice(0,140)}
async function reviewLegacy(){
  if(working)return;
  try{
    const old=readLocal('shiguang_v1',{}),local=state.legacyPending;
    if(!hasConfig())throw Error('请先连接私有仓库');
    if(!state.baseline){const {data}=await readObject('v2/schema.json');state.baseline=data.legacy.blob}
    if(local&&scope(old.config)!==scope())throw Error('请连接原仓库');
    const oldFile=local?null:await readObject('entries.json');const obj=local?old:oldFile.data;
    const baseline=state.baseline?(await readObject('',state.baseline)).data.entries:[];
    if(!Array.isArray(obj.entries)||new Set(obj.entries.map(x=>x.id)).size!==obj.entries.length)throw Error('旧存档结构异常');
    for(const e of obj.entries)validate('entries',e,e.id);
    const changes=obj.entries.filter(x=>!baseline.some(o=>o.id===x.id&&same(o,x)));
    const missing=baseline.filter(x=>!obj.entries.some(o=>o.id===x.id)).length;
    if(!confirm('旧版'+(local?'本机':'云端')+'相对迁移前有 '+changes.length+' 条新增或变更，缺少 '+missing+' 条。只导入下列内容为新副本，不同步删除。\n'+changes.map(preview).join('\n').slice(0,900)))return;
    for(const item of changes)queueItem('entries',{...item,id:uid(),title:item.title+'（旧版副本）'});
    if(local){
      localStorage.setItem(scoped('old-backup'),JSON.stringify({...old,config:undefined}));
      state.legacyPending=false;
    }
    else state.reviewedLegacy=oldFile.sha;
    await saveAndSync();
  }catch(e){toast(e.message)}
}
