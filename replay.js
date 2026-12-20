function setupReplay(getData){
  const modal=$('#steam-view'),body=$('#steam-body');
  const art=(game,hero=false)=>{
    const file=(hero?game.hero:game.img)||'header.jpg';
    if(!/^[a-z0-9_./-]+$/i.test(file)||!Number.isInteger(game.id))return '';
    return '<img referrerpolicy="no-referrer" loading="'+(hero?'eager':'lazy')+'" alt="" src="https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/'+game.id+'/'+file+'">';
  };
  const name=g=>g.name||'Steam · '+g.id;
  const pct=n=>n>0&&n<0.1?'＜0.1%':Number(n.toFixed(1))+'%';
  const colors=['#71d6ec','#ffbb69','#96efb2','#c7adff','#64efde'];
  function show(year){
    const data=getData(),r=data?.[year];if(!r)return;
    const keys=Object.keys(data).sort();
    modal.style.setProperty('--glow',colors[keys.indexOf(year)%colors.length]);
    $('#steam-years').replaceChildren();
    for(const k of keys){
      const b=document.createElement('button');b.textContent=k;b.setAttribute('aria-pressed',k===year);
      b.onclick=()=>show(k);$('#steam-years').append(b)
    }
    const games=r.games||[],top=games[0],peak=r.months?.slice().sort((a,b)=>b[1]-a[1])[0];
    body.innerHTML=`<section class="gameHero">${top?art(top,true):''}
      <div><small>STEAM　/　年度游戏手记</small><h1>${esc(year)}</h1>
      <h2>${top?esc(name(top)):'这一年，留一页空白'}</h2>
      <p>${top?'全年游戏时间的 '+pct(top.pct)+'，留给了这款游戏。':'根据次年 Steam 同比数据推算，尚缺这一年的原始回顾。'}</p></div></section>
      <div class="totals">${[[r.count,'玩过的游戏'],[r.fresh,'首次游玩'],[r.ach,'解锁成就'],[r.rare,'稀有成就'],[r.sessions,'游戏会话']].filter(a=>a[0]!=null).map(([v,t])=>'<div><strong>'+esc(v)+'</strong>'+t+'</div>').join('')}</div>`;
    modal.scrollTop=0;
    if(!top)return;
    const card=(g,i)=>`<a href="https://store.steampowered.com/app/${Number(g.id)}/" target="_blank" rel="noreferrer">${art(g)}<small>NO. ${String(i+1).padStart(2,'0')}　·　${esc(g.n)} 次会话</small><b>${esc(name(g))}</b><strong>${pct(g.pct)}</strong><meter min="0" max="100" value="${Number(g.pct)}"></meter></a>`;
    body.insertAdjacentHTML('beforeend',`<section class="chapter"><h2>最常驻足的世界</h2>
      <p>前三款占全年游戏时间的 ${pct(games.slice(0,3).reduce((a,g)=>a+g.pct,0))}。</p>
      <div class="podium">${games.slice(0,3).map(card).join('')}</div></section>
      <section class="chapter"><h2>那一年，${peak[0]} 月最热闹</h2><p>选择月份，重温当月的游戏。柱高表示该月占全年游戏时间的比例。</p>
      <div id="season"></div><div id="month-detail"></div></section>
      <section class="chapter"><h2>游戏偏好</h2><div class="taste">${r.tags.filter(t=>t[0]).map(([label,w])=>'<span style="font-size:'+Math.min(30,14+w/2)+'px">'+esc(label)+'</span>').join('')}</div></section>
      <section class="chapter"><details><summary>全部游玩记录 · 含试玩与测试</summary><div class="podium">${games.map(card).join('')}</div></details>
      <p>按 Steam 年度回顾统计，不代表完整自然年。未提供的月份留空，部分作品仅显示应用编号。</p>
      <a id="original-year" target="_blank" rel="noreferrer">打开 Steam 原始回顾 ↗</a></section>`);
    if(/^https:\/\/store\.steampowered\.com\/replay\/\d+\//.test(r.url))$('#original-year').href=r.url;
    for(let m=1;m<=12;m++){
      const month=r.months.find(x=>x[0]===m),btn=document.createElement('button');
      btn.disabled=!month;
      btn.innerHTML='<i style="height:'+(month?Math.max(2,month[1]/peak[1]*100):0)+'%"></i>'+m+'月';
      $('#season').append(btn);
      if(!month)continue;
      btn.onclick=()=>{
        for(const el of $('#season').children)el.setAttribute('aria-pressed',el===btn);
        $('#month-detail').innerHTML='<h3>'+m+' 月 · 全年占比 '+pct(month[1])+'</h3>'+month[2].slice(0,5).map(([id,v])=>'<div><span>'+esc(name(games.find(g=>g.id===id)||{id}))+'</span><b>'+pct(v)+'</b></div>').join('');
      };
      if(month===peak)btn.click();
    }
  }
  $('#steam-open').onclick=()=>{
    const data=getData();if(!data)return toast('请先连接私人图鉴');
    modal.showModal();show(Object.keys(data).sort().pop());
  };
  $('#steam-close').onclick=()=>modal.close();
  modal.addEventListener('close',()=>body.replaceChildren());
  window.addEventListener('hashchange',()=>modal.close());
  body.addEventListener('error',e=>{if(e.target.tagName==='IMG')e.target.style.visibility='hidden'},true);
}
