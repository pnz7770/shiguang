// Private shelf. The public site contains no personal catalog data.
function setupAtlas(){
  const root=$('#atlas');
  const kinds={图书:'书单',影视:'影视',音乐:'歌单',游戏:'游戏'};
  const header='年份,Steam玩过游戏数,网易云听过歌曲数,网易云播放次数';
  let cfg, book, sha, busy=false, loading=false, page=0, key='', packs=new Map();
  const musicButton=listeningJournal(read);
  setupReplay(()=>book?.steam);
  const dialog=$('#volume');
  const msg=t=>$('#shelf-status').textContent=t;
  const path=name=>'/repos/'+cfg.repo+'/contents/cabinet/'+name+'.json';
  async function read(name){
    const result=await ghApi(path(name)+'?ref='+encodeURIComponent(cfg.branch),{cache:'no-store'});
    return [JSON.parse(base64ToUtf8(result.content)),result.sha];
  }
  async function load(){
    if(loading||busy)return;
    if(!hasConfig()){msg('连接私有存档仓库后查看豆瓣图鉴。');return}
    const target=cfg=state.config;
    loading=true;msg('正在读取私人图鉴…');
    try{
      await verifyPrivate();
      if(target!==state.config)return;
      const [data,rev]=await read('catalog');
      if(target!==state.config)return;
      if(!data.catalog||data.version!==1)throw Error('图鉴格式无法识别');
      book=data;sha=rev;msg('豆瓣图鉴已连接 · 修改单独同步至私有仓库');
    }catch(e){msg(e.status===404?'此仓库未找到豆瓣图鉴':'读取失败，请检查连接后重试')}
    finally{loading=false;if(currentRoute.name==='cabinet')renderHome()}
  }
  async function save(next){
    if(busy||!book||cfg!==state.config)return false;
    busy=true;msg('正在保存…');
    try{
      await verifyPrivate();
      if(cfg!==state.config)throw Error();
      const data=await ghApi(path('catalog'),{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({message:'拾光集：更新私人图鉴',branch:cfg.branch,sha,content:utf8ToBase64(JSON.stringify(next))})});
      sha=data.content.sha;book=next;msg('图鉴已同步');return true;
    }catch(e){
      const t=e.status===409?'另一设备已修改，请刷新图鉴后重试':'图鉴保存失败，请检查网络与仓库权限';
      msg(t);$('#volume-error').textContent=t;return false;
    }finally{busy=false}
  }
  function pack(i){
    if(!packs.has(i)){
      const cache=packs;
      cache.set(i,read('covers-'+i).then(r=>r[0]).catch(e=>{cache.delete(i);throw e}));
    }
    return packs.get(i);
  }
  async function cover(item,img){
    try{
      if(item.local){
        const photo=item.local.images?.find(x=>!isFilm(x));
        if(photo)img.src=await resolveImageURL(photo);
      }else if(Number.isInteger(item.row[7])){
        const id=item.row[7],data=(await pack(Math.floor(id/100)))[id%100];
        if(data&&img.isConnected)img.src='data:image/webp;base64,'+data;
      }
    }catch{img.alt='封面未加载'}
  }
  function open(item){
    if(item.local){location.hash='#/entry/'+encodeURIComponent(item.local.id);return}
    const [title,stars,date,release,intro,average,note]=item.row;
    $('#v-title').value=title;$('#v-rating').value=stars||0;$('#v-date').value=date||'';
    $('#v-note').value=note||'';$('#v-info').value=intro||'';
    $('#v-meta').textContent=[item.group,release,average!=null?'豆瓣 '+average:''].filter(Boolean).join(' · ');
    $('#v-img').removeAttribute('src');$('#volume-error').textContent='';
    dialog.showModal();cover(item,$('#v-img'));
    $('#v-form').onsubmit=async e=>{
      e.preventDefault();
      if(!$('#v-title').value.trim())return;
      const next=structuredClone(book),row=next.catalog[item.group][item.index];
      row[0]=$('#v-title').value.trim();row[1]=Number($('#v-rating').value)||null;
      row[2]=$('#v-date').value;row[4]=$('#v-info').value;row[6]=$('#v-note').value;
      if(await save(next)){dialog.close();renderHome()}
    };
    $('#v-delete').onclick=async()=>{
      if(!confirm('从私人图鉴中删除这一条？'))return;
      const next=structuredClone(book);
      next.catalog[item.group].splice(item.index,1);
      if(await save(next)){dialog.close();renderHome()}
    };
  }
  const years=()=>book?.years||{};
  function rankings(){
    const metric=Number($('#metric').value);
    const values=Object.entries(years()).filter(([,v])=>v[metric]!=null).sort((a,b)=>b[1][metric]-a[1][metric]);
    $('#ranking').replaceChildren();
    if(!values.length)$('#ranking').textContent='暂无此项数据，未填的年份不参与排名。';
    for(const [year,v] of values){
      const b=document.createElement('button');b.type='button';
      b.textContent=year+' 年'+(metric===0&&book?.steam?.[year]?.inferred?'（推算）':'')+'　'+v[metric].toLocaleString()+[' 款',' 首',' 次'][metric];
      b.style.setProperty('--bar',100*v[metric]/Math.max(1,values[0][1][metric])+'%');
      b.onclick=()=>$('#report').value=[year,...v].join(',');
      $('#ranking').append(b);
    }
  }
  function download(name,content,type){
    const a=document.createElement('a');a.download=name;
    a.href=URL.createObjectURL(new Blob([content],{type}));a.click();setTimeout(()=>URL.revokeObjectURL(a.href),30000);
  }
  $('#template').onclick=()=>download('年度回顾.csv','\ufeff'+header+'\r\n'+Object.entries(years()).map(([y,v])=>[y,...v].join(',')).join('\r\n'),'text/csv;charset=utf-8');
  $('#csv').onchange=async e=>{
    const f=e.target.files[0];if(!f)return;
    if(f.size>100000)return toast('请使用年度汇总小表');
    $('#report').value=await f.text();e.target.value='';
  };
  $('#import-years').onclick=async()=>{
    if(!book)return toast('请先连接图鉴');
    try{
      const next=structuredClone(book);next.years??={};
      const seen=new Set();
      for(const line of $('#report').value.trim().split(/\r?\n/)){
        if(!line.trim()||line.trim()===header)continue;
        const [year,...vals]=line.split(/[,，\t]/).map(x=>x.trim().replace(/^"|"$/g,''));
        if(!/^(19|20)\d\d$/.test(year)||seen.has(year)||vals.length!==3||!vals.some(Boolean)||vals.some(x=>!/^\d{0,10}$/.test(x)))throw Error();
        seen.add(year);
        next.years[year]=vals.map((x,i)=>x===''?next.years[year]?.[i]??null:Number(x));
      }
      if(!seen.size)throw Error();
      if(!confirm('保存 '+seen.size+' 年的数据？同年已填项会覆盖原值，空白保留原值。'))return;
      if(await save(next)){$('#report').value='';rankings()}
    }catch{toast('每行填写年份和三列整数，未知留空，年份不能重复。',5000)}
  };
  $('#metric').onchange=rankings;
  $('#atlas-backup').onclick=async()=>{
    if(!book)return toast('请先连接图鉴');
    const target=cfg,snapshot=book,art=[];
    try{
      for(let i=0;i<9;i++){
        if(target!==state.config)throw Error();
        art.push(...await pack(i));
      }
      if(target!==state.config||art.length!==830)throw Error();
      download('豆瓣图鉴与年度回顾.json',JSON.stringify({...snapshot,art}),'application/json');
    }catch{toast('封面未全部读到，请重试')}
  };
  $('#reload-atlas').onclick=()=>{packs.clear();load()};
  $('#v-close').onclick=()=>dialog.close();
  window.addEventListener('hashchange',()=>dialog.close());
  for(const id of ['sortby','rated','marked'])$('#'+id).onchange=renderHome;
  function render(q){
    if(cfg!==state.config){
      book=null;cfg=state.config;packs=new Map();$('#report').value='';$('#marked').value='';load();
    }
    musicButton.hidden=!book;
    $('#steam-open').hidden=!book?.steam;
    const all=available('cabinet').map(local=>({local,category:local.catalog?.drawer,row:[local.title,local.catalog?.stars?.length,local.date,'',Object.values(local.catalog||{}).join(' '),null,[local.text,...(local.tags||[])].join(' ')]}));
    for(const [group,category] of Object.entries(kinds)){
      book?.catalog[group]?.forEach((row,index)=>all.push({group,index,row,category}));
    }
    const y=$('#marked'),old=y.value;
    y.replaceChildren(new Option('收藏年份',''));
    for(const year of [...new Set(all.map(x=>String(x.row[2]||'').slice(0,4)).filter(x=>/^\d{4}$/.test(x)))].sort().reverse())y.add(new Option(year,year));
    y.value=old;if(y.selectedIndex<0)y.value='';
    const rate=$('#rated').value,sort=$('#sortby').value;
    const rows=all.filter(({row:r,category:c})=>(selectedDrawer==='全部'||c===selectedDrawer)&&(!rate||Number(r[1]||0)===Number(rate))&&String(r[2]||'').startsWith(y.value)&&r.slice(0,7).join(' ').toLowerCase().includes(q));
    rows.sort(({row:a},{row:b})=>sort==='title'?a[0].localeCompare(b[0],'zh-CN'):(sort==='stars'?(b[1]||0)-(a[1]||0):0)||String(b[2]||'').localeCompare(String(a[2]||'')));
    const filter=JSON.stringify([q,selectedDrawer,y.value,rate,sort]);
    if(filter!==key){page=0;key=filter}
    const pages=Math.max(1,Math.ceil(rows.length/24));page=Math.min(page,pages-1);
    $('#home-count').textContent='共 '+all.length+' 件 · 当前 '+rows.length+' 件 · 五星 '+rows.filter(x=>x.row[1]===5).length+' 件';
    $('#atlas-stats').textContent=Object.values(kinds).map(c=>c+' '+all.filter(x=>x.category===c).length).join('　');
    $('#atlas-page').textContent=(page+1)+' / '+pages;
    $('#older').disabled=page===pages-1;$('#newer').disabled=!page;
    $('#pick').disabled=!rows.length;$('#pick').onclick=()=>open(rows[Math.floor(Math.random()*rows.length)]);
    $('#empty-state').classList.add('hidden');
    const grid=$('#wall');grid.replaceChildren();
    if(!rows.length)grid.textContent=loading?'正在整理封面…':'没有符合条件的收藏';
    for(const item of rows.slice(page*24,page*24+24)){
      const b=document.createElement('button'),r=item.row;b.title=r[0];
      b.innerHTML='<div><img alt="'+esc(item.category)+'"></div><strong>'+esc(r[0]||'未命名')+'</strong><small>'+esc(item.category)+' · '+(r[1]?'★ '+esc(r[1]):'未评')+'</small>';
      b.onclick=()=>open(item);grid.append(b);cover(item,b.querySelector('img'));
    }
    rankings();
  }
  for(const [id,delta] of [['older',1],['newer',-1]])$('#'+id).onclick=()=>{page+=delta;renderHome();root.scrollIntoView({block:'start'})};
  return render;
}




function listeningJournal(read){
  const launch=document.createElement('button');
  launch.textContent='♫　拾音岁月　 ·　网易云音乐年鉴　 ↗';
  launch.style.cssText='background:linear-gradient(115deg,#251e38,#743a56);color:#ffe3bf;width:100%;padding:17px;border-radius:13px;margin:12px 0;letter-spacing:2px';
  $('#steam-open').after(launch);
  const ranking=document.createElement('button');
  ranking.textContent='♫　全时段长听榜　 ·　网易云所有时间 Top 100 ↗';
  ranking.style.cssText=launch.style.cssText;
  $('#steam-open').after(ranking);
  ranking.onclick=()=>{dlg.showModal();main.innerHTML='<small>NETEASE MUSIC / ALL TIME</small><h1>全时段长听榜</h1><p>网易云音乐所有时间听歌排行 Top 100</p><article>'+Array.from({length:100},(_,i)=>'<div class="rank"><strong>'+String(i+1).padStart(2,'0')+'</strong><div><b>'+["アイネクライネ","桜流し","カタオモイ","Beautiful World -PLANiTb Acoustica Mix-","メルト (10th ANNIVERSARY MIX)","Ref:rain","打上花火","Rubia","声","Halo","ヒトガタ","Untitled world","RE:I AM","はなさないでよ","inside you","LOVE & ROLL","Night Cruising","Sailing","Speed of Light","ハロ/ハワユ","Before I Rise (Acoustic Ver.)","コイワズライ","Love The Way You Lie","Prisoner Of Love","Be My Last","起風了","素晴らしき日常","i believe","平面鏡","Jesus of Suburbia","orion","FLY HIGH!!","走在冷风中","ツギハギスタッカート","嫌いにさせてよ…","妄想感傷代償連盟","LOSER","孤独な生きもの","LUVORATORRRRRY!","Come Back To Me","絆想天","神っぽいな","ウォーアイニー","Dream It Possible","英雄","調和 oto ～ with reflection ～","灰色と青","メルト","Mercy","テオ","皀色蒼然","Dear(ReEdited And Mastered)","Before I Rise","ROCK-mode","Stitches","崩坏世界的歌姬 (Movie Ver.)","Salamander","番凩","君の知らない物語","イドラのサーカス","No title","Glory day (Japanese Extended Version)","フユノ","Sugar","我要找到你","命に嫌われている。","BRE@TH//LESS","Lolita","サムライハート (Some Like It Hot!!)","Where’d You Go","just be friends (女声拷版)","光","巴比伦","手紙 ～拝啓 十五の君へ～","カノジョ","Packaged -piano ver.-","Epic Slam Guy (Full Version)","Secrets","evolution","Moments","はいよろこんで","孤勇者","Shape Of You","飛行艇","ハロ/ハワユ","Flamingo","白昼夢","E.T.(Nightcore Mix)","my sweetest one","好きだよ。～100回の後悔～ (English Ver.)","プリキノダンス","MKAlieZ","GASSHOW","あのバンド","Shake It Off","Cry For Me (feat. Ami)","BaNG!!","愛迷エレジー (Aimai Elegy)","TiK ToK","以下、回想"].split(",")[i]+'</b><span>'+(i<10?['米津玄師','宇多田ヒカル','Aimer','宇多田ヒカル','ryo (supercell) / やなぎなぎ','Aimer','DAOKO / 米津玄師','周深','majiko','Beyoncé'][i]:'网易云音乐')+'</span></div><em>▷ '+[1150,1122,1066,788,710,663,625,615,556,548,497,482,430,430,408,388,371,367,339,314,288,278,269,265,257,248,245,240,238,236,231,229,228,213,213,213,212,210,210,203,199,198,191,186,183,181,179,178,175,174,174,170,169,168,167,160,158,155,155,154,154,150,147,147,146,146,144,142,142,139,137,136,135,133,131,131,130,129,128,126,124,123,121,119,118,117,115,114,113,113,112,112,111,110,109,107,107,104,104,103].[i]+'</em></div>').join('')+'</article>';};
  const dlg=document.createElement('dialog');
  document.body.append(dlg);
  dlg.setAttribute('aria-label','拾音岁月');
  dlg.style.cssText='padding:0;border:none;width:min(1100px,96vw);max-width:96vw;height:92dvh;max-height:96dvh;background:#141323;border-radius:22px;margin:auto';
  const host=document.createElement('div');
  dlg.append(host);
  const ui=host.attachShadow({mode:'open'});
  ui.innerHTML=`<style>
  *{box-sizing:border-box} :host{display:block;color:#fff5e8;font:15px/1.75 system-ui;--gold:#ffd8a1}
  header,nav,.row{display:flex;align-items:center;gap:8px} header{position:sticky;top:0;z-index:3;padding:12px;background:#161525f5}
  nav{overflow:auto;flex:1} button{cursor:pointer;color:inherit;font:inherit;border:0;background:#ffffff09;padding:7px 13px;white-space:nowrap;border-radius:20px;transition:.25s}
  button:hover,button.on{color:#181326;background:var(--gold)}
  main{padding:3% 5% 6%;background:radial-gradient(ellipse at 85% 10%,var(--tone),transparent 53%),#141323;min-height:80dvh}
  h1,h2{font:normal clamp(32px,5vw,58px)/1.3 Georgia,serif;margin:15px 0}h2{font-size:24px}
  small{letter-spacing:2px;color:var(--gold)}p{color:#e1dceb;max-width:44em}
  .hero{display:flex;align-items:center;justify-content:space-between;padding:25px 0;gap:20px}
  .disc{flex:none;width:clamp(135px,23vw,255px);aspect-ratio:1;border-radius:50%;display:grid;place-items:center;background:repeating-radial-gradient(#06060d55 0 1px,transparent 2px 4px),conic-gradient(#12101c,#676273,#080714,#292533,#100f1a,#797185,#12101c);box-shadow:0 18px 48px #0007,0 0 65px var(--tone)}
  .disc b{display:grid;place-items:center;background:var(--gold);color:#251a29;border-radius:50%;width:43%;aspect-ratio:1;font:italic 25px Georgia}
  .bars{display:grid;grid-template-columns:repeat(10,1fr);gap:3px;margin:22px 0}
  .bars button{padding:8px 0;font:14px Georgia;border-radius:9px}
  i{display:block;width:54%;margin:8px auto;border-radius:8px 8px 2px 2px;background:linear-gradient(var(--ink),#835888);transform-origin:bottom;animation:rise .6s ease-out}
  @keyframes rise{from{transform:scaleY(.01)}}@media(prefers-reduced-motion:reduce){i{animation:none}}
  article{padding:20px;background:#ffffff08;border:1px solid #ffffff16;border-radius:20px;margin:16px 0}
  .row{flex-wrap:wrap}.row button{white-space:normal}.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(155px,1fr));gap:10px}
  .tiles button{white-space:normal;text-align:left;padding:15px;border-radius:12px;overflow-wrap:anywhere;border-top:2px solid var(--ink)}
  img{display:block;width:100%;border-radius:10px}.tiles .shot{padding:0;border:none}
  aside{position:fixed;inset:0;z-index:6;background:#090914fa;text-align:center;padding:4vh 0}
  aside img{height:80dvh;object-fit:contain;margin-bottom:8px}
  @media(max-width:650px){.hero{flex-direction:column-reverse;text-align:center}.bars button{font-size:11px}.tiles{grid-template-columns:1fr 1fr}article{padding:12px}nav button{padding:6px 9px}}
  
.rank{display:grid;grid-template-columns:32px 1fr auto;gap:10px;align-items:center;border-bottom:1px solid #ffffff1f;padding:12px 0;overflow-wrap:anywhere}
.rank strong,.rank em{color:var(--gold);font:italic 20px Georgia}
.rank span{display:block;font-size:13px;color:#c1bbd3}
.rank em{font:14px system-ui}
.quarters{display:grid;grid-template-columns:repeat(4,1fr);gap:10px}
.quarters section{padding:18px 12px;border-radius:15px;overflow-wrap:anywhere;background:linear-gradient(140deg,var(--wash),#ffffff06);border-top:2px solid var(--edge)}
.quarters b{display:block;color:var(--edge);font:24px serif;margin-bottom:14px}
.quarters sub{display:block;font:13px/1.6 system-ui;margin-top:6px}
input{border:1px solid #ffffff42;border-radius:14px;background:#ffffff0b;width:100%;color:white;padding:14px;font-size:16px}
input::placeholder{color:#c7bfd5}
.hits{max-height:330px;overflow:auto}.hits button{display:block;margin:6px 0;text-align:left;white-space:normal;width:100%}
.frame{height:78dvh;overflow:auto;overscroll-behavior:contain;margin-bottom:10px}
.frame img[hidden]{display:none}.frame img{height:100%;cursor:zoom-in;margin:auto}
.frame.large img{width:clamp(600px,80vw,972px);height:auto;cursor:zoom-out}
aside button{font-size:14px;padding:6px 10px}
@media(max-width:650px){.quarters{grid-template-columns:1fr 1fr}}

.duo{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-top:14px}
.duo select{width:100%;padding:9px;background:#282637;color:var(--gold);font:22px Georgia;border:1px solid #ffffff33;border-radius:10px}
.pair{border-bottom:1px solid #fff2;padding:12px 0}
.pair .duo{margin:4px 0;overflow-wrap:anywhere;grid-template-columns:repeat(2,minmax(0,1fr))}
.pair .duo div+div{border-left:1px solid #ffffff20;padding-left:10px}
.pair small{letter-spacing:1px}
.echo{color:#96e8cf}
#compare .tiles button{line-height:1.7}
#compare .row button{font-size:14px}
#compare summary{cursor:pointer;padding:14px 0;color:var(--gold)}
.mixbar{display:flex;gap:2px;height:14px;border-radius:15px;overflow:hidden;margin:14px 0}
.mixkey{display:flex;flex-wrap:wrap;gap:6px 18px}
.genreCard,.focusyear,.recordwall,.words{margin:18px 0}
.exhibit select{background:#332942;color:#ffdfc4;border:1px solid #ffffff40;border-radius:12px;padding:9px 18px;font-size:16px}
.viz{display:grid;align-items:center;grid-template-columns:1.7fr 1fr;gap:4%}
.rings svg{display:block;width:100%;max-width:430px;margin:auto}
.rings g{cursor:pointer}
.rings g:hover{filter:brightness(1.4)}
.legend button{display:flex;justify-content:space-between;width:100%;margin:3px 0;padding:4px 14px}
.shelfline{display:grid;grid-template-columns:52px repeat(5,1fr);align-items:end;gap:2%;border-bottom:2px solid #bf9470;padding-top:12px;background:linear-gradient(transparent 55%,#0005)}
.shelfline button{padding:4px 0}
.shelfline .sleeve{background-image:var(--sleeves);background-size:771.43% 1714.29%;aspect-ratio:1;border-radius:4px 4px 0 0;box-shadow:0 0 15px #0005}
.sleeve:hover{transform:translateY(-5px);outline:1px solid var(--shade)}
.recordwall{max-width:685px;margin:auto}
.words{display:grid;grid-template-columns:repeat(2,1fr);gap:10px}
.words button{white-space:normal;text-align:left;border-left:2px solid var(--ink);background:linear-gradient(125deg,#ffffff0f,transparent);color:#fff;font-size:13px}
.words strong{display:block;font:36px KaiTi,serif;color:var(--ink);margin:8px 0}
.words button:hover{background:#ffffff23}
@media(max-width:600px){.viz{grid-template-columns:1fr;gap:0}.legend{display:grid;grid-template-columns:repeat(2,1fr);gap:3px}.shelfline{grid-template-columns:40px repeat(5,1fr)}.shelfline button{font-size:12px}.words button{padding:9px}.mixkey{font-size:14px}}
</style><header><nav></nav><button aria-label="关闭">✕</button></header><main></main><aside hidden></aside>`;
  const q=s=>ui.querySelector(s),main=q('main'),zoom=q('aside');
  let seq=0,metric=0,report,cache={};
  q('header>button').onclick=()=>dlg.close();
  dlg.oncancel=e=>{if(!zoom.hidden){e.preventDefault();zoom.hidden=true}};
  dlg.onclose=()=>{seq++;dlg.onkeydown=null;zoom.replaceChildren();zoom.hidden=true;main.replaceChildren();cache={};report=null;wallData=null};

  const labels=['曲风 · 十年口径','歌词与关键词','年度专辑'];
  let left=6,right=9;
  function comparison(){
    const box=q('#compare');
    const select=(n,name)=>'<select aria-label="'+name+'">'+report.years.map((y,i)=>'<option value="'+i+'" '+(n===i?'selected':'')+'>'+(2017+i)+'</option>').join('')+'</select>';
    box.innerHTML='<small>YEAR BY YEAR</small><h2>跨年对照</h2><div class="row">'+['两年对比',...labels].map((s,i)=>'<button data-panel="'+i+'">'+s+'</button>').join('')+'</div><div id="panel"></div>';
    const panel=q('#panel');
    function render(n){
      box.querySelectorAll('[data-panel]').forEach((b,i)=>b.classList.toggle('on',i===n));
      if(n){
        const list=report.fields[n-1];
        panel.innerHTML='<p>已收录 '+list.filter(Boolean).length+' 年 · 点选卡片查看当年报告</p><div class="tiles">'+list.map((x,i)=>x?'<button data-k="'+i+'" style="--ink:#'+report.years[i][6]+'"><small>'+(2017+i)+' ↗</small><br>'+esc(x)+'</button>':'').join('')+'</div><p>'+['','各年分类范围不同，百分比按原报告展示。','歌词出现次数与年报关键词分开标注。','2017—2022 依十年唱片墙首位封面推定。2023—2026 采用当年报告，二者排序可能不同。'][n]+'</p>';
        return;
      }
      panel.innerHTML='<div class="duo">'+select(left,'左侧年份')+select(right,'右侧年份')+'</div><div id="results"></div>';
      const selects=panel.querySelectorAll('select');
      const update=()=>{
        const years=report.years,top=report.top;
        const row=(label,fn)=>'<div class="pair"><small>'+esc(label)+'</small><div class="duo">'+[left,right].map(i=>'<div>'+esc(fn(i)||'—')+'</div>').join('')+'</div></div>';
        const mins=i=>Math.round(years[i][0]*60);
        const duration=v=>Math.floor(v/60)+' 小时'+(v%60?' '+v%60+' 分':'');
        const diff=(v,format)=>v===0?'持平':(v>0?'多 ':'少 ')+format(Math.abs(v));
        const match=top[left].flatMap(([name],j)=>{
          const pos=top[right].findIndex(r=>r[0]===name);
          return pos<0||name.includes('…')?[]:[esc(name)+'　#'+(j+1)+' → #'+(pos+1)];
        });
        q('#results').innerHTML='<p>'+(2017+right)+' 比 '+(2017+left)+' 听歌'+diff(mins(right)-mins(left),duration)+'，歌曲数'+diff(years[right][1]-years[left][1],v=>v+' 首')+'</p>'+
          row('听歌时长',i=>duration(mins(i)))+row('歌曲数',i=>years[i][1]+' 首')+row('年度歌手',i=>years[i][2])+row('榜首',i=>years[i][3])+
          '<p class="echo">同名上榜 · '+match.length+' 首<br>'+match.join('<br>')+'</p><details><summary>并排看两年 TOP 10</summary>'+top[left].map((_,j)=>row('#'+(j+1),i=>top[i][j].slice(0,2).join(' · '))).join('')+'</details>'+
          labels.map((s,j)=>row(s,i=>report.fields[j][i])).join('')+
          (Math.max(left,right)>=3?[...'春夏秋冬'].map((s,j)=>row(s+'日最爱',i=>report.seasons[i-3]?.[j])).join(''):'')+
          '<p>— 表示录屏中未确认。曲风口径因年份而异。同名统计按完整歌名匹配，可能包含不同版本。</p>';
      };
      selects.forEach((el,j)=>el.onchange=()=>{
        const old=j?right:left;
        if(j)right=+el.value;else left=+el.value;
        if(left===right){if(j)left=old;else right=old;selects[1-j].value=old}
        update();
      });update();
    }
    box.querySelectorAll('[data-panel]').forEach((b,i)=>b.onclick=()=>render(i));render(0);
  }
  let genre='全部',chosen=9,wallData;
  const palette=['#ffb375','#ffdcab','#cfafff','#80dce7','#ff95c5'];
  function genreCard(k){
    const values=Object.entries(report.mix[k]);
    return '<div class="genreCard"><small>十年回顾 · 不含华语流行</small><div class="mixbar">'+values.map(([n,v],i)=>'<span style="width:'+v+'%;background:'+palette[i]+'" title="'+esc(n)+' '+v+'%"></span>').join('')+'</div><div class="mixkey">'+values.map(([n,v],i)=>'<span><b style="color:'+palette[i]+'">●</b> '+esc(n)+' '+v+'%</span>').join('')+'</div></div>';
  }
  function shelfLine(i){
    return '<div class="shelfline"><button data-k="'+i+'">'+(2017+i)+'</button>'+Array.from({length:5},(_,j)=>{
      const x=[110,180,249,318,387][j],y=[820,745,668,590,515,439,362,285,208,131][i];
      return '<button class="sleeve" aria-label="'+(2017+i)+' 年专辑 '+(j+1)+'" data-year="'+i+'" data-slot="'+j+'" style="background-position:'+100*x/423+'% '+100*y/1017+'%;--shade:#'+report.years[i][6]+'"></button>';
    }).join('')+'</div>';
  }
  async function covers(host){
    const ticket=seq;
    try{
      const assets=wallData||(await read('add14-8'))[0];
      if(ticket!==seq||!host.isConnected)return;
      wallData=assets;
      const src=wallData[1];
      if(!/^data:image\/webp;base64,[a-zA-Z0-9+/=]+$/.test(src))throw Error();
      host.style.setProperty('--sleeves','url("'+src+'")');
      host.querySelectorAll('.sleeve').forEach(b=>b.onclick=()=>{
        const y=+b.dataset.year,slot=+b.dataset.slot;
        zoom.innerHTML='<div class="frame"><div class="bigdisc"></div><h2>'+(2017+y)+' · TOP '+(slot+1)+'</h2><p>十年回顾 · 年度专辑封面</p><img hidden alt="十年唱片墙"></div><button>完整原图</button> <button>收起</button>';
        const disc=q('.bigdisc');
        disc.style.cssText='margin:6vh auto;width:min(62vw,42dvh);aspect-ratio:1;box-shadow:0 14px 60px #0009;background-size:771.43% 1714.29%;background-position:'+b.style.backgroundPosition;
        disc.style.backgroundImage='url("'+src+'")';
        q('aside p').style.margin='auto';
        zoom.hidden=false;q('aside img').src=src;q('aside button').focus({preventScroll:true});
        zoom.onclick=e=>{
          if(e.target.textContent==='完整原图'){
            q('.frame').replaceChildren(q('aside img'));q('aside img').hidden=false;e.target.hidden=true;
          }else zoom.hidden=true;
        };
        dlg.onkeydown=e=>{if(!zoom.hidden&&e.key==='Escape'){e.preventDefault();zoom.hidden=true}};
      });
    }catch{if(host.isConnected)host.textContent='唱片墙读取失败，请重新打开。'}
  }
  function gallery(host,mode=0){
    host.innerHTML='<small>2017 — 2026　 /　十年回顾</small><h2>十年拾音</h2><div class="row">'+['曲风进化史','年度关键词','唱片墙'].map((s,i)=>'<button data-gallery="'+i+'" class="'+(i===mode?'on':'')+'">'+s+'</button>').join('')+'</div><div class="exhibit"></div>';
    host.querySelectorAll('[data-gallery]').forEach((b,i)=>b.onclick=()=>gallery(host,i));
    const area=host.querySelector('.exhibit');
    if(mode===2){
      area.innerHTML='<p>每年 TOP 5 专辑 · 点年份翻阅年报，点封面放大或查看完整原图。</p><div class="recordwall">'+report.years.map((_,i)=>shelfLine(i)).reverse().join('')+'</div>';
      covers(area);return;
    }
    if(mode===1){
      area.innerHTML='<div class="words">'+report.keys.map((s,i)=>'<button data-k="'+i+'" style="--ink:#'+report.years[i][6]+'"><span>'+(i+2017)+'</span><strong>'+esc(s||'—')+'</strong><span>'+esc(report.fields[1][i]||'未列出')+'</span></button>').join('')+'</div><p>大字取自十年回顾，下方保留当年的关键词与次数。</p>';return;
    }
    const names=[...new Set(report.mix.flatMap(o=>Object.keys(o)))];
    const colors=['#ffa866','#ffe2aa','#b998ff','#68d9ee','#ed91c7','#86e2ac','#ff746c','#bacbf9','#c6d879','#eea7ff','#cb876e'];
    area.innerHTML='<p>按十年回顾统一口径，不含华语流行。切换曲风，点选年份看五项占比。</p><select aria-label="选择曲风"><option>全部</option>'+names.map(n=>'<option '+(n===genre?'selected':'')+'>'+esc(n)+'</option>').join('')+'</select><div class="viz"><div class="rings"></div><div class="legend"></div></div><div class="focusyear"></div>';
    const select=area.querySelector('select');
    select.value=genre;
    select.onchange=()=>{genre=select.value;draw()};
    function draw(){
      const all=genre==='全部';
      let arcs='',list='';
      const partColor=n=>colors[names.indexOf(n)];
      const segments=o=>{
        let offset=0;
        return Object.entries(o).map(([n,val])=>{
          const arc='<circle cx="169" cy="169" r="RADIUS" fill="none" stroke="'+partColor(n)+'" stroke-width="10" pathLength="100" stroke-dasharray="'+(val*.78-.2)+' 100" stroke-dashoffset="'+(-offset)+'" transform="rotate(130 169 169)"><title>'+esc(n)+' '+val+'%</title></circle>';
          offset+=val*.78;
          return arc;
        }).join('');
      };
      report.mix.forEach((o,i)=>{
        const v=o[genre],r=40+i*13,c='#'+report.years[i][6];
        const arc=(val,color)=>'<circle cx="169" cy="169" r="'+r+'" fill="none" stroke="'+color+'" stroke-width="9" stroke-linecap="round" pathLength="100" stroke-dasharray="'+val+' 100" transform="rotate(130 169 169)"/>';
        arcs+='<g data-ring="'+i+'">'+(all?segments(o).replaceAll('RADIUS',r):arc(78,'#ffffff15')+(v?arc(v*.78,c):''))+'</g>';
        list='<button class="'+(chosen===i?'on':'')+'" data-ring="'+i+'"><span>'+(2017+i)+'</span><b>'+(all?'TOP 5':v?v+'%':'—')+'</b></button>'+list;
      });
      area.querySelector('.rings').innerHTML='<svg viewBox="0 0 338 338" aria-hidden="true">'+arcs+'<text x="169" y="164" fill="white" text-anchor="middle">'+(2017+chosen)+'</text><text x="169" y="186" fill="#ffcf9a" text-anchor="middle">'+(all?'全部':report.mix[chosen][genre]?report.mix[chosen][genre]+'%':'—')+'</text></svg>';
      area.querySelector('.legend').innerHTML=list;
      area.querySelectorAll('[data-ring]').forEach(b=>b.onclick=()=>{chosen=+b.dataset.ring;draw()});
      const legend=names.map(n=>'<button data-tone="'+esc(n)+'" style="font-size:13px;padding:5px 9px"><span style="color:'+partColor(n)+'">●</span> '+esc(n)+'</button>').join('');
      area.querySelector('.focusyear').innerHTML=(all?'<div class="row" style="margin-bottom:16px">'+legend+'</div>':'')+'<button data-k="'+chosen+'">'+(chosen+2017)+' 年 ↗</button>　'+(all?'全部曲风 · 每年展示前五项':esc(genre)+' · '+(report.mix[chosen][genre]?report.mix[chosen][genre]+'%':'未进前五'))+genreCard(chosen)+'<p>— 表示未进前五，不代表没有听过。</p>';
      if(all){
        const card=area.querySelector('.genreCard');
        Object.keys(report.mix[chosen]).forEach((n,j)=>{
          card.querySelectorAll('.mixbar span')[j].style.background=partColor(n);
          card.querySelectorAll('.mixkey b')[j].style.color=partColor(n);
        });
        area.querySelectorAll('[data-tone]').forEach(b=>b.onclick=()=>{genre=select.value=b.dataset.tone;draw()});
      }
    }
    draw();
  }

  function tracks(k){
    if(k>=10)return k===11?'<article id="museum"></article><p>'+esc(report.personality||'')+'</p>':'';
    const seasons=report.seasons[k-3];
    let out='<article><small>年度歌手　'+esc(report.years[k][2])+(report.plays[k]?' · '+report.plays[k]+' 次':'')+'</small><p>'+esc(report.facts[k])+'</p><h2>听歌风格</h2>'+genreCard(k)+
       (report.orig[k]?'<p><small>当年报告</small>　'+esc(report.orig[k])+'</p>':'')+
       '<div class="duo"><div><small>年度关键词</small><p>'+esc(report.fields[1][k]||'未列出')+'</p></div><div><small>年度专辑</small><p>'+esc(report.fields[2][k]||'未列出')+'</p></div></div><small>十年回顾 · 专辑 TOP 5</small><div class="annualWall">'+shelfLine(k)+'</div></article>';
    if(report.albums?.[k])out+='<details><summary>当年报告 · 最爱专辑 TOP 5</summary><ol>'+report.albums[k].map(v=>'<li>'+esc(v)+'</li>').join('')+'</ol><p>按当年年报原序，十年唱片墙的排序可能不同。</p></details>';
    if(seasons){
      const colors=['a0e0ad','78dffd','ffbc70','c6b7ff'];
      out+='<h2>四季最爱</h2><div class="quarters">'+seasons.map((title,i)=>{
        const artist=report.top[k].find(row=>row[0]===title)?.[1];
        return '<section style="--edge:#'+colors[i]+';--wash:#'+colors[i]+'29"><b>'+('春夏秋冬'[i])+'</b>'+esc(title)+'<sub>'+esc(artist||'')+'</sub><sub>'+esc(report.seasonNotes[k-3][i]||'')+'</sub></section>'
      }).join('')+'</div>';
    }
    return out+'<article><small>TRACK LIST　 /　'+(2017+k)+'</small><h2>年度 TOP 10</h2>'+
      report.top[k].map(([title,artist,count],i)=>'<div class="rank"><strong>'+String(i+1).padStart(2,'0')+'</strong><div>'+esc(title)+'<span>'+esc(artist||'')+'</span></div><em>'+(count?esc(count)+' 次':'')+'</em></div>').join('')+
      '<p>按年报原序。仅列可确认的歌手与次数，… 表示原文未完整显示。'+(k>=8?'播放天数也影响排名。':'')+'</p></article>';
  }
  function show(k){
    zoom.hidden=true;
    const id=++seq,{years,special,notes}=report;
    const entry=k<10?years[k]:special[k-10],all=k===-1;
    const color=entry?'#'+entry[6]:'#ffca94';
    main.style.setProperty('--gold',color);main.style.setProperty('--tone',color+'44');
    q('nav').innerHTML=['总览','十年精选','十年时光轴',...years.map((_,i)=>2017+i)].map((t,i)=>{
      const n=[-1,10,11][i]??i-3;
      return '<button data-k="'+n+'" class="'+(k===n?'on':'')+'">'+t+'</button>'
    }).join('');
    const time=h=>Math.floor(h)+' 小时 '+(Math.round(h*60)%60?Math.round(h*60)%60+' 分':'');
    const hero=(label,title,line,detail,disc)=>`<div class="hero"><div><small>${label}</small><h1>${title}</h1><h2>${line}</h2><p>${detail}</p></div><div class="disc"><b>${disc}</b></div></div>`;
    if(all){
      const max=Math.max(...years.map(y=>y[metric]));
      main.innerHTML=hero('NETEASE MUSIC　 /　2017 — 2026','拾音岁月','约 '+Math.round(years.reduce((a,y)=>a+y[0],0)).toLocaleString()+' 小时的陪伴','十本年度歌单，两份十年纪念。选择一根音柱，翻回那一年的冬天。','33⅓')+
      '<div class="row"><button data-k="10">✦ 十年精选集</button><button data-k="11">◎ 十年音乐时光轴</button></div>'+
      '<article><div class="row">'+['时长 · 小时','歌曲 · 首'].map((t,i)=>'<button data-m="'+i+'" class="'+(i===metric?'on':'')+'">'+t+'</button>').join('')+'</div><div class="bars">'+years.map((y,i)=>{
        const h=145*y[metric]/max;
        return `<button data-k="${i}" style="--ink:#${y[6]};padding-top:${155-h}px">${Math.floor(y[metric])}<i style="height:${h}px"></i>${2017+i}</button>`
      }).join('')+'</div>按各年报告统计，柱图仅显示整数。十年特辑单独收藏。</article><h2>时光交集</h2>'+notes.map(t=>'<p>'+esc(t)+'</p>').join('')+
      '<h2>年度唱片架</h2><div class="tiles">'+years.map((y,i)=>`<button data-k="${i}" style="--ink:#${y[6]}">${2017+i}　↗<br><b>${esc(y[3])}</b><br>${y[2]?'年度歌手<br>'+esc(y[2]):'年度歌单'}</button>`).join('')+'</div>';
      q('.bars').parentElement.insertAdjacentHTML('afterend','<h2>十年曲库</h2><input type="search" aria-label="搜索历年歌单" placeholder="搜歌名、歌手或年份 · 100 条上榜记录"><div class="hits"></div>');
      q('.bars').parentElement.insertAdjacentHTML('afterend','<article id="compare"></article>');comparison();
      q('.bars').parentElement.insertAdjacentHTML('afterend','<article id="museum"></article>');
      gallery(q('#museum'));
      q('input').oninput=e=>{
        const term=e.target.value.trim().toLowerCase();
        q('.hits').innerHTML=term?report.top.flatMap((rows,y)=>rows.map(([t,s],j)=>{
          const label=(2017+y)+'　#'+(j+1)+'　'+t+(s?' · '+s:'');
          return label.toLowerCase().includes(term)?'<button data-k="'+y+'">'+esc(label)+'</button>':'';
        })).join('')||'未找到匹配的上榜记录':'';
      };
    }else{
      const [hours,count,artist,song,title,story,,pack]=entry;
      main.innerHTML=hero(k<10?'VOL. '+(k+1)+'　 /　'+time(hours)+'　 ·　'+count+' 首':'SPECIAL　 /　十年纪念',esc(title),'《'+esc(song)+'》',esc(story),k<10?2017+k:'十年')+
      tracks(k)+(k===10?'<h2>十年精选 · 20 页</h2>':'<h2>录屏选页</h2>')+'<p>点开看大图，左右方向键翻页</p><div class="tiles">正在取出私人年报…</div>';
      if(k===11)gallery(q('#museum'));else if(k<10)covers(q('.annualWall'));
      (async()=>{
        let pages=cache[pack];
        if(!pages){
          const [base,extra]=await Promise.all([read('clear-'+pack),report.more.includes(pack)?read('more13-'+pack):null]);
          pages=base[0].slice();
          if(pack===1)pages[0]=extra[0][0];
          else if(pack===5){
            const [rubia,hito,sakura]=extra[0];
            const extraSongs=(await read('rest15'))[0];
            const [a,b,c,d,e,f,g,h,i,j]=extraSongs;
            pages=[pages[0],a,pages[1],b,rubia,c,pages[2],d,hito,pages[3],e,sakura,pages[4],f,pages[5],g,h,pages[6],i,j,pages[7]];
          }else if(pack===8)pages.splice(3,0,extra[0][0]);
          else if(extra)pages.push(...extra[0]);
          if(report.add.includes(pack)){
            const add=pack===8&&wallData?wallData:(await read('add14-'+pack))[0];
            if(pack===8&&id===seq)wallData=add;
            pages.push(...add);
          }
        }
        if(id!==seq)return;
        cache[pack]=pages;
        const pics=(pack===8?(k===11?pages.slice(5):pages.slice(0,5)):pages).filter(x=>/^data:image\/webp;base64,[A-Za-z0-9+/=]+$/.test(x));
        q('.tiles').replaceChildren();
        const view=j=>{
          j=(j+pics.length)%pics.length;zoom.hidden=false;
          zoom.innerHTML='<div class="frame"><img alt="年报选页"></div><button>放大</button> <button>上一页</button>　'+(j+1)+' / '+pics.length+'　<button>下一页</button>　<button>收起</button>';
          q('aside img').src=pics[j];q('aside button').focus({preventScroll:true});zoom.onclick=e=>{const n=e.target.textContent;if(e.target.tagName==='IMG'||n==='放大'||n==='还原'){
            const frame=q('.frame'),large=frame.classList.toggle('large');
            q('aside button').textContent=large?'还原':'放大';
            frame.scrollLeft=(frame.scrollWidth-frame.clientWidth)/2;
          }else if(n==='上一页')view(j-1);else if(n==='下一页')view(j+1);else zoom.hidden=true};
          dlg.onkeydown=e=>{if(!zoom.hidden&&e.key==="Escape"){e.preventDefault();zoom.hidden=true;return}if(!zoom.hidden&&['ArrowLeft','ArrowRight'].includes(e.key))view(j+(e.key==='ArrowLeft'?-1:1))};
        };
        pics.forEach((src,j)=>{const b=document.createElement('button');b.className='shot';b.innerHTML='<img alt="第 '+(j+1)+' 页">';b.firstChild.src=src;
          if(pack===5){
            const label=document.createElement('span');
            label.textContent=(j<20?String(j+1).padStart(2,'0')+'　':'')+report.seq15[j];
            label.style.cssText='display:block;padding:8px;color:inherit;font-size:14px';
            b.append(label);
          }
          b.onclick=()=>view(j);q('.tiles').append(b)});
      })().catch(()=>{if(id===seq)q('.tiles').textContent='读取失败，请重新点选年份。'});
    }
    q('nav .on').scrollIntoView({block:'nearest',inline:'nearest'});dlg.scrollTop=0;
  }
  ui.addEventListener("click",e=>{const b=e.target.closest('button');if(!b)return;if(b.dataset.k)show(+b.dataset.k);if(b.dataset.m){metric=+b.dataset.m;show(-1)}});
  launch.onclick=async()=>{
    const id=++seq;dlg.showModal();main.textContent='正在翻开年鉴…';q('nav').replaceChildren();
    try{const [data]=await read('listening-v15');if(seq===id){report=data;show(-1)}}
    catch{if(seq===id)main.textContent='未读到私人年鉴，请检查连接后重试。'}
  };
  return launch;
}
