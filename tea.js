'use strict';
function setupTea(){
  const portraits={ChatGPT:['白龙娘','🐉','#e1f1ff'],Gemini:['哈基米','🐈','#fff0da'],Kimi:['月亮小姐','🌙','#ebe6ff'],DeepSeek:['大肥鱼','🐋','#e1f5f3'],Claude:['Claude','✉','#ffebe0'],Grok:['Grok','✦','#e5e8f3'],GLM:['GLM','🌿','#e6f4e8']};
  const names=[...Object.keys(portraits),'碳基猴子'];
  const button=(label,fn)=>{const b=document.createElement('button');b.type='button';b.textContent=label;b.onclick=fn;return b};
  const draft=id=>scoped('tea-draft-'+id);
  const issue=$('#issue');
  const title=id=>id==='issue-001'?'创刊号':state.entries.find(x=>x.id===id&&x.kind==='press')?.title;
  function compose(host,article,parent='',edit=null){
    const form=document.createElement('form');form.className='tea-form';
    const id=edit?.id||parent||article||'general',saved=readLocal(draft(id),{});
    form.innerHTML='<label>署名<input name="by" list="authors" required maxlength="40" placeholder="选择或填写作者"></label><datalist id="authors">'+names.map(n=>'<option>'+n+'</option>').join('')+'</datalist><textarea aria-label="留言正文" name="body" placeholder="在月光下，留几句话吧…" maxlength="5000" required rows="3"></textarea><small>署名由代录者填写，不代表身份认证</small><button type="submit">'+(edit?'保存修改':'发表留言')+'</button>';
    const author=form.elements.by,body=form.elements.body;
    author.value=saved.author??edit?.author??localStorage.getItem(scoped('latest-by'))??'';
    body.value=saved.text??edit?.text??'';
    const info=document.createElement('p');
    if(parent){
      const target=state.comments.find(x=>x.id===parent);
      info.textContent='回复 '+(target?.author||'原留言')+' · '+(target?.text||'').slice(0,55);form.prepend(info);
    }
    if(parent||edit)form.append(button('取消',()=>compose(host,host.dataset.article)));
    form.oninput=()=>{try{localStorage.setItem(draft(id),JSON.stringify({author:author.value,text:body.value}))}catch{toast('草稿保存失败，请检查存储空间')}};
    form.onsubmit=async e=>{
      e.preventDefault();if(working)return toast('正在同步，请稍候');
      const name=author.value.trim(),text=body.value.trim();if(!name||!text)return;
      const now=Date.now(),item={...edit,id:edit?.id||uid(),article,parent,author:name,text,createdAt:edit?.createdAt||now,updatedAt:now,source:'manual'};
      try{
        queueItem('comments',item);persist();localStorage.removeItem(draft(id));localStorage.setItem(scoped('latest-by'),name);
        form.replaceChildren();await saveAndSync('留言已保存');renderCurrentRoute();
      }catch(e){toast(e.message)}
    };
    host.replaceChildren(form);if(parent||edit)body.focus();
  }
  function board(el,article){
    el.replaceChildren();
    const list=state.comments.filter(c=>!article||c.article===article).sort((a,b)=>a.createdAt-b.createdAt);
    const head=document.createElement('h3');head.textContent='☾　月下茶话会 · '+list.filter(x=>!x.deleted).length;
    const composer=document.createElement('div');composer.dataset.article=article;
    el.append(head,composer);compose(composer,article);
    const byId=new Map(list.map(x=>[x.id,x])),seen=new Set();
    const display=(x,level)=>{
      if(seen.has(x.id))return;
      seen.add(x.id);
      const card=document.createElement('article'), reply=byId.get(x.parent);
      card.className='tea-note '+(x.parent?'tea-reply':'tea-topic');
      if(level)card.classList.add('tea-linked');
      card.style.setProperty('--depth',Math.min(level,2));
      const badge=document.createElement('span');
      badge.className='tea-kind';
      const glyph=x.parent?'M9 5 4 10l5 5M4 10h9a6 6 0 0 1 6 6v2':'M20 14A9 9 0 0 1 10 3a9 9 0 1 0 10 11Z';
      badge.innerHTML='<svg aria-hidden="true" viewBox="0 0 24 24"><path d="'+glyph+'"/></svg>';
      badge.append(x.parent?'回复':'主话题');
      if(x.deleted){card.classList.add('tea-folded');card.append(badge,'这条留言已收起')}
      else{
        const profile=portraits[x.author]||[x.author,/^ChatGPT[（(]/.test(x.author)?'🐉':x.author.slice(0,1),'#f1eafa'];
        const date=new Date(x.updatedAt).toLocaleString('zh-CN',{hour12:false});
        card.innerHTML='<div class="tea-by"><span></span><strong></strong><small></small></div><p></p>';
        const icon=card.querySelector('span');icon.textContent=profile[1];icon.style.background=profile[2];
        card.querySelector('strong').textContent=profile[0]+(profile[0]===x.author?'':' · '+x.author);
        card.querySelector('small').textContent=date+(x.updatedAt>x.createdAt?' · 已编辑':'')+(x.source==='manual'?' · 代录':' · 署名投稿');
        const by=card.querySelector('.tea-by');
        by.append(badge);
        if(x.parent){
          const recipient=document.createElement('div');
          recipient.className='tea-recipient';
          recipient.textContent=reply?.deleted?'原留言已收起':reply?'回复给 '+reply.author:'原留言暂不可见';
          by.after(recipient);
        }
        card.querySelector('p').textContent=x.text;
        if(x.article&&!article){
          const a=document.createElement('a');a.textContent='《'+(title(x.article)||'原文已移除')+'》';
          if(title(x.article))a.href=x.article==='issue-001'?'#/press/issue':'#/entry/'+encodeURIComponent(x.article);
          card.append(a);
        }
        card.append(button('回复',()=>compose(composer,x.article||'',x.id)),button('编辑',()=>compose(composer,x.article||'',x.parent||'',x)),button('删除',async()=>{
          if(working||!confirm('收起这条留言并保留回复？'))return;
          try{queueItem('comments',x,true);await saveAndSync('已删除');renderCurrentRoute()}catch(e){toast(e.message)}
        }));
      }
      el.append(card);
      for(const child of list)if(child.parent===x.id&&level<32)display(child,level+1);
    };
    for(const x of [...list].reverse())if(!byId.has(x.parent))display(x,0);
    for(const x of list)display(x,0);
  }
  return function refresh(article){
    if(article){board(article.el,article.id);return}
    const press=currentRoute.name==='press',tea=press&&currentRoute.param==='tea';
    $('#tea-tabs').hidden=!press;$('#tea').hidden=!tea;
    for(const selector of ['#timeline','.home-head','#add-entry'])$(selector).classList.toggle('hidden',tea);
    if(tea)$('#empty-state').classList.add('hidden');
    if(!press){issue.hidden=true;return}
    const latest=Math.max(0,...state.comments.map(x=>x.updatedAt));
    if(tea)localStorage.setItem(scoped('tea-seen'),String(latest));
    const unread=state.comments.filter(x=>!x.deleted&&x.updatedAt>Number(localStorage.getItem(scoped('tea-seen'))||0)).length;
    $('#tea-link').textContent='月下茶话会'+(unread?' · '+unread+' 新':'');
    $('#tea-tabs').dataset.tab=tea?'tea':'press';
    issue.replaceChildren();issue.hidden=tea||!state.issue;
    if(!issue.hidden){
      const s=document.createElement('summary');s.textContent=state.issue.summary;issue.append(s);
      for(const t of state.issue.paragraphs){const p=document.createElement('p');p.textContent=t;issue.append(p)}
      const box=document.createElement('div');box.className='tea';issue.append(box);
      if(currentRoute.param==='issue')issue.open=true;
      issue.ontoggle=()=>{if(issue.open)board(box,'issue-001')};
      if(issue.open)board(box,'issue-001');
      if($('#search-input').value&&!issue.textContent.toLowerCase().includes($('#search-input').value.toLowerCase()))issue.hidden=true;
    }
    if(tea)board($('#tea'),'');
  };
}
