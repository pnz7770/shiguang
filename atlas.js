// Private shelf. The public site contains no personal catalog data.
function setupAtlas(){
  const root=$('#atlas');
  const kinds={图书:'书单',影视:'影视',音乐:'歌单',游戏:'游戏'};
  const header='年份,Steam玩过游戏数,网易云听过歌曲数,网易云播放次数';
  let cfg, book, sha, busy=false, loading=false, page=0, key='', packs=new Map();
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

