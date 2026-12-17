import {icon} from './icons.js?v=7';

// Only server-verified member invites are remembered. Never persist single-raid edit links.
const shelfKey='raidGuildInvites';
export function guildCode(input){
  let code=(input||'').trim();
  if(/^https?:\/\//i.test(code)){
    try{code=new URLSearchParams(new URL(code).hash.slice(1)).get('guild')||'';}
    catch{return null;}
  }
  if(/^[\w-]{43}$/.test(code))return code;
  code=code.replace(/[\s-]/g,'').toUpperCase();
  return /^[A-Z2-9]{10}$/.test(code)?code:null;
}
export function savedGuilds(){
  try{
    const saved=JSON.parse(localStorage.getItem(shelfKey));
    return Array.isArray(saved)?saved.filter(g=>g&&typeof g.id==='string'&&/^[\w-]+$/.test(g.id)
      &&typeof g.name==='string'&&typeof g.token==='string'&&guildCode(g.token)):[];
  }catch{return [];}
}
export function rememberGuild(guild,token){
  const others=savedGuilds().filter(item=>item.id!==guild.id);
  if(guildCode(token))others.unshift({id:guild.id,name:guild.name,token});
  try{localStorage.setItem(shelfKey,JSON.stringify(others));return true;}
  catch{return false;}
}

export function guildURL(id,token){
  const url=new URL('/',location.origin);
  if(token)url.hash='guild='+token;
  else if(id)url.searchParams.set('guild',id);
  return url;
}

export function guildOptions(guilds,selected,esc){
  return guilds.map(g=>`<option value="${esc(g.id)}" ${g.id===selected?'selected':''}>${esc(g.name)}</option>`).join('');
}

export function guildDialogs({show,api,esc,btn,toast,close,go,showAllEvents,refresh}){
  function edit(guild,onCreate){
    show(guild?'修改工会名称':'创建工会',`
      <label>工会名称<input name="name" required maxlength="40" autofocus value="${esc(guild?.name)}" placeholder="输入游戏里的工会名称"></label>
      <p class="muted">${guild?'改名后，已有邀请链接和活动继续有效。':'创建后就能在工会日历中开团。邀请链接只需分享一次，团员就能报名以后开放的活动。'}</p>`,
    guild?'保存名称':'创建工会',async ({name})=>{
      const {guild:saved}=await api('/api/admin/guilds',{method:'POST',body:{id:guild?.id,name}});
      close();
      if(guild){
        await refresh();
        toast('工会名称已更新');
      }else{
        await go(saved.id);
        if(onCreate)onCreate(saved);
        else share({guild:saved});
      }
    });
  }

  function join(event){
    show('加入工会',`<label>工会邀请码<input name="code" required autofocus autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="输入 10 位邀请码或粘贴工会链接"></label>
      <p class="muted">进入后可报名该工会的所有开放活动。本浏览器会记住工会，你可以在“我的工会”中移除。</p>`,'进入工会',async ({code})=>{
      const token=guildCode(code);
      if(!token)throw new Error('请输入 10 位邀请码或完整的工会链接。');
      const data=await api('/api/document',{invite:token});
      if(data.access?.kind!=='guild')throw new Error('邀请码无效或已重置，请向管理员确认。');
      close();
      await go(data.access.guildId,token,event);
    });
  }

  function choose({admin,guilds,events,activeId,publicCalendar}){
    const items=admin?guilds:savedGuilds();
    const rows=items.map(g=>{
      const count=admin?events.filter(e=>e.guildId===g.id&&e.open).length:0;
      const active=g.id===activeId;
      const caption=admin?`${count} 场开放报名`:active?'当前工会':'打开工会日历';
      return `<div class="guild-row" ${active?'data-active':''}>
        <button type="button" data-open-guild="${esc(g.id)}" class="guild-entry plain">${icon('shield')}
          <span><b>${esc(g.name)}</b><small>${caption}</small></span>${icon(active?'check':'next')}</button>
        ${admin?`<button type="button" data-rename="${esc(g.id)}" class="plain" aria-label="修改工会名称" title="修改工会名称">${icon('edit')}</button>
          <button type="button" data-invite="${esc(g.id)}">邀请团员</button>`:
          `<button type="button" data-forget="${esc(g.id)}" class="plain">移除</button>`}
        </div>`;
    }).join('');
    const form=show(admin?'管理工会':'我的工会',`
      <div class="guild-list">
        <button type="button" class="guild-entry plain" data-open-guild="">${icon('calendar')}公开日历${icon(publicCalendar?'check':'next')}</button>
        ${admin?`<button type="button" class="guild-entry plain" data-manage-all>${icon('calendar')}全部活动${icon(!activeId&&!publicCalendar?'check':'next')}</button>`:''}
        ${rows}
      </div>
      ${admin?btn('newGuild','创建工会','plus','primary'):
        btn('joinGuild','输入邀请码','plus','primary')+'<p class="muted">移除只清除本机保存的工会入口，已提交的报名仍然保留。</p>'}`);
    form.onclick=async ev=>{
      const b=ev.target.closest('button');
      if(!b)return;
      const {openGuild,invite,rename,forget}=b.dataset;
      const item=items.find(g=>g.id===(openGuild??invite??rename??forget));
      try{
        if(admin&&b.hasAttribute('data-manage-all')){
          close();
          await showAllEvents();
        }else if(openGuild!==undefined){
          close();
          await go(openGuild,admin?null:item?.token);
        }else if(item&&admin&&rename)edit(item);
        else if(item&&admin&&invite)share({guild:item});
        else if(item&&!admin&&forget){
          if(!confirm(`从本机移除“${item.name}”？下次可用链接或邀请码进入，报名记录会保留。`))return;
          if(!rememberGuild(item,null))throw new Error('浏览器无法移除已保存的工会。');
          if(item.id===activeId||(!activeId&&!savedGuilds().length)){close();await go();}
          else choose({admin,guilds,events,activeId,publicCalendar});
        }
      }catch(err){
        if(form.isConnected)form.querySelector('.error').textContent=err.message;
        else toast(err.message);
      }
    };
  }

  function share({guild,event,editOnly=false}){
    const legacy=event&&!editOnly;
    const title=guild?'邀请团员':legacy?'管理单场链接':'单场协作链接';
    const form=show(title,`
      <div class="context"><b>${esc(guild?.name??event?.title)}</b>${event?`${event.date}　${event.startTime}`:''}</div>
      ${legacy?`<div class="pair">
        <label class="choice"><input name="kind" value="signup" type="radio"><span>${icon('user')}原报名链接</span></label>
        <label class="choice"><input name="kind" value="edit" type="radio" checked><span>${icon('edit')}协作编辑链接</span></label>
      </div>`:''}
      ${guild?'<div class="guild-code">工会邀请码<strong id="inviteCode"></strong></div>':''}
      <p class="muted" id="linkHint"></p>
      <label>${guild?'工会邀请链接':'活动链接'}<input name="url" readonly placeholder="正在生成链接…"></label>`,
    '复制链接',async ()=>{
      if(!field.value)return;
      try{await navigator.clipboard.writeText(field.value);}
      catch{
        field.select();
        if(!document.execCommand('copy'))throw new Error('已选中链接，请手动复制。');
      }
      close();toast(guild?'工会链接已复制':'活动链接已复制');
    },'<button type="button" class="danger" id="rotate">重置链接</button>');
    const field=form.elements.url, copy=form.querySelector('[type=submit]'), reset=form.querySelector('#rotate');
    const hint=form.querySelector('#linkHint');
    async function generate(rotate=false){
      const kind=guild?'guild':editOnly?'edit':form.elements.kind.value;
      hint.textContent=guild?'团员凭链接或邀请码就能报名现在和以后的活动，只能修改自己的报名。请只分享给团员。'
        :kind==='edit'?'持链接的人可编辑本场信息、调整所有人的报名和分团。请只分享给排团人员。'
        :'旧链接仅能查看本场概况。请用工会邀请链接让团员报名。重置后旧链接失效。';
      form.querySelector('.error').textContent='';
      field.value='';
      if(guild)form.querySelector('#inviteCode').textContent='';
      copy.disabled=reset.disabled=true;
      for(const input of form.querySelectorAll('[name=kind]'))input.disabled=true;
      try{
        const path=guild?'/api/admin/guild-links':'/api/admin/links';
        const body=guild?{guildId:guild.id,rotate}:{eventId:event.id,kind,rotate};
        const {token}=await api(path,{method:'POST',body});
        const url=guildURL(guild?.id,guild?token:null);
        if(guild)form.querySelector('#inviteCode').textContent=token;
        if(event){
          url.searchParams.set('event',event.id);
          url.hash='key='+token;
        }
        field.value=url.href;
        copy.disabled=false;
        if(rotate)hint.textContent='旧链接已失效，请复制并分享新链接。';
      }catch(err){
        form.querySelector('.error').textContent=err.message;
      }finally{
        reset.disabled=false;
        for(const input of form.querySelectorAll('[name=kind]'))input.disabled=false;
      }
    }
    field.onclick=()=>field.select();
    form.onchange=()=>generate();
    reset.onclick=()=>{
      const message=guild?'重置后原工会链接和邀请码立即失效。已有报名、分团和单场链接会保留。确定重置？':
        '重置后，已分享的本类链接将立即失效。确定重置？';
      if(confirm(message))generate(true);
    };
    generate();
  }
  return {edit,choose,share,join};
}
