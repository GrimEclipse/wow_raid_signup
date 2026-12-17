import {guildCode,guildDialogs,guildOptions,guildURL,rememberGuild,savedGuilds} from './guilds.js?v=7';
import {playersFor,hidePlayer} from './players.js?v=7';
import {renderCalendar,hidePreview} from './calendar.js?v=7';
import {icon} from './icons.js?v=7';
import {renderTeams} from './teams.js?v=7';
import {roles,bindRules,raidType} from './rules.js?v=7';

const $ = selector => document.querySelector(selector);
const modal = $('#modal');
const esc = text => String(text ?? '').replace(/[&<>"']/g, c => ({
  '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'
})[c]);
const pad = n => String(n).padStart(2,'0');
const dateKey = d => `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`;
const today = dateKey(new Date());
const weekday = day => '日一二三四五六'[new Date(day+'T12:00').getDay()];
const dateLabel = day => `${+day.slice(5,7)}月${+day.slice(8)}日 周${weekday(day)}`;
const queryId = () => new URL(location.href).searchParams.get('event');
const queryGuild = () => new URL(location.href).searchParams.get('guild');
const tokenKey = 'raidSignupTokens';
function tokens(){
  try {return JSON.parse(localStorage.getItem(tokenKey)) || {};} catch {return {};}
}
const owns = row => row.mine===true || Boolean(tokens()[row.id]);
const roleCount = (e,role) => e.summary?.[role] ?? e.signups.filter(r=>r.status!=='no'&&r.role===role).length;
const counts = e => e.summary ? roles.reduce((n,role)=>n+roleCount(e,role),0) : e.signups.filter(r=>r.status!=='no').length;
const capacity = e => e.grouping.mode * e.grouping.groupCount;
const btn = (action,label,symbol='',style='',attr='') =>
  `<button type="button" data-action="${action}" class="${style}" ${attr}>${symbol?icon(symbol):''}${label}</button>`;
const statuses = {yes:'准时出席',late:'迟到',no:'请假'};
let game, events=[], admin=false, selectedId, month=today.slice(0,7), selectedDay=today, tab='roster';
let snapshot='', revision=0;
let guilds=[], allEvents=[], activeGuild=null, supportsGuilds=false, invalidInvite=false, publicCalendar=false;
const findGuild=id=>guilds.find(g=>g.id===id);
const eventTitle=e=>{
  const name=!activeGuild&&findGuild(e.guildId)?.name;
  return name?name+' / '+e.title:e.title;
};
const clubs=guildDialogs({show,api,esc,btn,toast,close:()=>modal.close(),go:goGuild,showAllEvents,refresh});
const current = () => events.find(e=>e.id===selectedId);
const inMonth = () => events.filter(e=>e.date.startsWith(month));
const monthText = () => `${month.slice(0,4)} 年 ${+month.slice(5)} 月`;
let access=null, allowLogin=true, signedIn=false, supportsAltSpecs=false;
const fragment=()=>new URLSearchParams(location.hash.slice(1));
function linkToken(){
  if(fragment().has('guild'))return guildCode(fragment().get('guild'));
  const value=fragment().get('key');
  return /^[A-Za-z0-9_-]{43}$/.test(value||'')?value:null;
}
const granted=e=>!!e && !!access && access.token===linkToken() && (access.kind==='guild'
  ? access.guildId===e.guildId
  : access.eventId===e.id);
const canEdit=e=>admin || (granted(e) && access.kind==='edit');
const canJoin=e=>canEdit(e) || (granted(e) && access.kind==='guild');
const specsFor=(e,key)=>game.editions[e.edition].specs[key]||[];

async function api(path,{method='GET',body,token,invite=linkToken()}={}){
  const headers={};
  if(invite&&path.startsWith('/api/'))headers['X-Event-Token']=invite;
  if(body) headers['Content-Type']='application/json';
  if(token) headers['X-Signup-Token']=token;
  const res=await fetch(path,{method,headers,body:body?JSON.stringify(body):undefined,cache:'no-store'});
  const data=await res.json();
  if(!res.ok) throw new Error(data.error || '请求失败，请稍后重试。');
  return data;
}
function toast(message){
  const el=$('#toast');
  el.textContent=message;
  el.hidden=false;
  clearTimeout(toast.timeout);
  toast.timeout=setTimeout(()=>el.hidden=true,3400);
}
function navigate(url,replace=false){
  if(url.href===location.href)return;
  access=null;
  history[replace?'replaceState':'pushState'](null,'',url);
  ++revision;
}

function select(event,{replace=false,management=false}={}){
  const scope=activeGuild?.id;
  const keepScope=scope && (!event || event.guildId===scope) && !invalidInvite;
  const url=guildURL(keepScope?scope:null,!management&&keepScope&&access?.kind==='guild'?access.token:null);
  if(!keepScope && (admin&&!publicCalendar || management&&event))url.searchParams.set('manage','1');
  if(event){
    url.searchParams.set('event',event.id);
    selectedDay=event.date;
    month=selectedDay.slice(0,7);
  }
  if(!management&&!keepScope&&event&&queryId()===event.id)url.hash=location.hash;
  navigate(url,replace);
  selectedId=event?.id;
  tab='roster';
}

async function goGuild(id=null,token=null,event=null){
  const url=guildURL(id,token);
  if(event&&event.guildId===id)url.searchParams.set('event',event.id);
  navigate(url);
  selectedDay=today;
  month=today.slice(0,7);
  await refresh({enter:true});
  window.scrollTo(0,0);
}
async function showAllEvents(){
  const url=guildURL();
  url.searchParams.set('manage','1');
  navigate(url);
  await refresh({enter:true});
  window.scrollTo(0,0);
}
async function home(){
  if(invalidInvite)return goGuild();
  select(null);
  await refresh();
  window.scrollTo(0,0);
}

async function refresh({quiet=false,enter=false}={}){
  const seq=++revision;
  const data=await api('/api/document');
  if(seq!==revision || (quiet && (document.querySelector('dialog[open],.team-dragging') || snapshot===JSON.stringify(data))))return;
  supportsAltSpecs=data.supportsAltSpecs===true;
  supportsGuilds=data.supportsGuilds===true&&data.supportsPublicEvents===true;
  signedIn=data.isAdmin;
  allowLogin=data.adminLoginAllowed;
  selectedId=queryId();
  const viaGuild=fragment().has('guild');
  const viaLink=fragment().has('key')||viaGuild, token=linkToken();
  // 管理员打开邀请链接时，仍按收件人的权限预览。
  admin=signedIn&&!viaLink;
  const permitted=viaGuild?data.access?.kind==='guild':selectedId&&data.access?.eventId===selectedId;
  access=token&&permitted?{...data.access,token}:null;
  const scope=viaGuild?access?.guildId:queryGuild();
  guilds=data.guilds||[];
  activeGuild=findGuild(scope);
  invalidInvite=!!((scope&&(!activeGuild||(!admin&&access?.kind!=='guild')))||(viaLink&&!access));
  if(invalidInvite){
    const outdated=viaGuild&&token&&!data.access&&savedGuilds().find(g=>g.token===token);
    if(outdated)rememberGuild(outdated,null);
    guilds=[];
    activeGuild=null;
  }else if(access?.kind==='guild'){
    if(!signedIn&&!quiet)rememberGuild(activeGuild,token);
  }
  allEvents=invalidInvite?[]:data.events;
  const manageAll=admin&&new URL(location.href).searchParams.get('manage')==='1';
  publicCalendar=!invalidInvite&&!scope&&!access&&!manageAll;
  events=scope?allEvents.filter(e=>e.guildId===scope):
    publicCalendar?allEvents.filter(e=>e.guildId&&e.public===true):allEvents;
  // A valid invite still opens its calendar if the linked raid moved or no longer exists.
  if(access?.kind==='guild'&&selectedId&&!current()){
    history.replaceState(null,'',guildURL(scope,token));
    selectedId=null;
    toast('本场活动已不在该工会，已返回工会日历');
  }
  if(enter)tab=access?.kind==='edit'?'teams':'roster';
  snapshot=JSON.stringify(data);
  if(current()){
    selectedDay=current().date;
    month=selectedDay.slice(0,7);
  }else if(enter&&(activeGuild||publicCalendar||manageAll)&&!selectedId&&!inMonth().length){
    const next=events.find(e=>e.open&&e.date>=today)||events.find(e=>e.date>=today)||events[events.length-1];
    if(next){selectedDay=next.date;month=selectedDay.slice(0,7);}
  }
  render();
}

function renderGuildBar(e){
  const bar=$('#guildBar');
  const guild=findGuild(e?.guildId)||activeGuild;
  const calendar=!selectedId&&!invalidInvite;
  const tools=[];
  if(calendar&&admin){
    if(!activeGuild)tools.push(publicCalendar?btn('allEvents','全部活动','calendar'):btn('public','公开日历','calendar'));
    if(activeGuild)tools.push(btn('inviteGuild','邀请团员','share','primary'));
    if(supportsGuilds)tools.push(guilds.length?btn('guilds','管理工会','settings',activeGuild?'':'primary'):btn('newGuild','创建工会','plus','primary'));
  }else if(calendar&&supportsGuilds){
    if(activeGuild)tools.push(btn('public','公开日历','calendar'));
    if(activeGuild||savedGuilds().length)tools.push(btn('guilds','我的工会','users','primary'));
    else tools.push(btn('joinGuild','加入工会','link','primary'));
  }
  const empty=publicCalendar&&!events.length;
  const caption=guild?.name||(publicCalendar?(empty?'暂无公开活动':'公开日历'):'全部活动');
  bar.hidden=!calendar;
  bar.innerHTML=calendar?`<div class="guild-name">${icon(guild?'shield':'calendar')}<b>${esc(caption)}</b></div>
    <div class="buttons">${tools.join('')}</div>`:'';
  document.title=invalidInvite?'邀请链接失效':guild?guild.name+' - 活动日历':publicCalendar?'公开日历':'全部活动';
  $('.brand').href=guildURL().href;
}

function render(){
  hidePreview();
  hidePlayer();
  const calendar=$('#calendar'), detail=$('#detail'), sessions=$('#sessions');
  calendar.hidden=!!selectedId||invalidInvite;
  detail.hidden=!selectedId&&!invalidInvite;
  sessions.hidden=true;
  const personal=access?.kind==='guild'||access?.kind==='edit'||(admin&&activeGuild);
  $('#nav').innerHTML=btn('home','活动日历','calendar','active')+(personal?btn('mine','我的报名','user'):'');
  $('#account').innerHTML=admin
    ? btn('create','创建活动','plus','primary')+btn('logout','退出管理','logout','plain')
    : signedIn?btn('manage','返回管理','shield','login')
    : allowLogin?btn('login','管理员登录','shield','login'):'';
  const e=current();
  const heading=$('#heading');
  renderGuildBar(e);
  if(invalidInvite){
    calendar.replaceChildren();
    sessions.replaceChildren();
    heading.innerHTML='<h1>活动日历</h1>';
    const guildLink=queryGuild()||fragment().has('guild');
    const message=!supportsGuilds&&guildLink?'报名服务尚未更新，请联系管理员。':
      guildLink?'请向管理员索取新的工会邀请链接。':'请向管理员确认本场活动链接。';
    detail.innerHTML=`<div class="blank expired-invite">
      <img src="/assets/lost-invitation.png?v=3" width="512" height="512" alt="鱼人宝宝捧着撕成两半的邀请函，委屈地掉眼泪">
      <h2>链接已失效或不完整</h2>
      <p>${message}</p>
      ${guildLink&&supportsGuilds?btn('joinGuild','输入邀请码','link','primary'):btn('home','返回活动日历','prev')}
    </div>`;
    return;
  }
  if(!selectedId){
    detail.replaceChildren();
    sessions.replaceChildren();
    if(publicCalendar&&!events.length){
      calendar.hidden=true;
      calendar.replaceChildren();
      heading.innerHTML='<h1>公开日历</h1>';
      return;
    }
    const list=inMonth();
    heading.innerHTML=`<h1>${monthText()}</h1>
      <div id="summary"><span>${icon('calendar')} 本月共 <b>${list.length}</b> 场活动</span><i></i><span><em></em> ${list.filter(x=>x.open).length} 场开放报名</span></div>`;
    renderCalendar(calendar,{month,events,today,admin,game,esc,counts,roleCount,capacity,dateKey,dateLabel,owns,btn,eventTitle,publicCalendar});
    if(activeGuild&&!events.length){
      calendar.insertAdjacentHTML('afterbegin',`<div class="guild-empty">${icon('calendar')}${admin?'工会还没有活动，点击日期即可开团。':'工会还没有安排活动，之后的新活动会显示在这里。'}</div>`);
    }
    return;
  }
  calendar.replaceChildren();
  heading.innerHTML=`${btn('home','返回月历','prev','back')}<h1>${e?dateLabel(e.date):'活动详情'}</h1>`;
  if(!e){
    detail.innerHTML=`<div class="blank">${icon('calendar')}<h2>活动已删除或链接无效</h2><p>请向管理员确认活动链接。</p>${btn('home','返回活动日历','prev')}</div>`;
    return;
  }
  const list=events.filter(x=>x.date===e.date);
  if(list.length>1){
    sessions.hidden=false;
    sessions.innerHTML=list.map(x=>`<button data-event="${esc(x.id)}" aria-pressed="${x.id===e.id}"><b>${x.startTime}</b>${esc(eventTitle(x))}</button>`).join('');
  }
  renderDetail(e);
}
function renderDetail(e){
  hidePlayer();
  const joined=counts(e), late=e.summary?.late??e.signups.filter(r=>r.status==='late').length;
  const leave=e.signups.filter(r=>r.status==='no');
  const mine=e.signups.filter(owns);
  const {grouping:g}=e, edit=canEdit(e), join=canJoin(e)&&e.open&&(admin||!mine.length);
  const guild=findGuild(e.guildId), readOnly=!canJoin(e);
  const hint=granted(e)&&edit?'可编辑本场活动、调整所有人的报名并分团。'
    : readOnly?(guild?'通过工会链接或邀请码进入后，可查看名单并管理自己的报名。':'本场尚未归属工会，请联系管理员。')
    : granted(e)?'可管理自己的报名和查看分团结果。':'';
  const identity=admin?'管理员':edit?'协作编辑':access?.kind==='guild'?'工会团员':'';
  const shareButton=admin&&guild?btn('inviteGuild','邀请团员','share'):'';
  const enterButton=guild?btn('enterGuild',savedGuilds().some(item=>item.id===guild.id)?'进入工会':'输入邀请码','link','primary'):'';
  const signupButton=readOnly?enterButton:!e.open?'':admin?btn('signup','添加报名','plus')
    :mine.length?btn('editMine','修改报名','edit','primary'):join?btn('signup','我要报名','plus','primary'):'';
  $('#detail').innerHTML=`<div class="eventHead">
    <div class="eventTitle">${guild?`<span class="event-guild">${icon('shield')}${esc(guild.name)}</span>`:''}<h2>${esc(e.title)}</h2><span class="state ${e.open?'open':''}"><i class="dot"></i>${e.open?'报名中':'已关闭'}</span>${identity?`<span class="accessTag ${edit?'editor':''}">${icon(edit?'shield':'user')}${identity}</span>`:''}${admin?`<span class="state">${e.public?'首页公开':guild?'工会内可见':'未归属工会'}</span>`:''}</div>
    <div class="buttons actions">${shareButton}${signupButton}</div>
    <div class="facts"><span>${icon('calendar')}${dateLabel(e.date)}</span><span>${icon('clock')}${esc(e.startTime)}</span><span>${icon('users')}${g.groupCount} 个团队</span><span>${game.editions[e.edition].label}　${raidType(e)}</span></div>
    ${e.notes?`<div class="event-notes"><p class="notes" id="eventNotes">${esc(e.notes)}</p>
      <button type="button" class="plain expand-notes" hidden aria-controls="eventNotes" aria-expanded="false">展开</button></div>`:''}
    ${hint?`<p class="permission">${hint}</p>`:''}
    ${edit?`<div class="buttons adminTools">${tab==='roster'?btn('teams','管理分团','flag','primary'):''}${btn('edit','编辑活动','edit')}${admin?btn('toggle',e.open?'关闭报名':'重新开放','',e.open?'danger':'')+btn('sameDay','同日开团','plus')+btn('collaborate','协作链接','link'):''}</div>`:''}
    </div>
    <div class="tabs">
      ${readOnly?'<h3>报名概况</h3>':btn('roster','报名名单','users',tab==='roster'?'active':'')+btn('teams','分团安排','flag',tab==='teams'?'active':'')}
      <span class="totals">已报名 <b>${joined}</b> / ${capacity(e)} 人</span>
    </div><div id="content"></div>`;
  const expand=$('.expand-notes');
  if(expand){
    const notes=$('#eventNotes');
    const measure=()=>{
      if(!notes.isConnected){observer.disconnect();return;}
      if(expand.getAttribute('aria-expanded')==='false')expand.hidden=notes.scrollHeight<=notes.clientHeight+1;
    };
    const observer=new ResizeObserver(measure);
    observer.observe(notes);
    expand.onclick=()=>{
      const open=expand.getAttribute('aria-expanded')!=='true';
      expand.setAttribute('aria-expanded',open);
      expand.textContent=open?'收起':'展开';
      notes.classList.toggle('expanded',open);
    };
    measure();
  }
  const root=$('#content');
  const players=playersFor(e,game,esc);
  if(!readOnly&&tab==='teams'){
    renderTeams(root,e,{canManage:edit,game,api,refresh,toast,esc,icon,players});
    return;
  }
  const editable=r=>e.open&&!readOnly&&(edit||owns(r));
  const member=r=>players.card(r,{editable:editable(r)});
  root.innerHTML=`<div class="roles">${roles.map(role=>{
    const members=e.signups.filter(r=>r.role===role&&r.status!=='no');
    const total=roleCount(e,role);
    const goal=g.requirements.perGroup[role]*g.groupCount;
    return `<section class="role ${role}"><div class="rolehead">
      <span class="roleIcon">${icon(role)}</span>${game.roles[role].label}
      <span class="tally"><b>${total}</b> / ${goal}</span></div>
      <div class="progress"><div style="width:${Math.min(100,100*total/(goal||1))}%"></div></div>
      ${readOnly?'':`
      <div class="members">${members.map(member).join('')}
      ${goal>members.length?btn('signup','缺 '+(goal-members.length)+' 名'+game.roles[role].label,join?'plus':'','slot',`data-role="${role}" ${join?'':'disabled'}`):''}
      </div>`}</section>`;
  }).join('')}</div>
  <div class="exceptions">${late?`<span class="late">${icon('clock')}${late} 人迟到</span>`:''}
  <span>请假 ${e.summary?.leave??leave.length} 人</span>${readOnly?'':leave.map(member).join('')}</div>`;
  if(readOnly)return;
  players.bind(root,'编辑报名',r=>editable(r)?()=>signup(e,r):null);
}

function show(title,content,submit,save,extra=''){
  hidePreview();
  hidePlayer();
  modal.innerHTML=`<form>
    <header><h2 id="modalTitle">${esc(title)}</h2>${btn('close','','close','plain','aria-label="关闭"')}</header>
    <div class="fields">${content}</div><div class="error" role="alert"></div>
    ${submit?`<footer>${extra}${btn('close','取消')}<button class="primary" type="submit">${submit}</button></footer>`:''}</form>`;
  const form=modal.querySelector('form');
  form.onsubmit=async ev=>{
    ev.preventDefault();
    if(!save || form.ariaBusy==='true')return;
    const button=form.querySelector('[type=submit]');
    form.ariaBusy='true';
    button.disabled=true;
    try{
      await save(Object.fromEntries(new FormData(form)));
    }catch(error){
      if(modal.open)form.querySelector('.error').textContent=error.message;
      else toast(error.message);
    }finally{form.ariaBusy='false';button.disabled=false;}
  };
  if(!modal.open)modal.showModal();
  return form;
}
function login(){
  show('管理员登录',`<p class="muted">登录后可创建工会、安排活动和管理分团。</p>
    <label>管理员密钥<input type="password" autocomplete="current-password" name="secret" required autofocus placeholder="输入管理员密钥"></label>`,'登录',async body=>{
      await api('/api/admin/login',{method:'POST',body});
      modal.close();
      select(current(),{management:true,replace:true});
      await refresh();toast('已进入管理模式');
    });
}
function editEvent(e,day=selectedDay){
  if(!supportsGuilds)return toast('请先更新报名服务，再编辑活动。');
  if(!e&&admin&&supportsGuilds&&!guilds.length)return clubs.edit(null,()=>editEvent(null,day));
  const edition=e?.edition||'retail';
  const chooseGuild=admin&&supportsGuilds&&guilds.length;
  const preferred=e?e.guildId:activeGuild?.id||current()?.guildId||(guilds.length===1?guilds[0].id:null);
  const guildField=chooseGuild?`<label>所属工会<select name="guildId" ${!e||e.guildId?'required':''}>
    ${!preferred?`<option value="">${e?'未归属工会':'请选择工会'}</option>`:''}
    ${guildOptions(guilds,preferred,esc)}</select></label>`:'';
  const form=show(e?'编辑活动':'创建活动',`
    ${guildField}
    ${chooseGuild?`<label class="publish-event">
      <input type="checkbox" name="public" ${e?.public?'checked':''} ${preferred?'':'disabled'}>
      <span><b>在首页公开这场活动</b><small>游客可查看活动说明和报名人数。首页不展示团员名单、个人备注和分团安排。</small></span>
    </label>`:''}
    <label>活动标题<input required autofocus maxlength="120" name="title" value="${esc(e?.title)}" placeholder="例如：烈毒之渊英雄全通"></label>
    <div class="pair"><label>开团日期<input name="date" type="date" required value="${e?.date||day}"></label>
    <label>开团时间<input name="startTime" type="time" required value="${e?.startTime||'19:30'}"></label></div>
    <div class="pair"><label>游戏版本<select name="edition">${Object.entries(game.editions).map(([k,v])=>`<option value="${k}" ${edition===k?'selected':''}>${v.label}</option>`).join('')}</select></label>
    <label data-variant></label></div>
    <div data-requirements></div>
    <label>活动说明<textarea rows="2" name="notes" maxlength="500" placeholder="集合地点、开荒目标、装备要求等（选填）">${esc(e?.notes)}</textarea></label>`,
    e?'保存修改':'创建并开放报名',async ({title,date,startTime,edition,difficulty,notes,guildId})=>{
      if(guildId&&e&&guildId!==e.guildId&&!confirm(`将本场活动和已有名单移到“${findGuild(guildId).name}”？原单场协作链接仍然有效。`))return;
      const grouping=readRules();
      const changed=!e||e.edition!==edition||JSON.stringify(grouping)!==initialRules;
      const {event}=await api('/api/admin/events',{method:'POST',body:{
        id:e?.id,title,date,startTime,edition,difficulty,notes,
        ...(guildId&&guildId!==e?.guildId?{guildId}:{}),
        ...(admin&&guildId?{public:form.elements.public.checked}:{}),...(changed?{grouping}:{})
      }});
      modal.close();
      if(!e||event.guildId!==e.guildId||(publicCalendar&&!event.public)){
        const url=guildURL(event.guildId);
        url.searchParams.set('event',event.id);
        navigate(url,!!e);
        tab='roster';
      }
      await refresh();
      toast(e?'活动已更新':'活动已加入工会日历，团员现在可以报名');
    },e&&admin?btn('deleteEvent','删除活动','','danger'):'');
  if(chooseGuild)form.elements.guildId.onchange=()=>{
    const box=form.elements.public;
    box.disabled=!form.elements.guildId.value;
    if(box.disabled)box.checked=false;
  };
  const readRules=bindRules(form,e,game,icon);
  const initialRules=JSON.stringify(readRules());
}
function signup(e,row,preferred){
  if(!e?.open)return toast('该活动已关闭报名');
  if(!canJoin(e))return toast('请通过工会邀请链接进入后报名');
  if(!row&&!admin&&e.signups.some(owns))return signup(e,e.signups.find(owns));
  const classes=game.editions[e.edition].classKeys;
  let saved={};
  try{saved=JSON.parse(localStorage.getItem('lastCharacter:'+e.edition))||{};}catch{}
  const profile=row || (admin||e.signups.some(r=>r.name===saved.name)?{}:saved);
  const editingOther=row&&!owns(row);
  const form=show(row?'修改报名':admin?'添加报名':'报名参团',`
    <div class="context"><b>${esc(e.title)}</b>${dateLabel(e.date)}　${e.startTime}　${game.editions[e.edition].label}　${raidType(e)}</div>
    <label>角色名<input name="name" required autofocus maxlength="40" placeholder="请输入游戏内角色名" value="${esc(profile.name)}"></label>
    <fieldset><legend>职业</legend><div class="classGrid">${classes.map(k=>{
      const cl=game.classes[k];
      return `<label class="choice" style="--ink:${cl.color}"><input type="radio" name="classKey" required value="${k}" ${profile.classKey===k?'checked':''}><span><img src="/assets/specs/${cl.icon}" alt="">${cl.name}</span></label>`;
    }).join('')}</div></fieldset>
    <fieldset><legend>主天赋${preferred?'（招募'+game.roles[preferred].label+'）':''}<small>分团按主天赋确定职责</small></legend>
      <div class="specGrid" id="specs"></div></fieldset>
    <fieldset id="altField" hidden><legend>副天赋<small>可多选，仅供团长参考</small></legend>
      <div class="specGrid" id="altSpecs"></div></fieldset>
    <fieldset><legend>出席情况</legend><div class="choices">${Object.entries(statuses).map(([k,v])=>`<label class="choice"><input name="status" type="radio" value="${k}" ${(row?.status||'yes')===k?'checked':''}><span>${v}</span></label>`).join('')}</div></fieldset>
    <label><span id="noteLabel"></span><input name="note" maxlength="300" value="${esc(row?.note)}"></label>
    <small class="muted">${editingOther?'正在修改其他团员的报名记录。':admin?'管理员可以在本场登记多个角色。':'每个浏览器每场限报一个角色，可在「我的报名」中修改或取消。'}</small>`,
    row?'保存修改':'确认报名',async fields=>{
      const spec=specsFor(e,fields.classKey).find(s=>s.key===fields.specKey);
      if(!spec)throw new Error('请选择主天赋。');
      const altSpecKeys=new FormData(form).getAll('altSpecKeys');
      // A running server from before this field was added would silently discard it.
      if(altSpecKeys.length&&!supportsAltSpecs){
        supportsAltSpecs=(await api('/api/document')).supportsAltSpecs===true;
        if(!supportsAltSpecs)throw new Error('当前报名服务还不能保存副天赋。请联系管理员更新服务后重试，或取消勾选副天赋后报名。');
      }
      const ids=tokens();
      if(!admin&&!editingOther){
        try{localStorage.setItem(tokenKey,JSON.stringify(ids));}
        catch{throw new Error('请允许这个站点保存浏览器数据，以便之后能修改报名。');}
      }
      const {signup:s}=await api('/api/signups',{method:'POST',body:{...fields,altSpecKeys,role:spec.role,id:row?.id,eventId:e.id},token:ids[row?.id]});
      if(s.token&&!admin){
        localStorage.setItem(tokenKey,JSON.stringify({...tokens(),[s.id]:s.token}));
        const {name,classKey,specKey}=s;
        localStorage.setItem('lastCharacter:'+e.edition,JSON.stringify({name,classKey,specKey,altSpecKeys:s.altSpecKeys||[]}));
      }
      modal.close();select(e);await refresh();
      toast(row?'报名已更新':admin?'已添加到本场报名名单':'登记成功，可在「我的报名」中修改');
    },row?btn('cancelSignup','取消报名','','danger',`data-id="${esc(row.id)}"`):'');
  const fields=form.elements;
  function renderAlts(selected=[]){
    const main=fields.specKey?.value;
    const choices=specsFor(e,fields.classKey.value).filter(s=>s.key!==main);
    $('#altField').hidden=!main||!choices.length;
    $('#altSpecs').innerHTML=main?choices.map(s=>`<label class="choice ${s.role}">
      <input type="checkbox" name="altSpecKeys" value="${s.key}" ${selected.includes(s.key)?'checked':''}>
      <span><img src="/assets/specs/${s.icon}" alt="">${s.name}<small>${game.roles[s.role].label}</small>${icon('check')}</span></label>`).join(''):'';
  }
  function renderSpecs(selected,alts){
    const specs=specsFor(e,fields.classKey.value);
    $('#specs').innerHTML=specs.map(s=>`<label class="choice ${s.role}">
      <input type="radio" name="specKey" value="${s.key}" required ${s.key===selected?'checked':''}>
      <span><img src="/assets/specs/${s.icon}" alt="">${s.name}<small>${game.roles[s.role].label}</small></span></label>`).join('')
      || '<small class="specEmpty">请先选择职业</small>';
    renderAlts(alts);
  }
  function syncNote(){
    const late=fields.status.value==='late';
    $('#noteLabel').textContent=late?'迟到说明（必填）':'备注（选填）';
    fields.note.required=late;
    fields.note.placeholder=late?'例如：加班，预计 20:15 到':'有什么需要告知团长的？';
  }
  form.onchange=ev=>{
    if(ev.target.name==='classKey')renderSpecs();
    if(ev.target.name==='specKey')renderAlts(new FormData(form).getAll('altSpecKeys'));
    if(ev.target.name==='status')syncNote();
  };
  renderSpecs(profile.specKey,profile.altSpecKeys);
  syncNote();
}
function showMine(list){
  const rows=list.flatMap(e=>e.signups.filter(owns).map(r=>`<button class="myRow" data-mine="${esc(r.id)}" data-eid="${e.id}">
    <span><b>${esc(eventTitle(e))}</b><small>${e.date}　${e.startTime}</small></span>
    <span>${esc(r.name)}<small>${statuses[r.status]}　${e.open?'编辑':'已关闭'}</small></span>${icon('next')}</button>`));
  show('我的报名',rows.join('')||'<p class="muted">当前日历没有本机保存的报名记录。打开工会邀请链接，选择开放的活动即可报名。</p>');
}
function chooseDay(day){
  const first=events.find(e=>e.date===day);
  if(first)return openEvent(first);
  if(admin)return editEvent(null,day);
  show(dateLabel(day),'<p class="muted">当天没有安排活动。</p>');
}
async function openEvent(e){
  modal.close();select(e);
  await refresh({enter:true});
  window.scrollTo(0,0);
}
async function action(el){
  const e=current(), d=el.dataset;
  if(d.event)return openEvent(events.find(x=>x.id===d.event));
  if(d.date)return chooseDay(d.date);
  if(d.mine){
    const target=events.find(x=>x.id===d.eid);
    await openEvent(target);
    const row=current()?.signups.find(x=>x.id===d.mine);
    if(current()?.open&&row)signup(current(),row);
    return;
  }
  switch(d.action){
    case 'close':modal.close();break;
    case 'home':return home();
    case 'public':return goGuild();
    case 'allEvents':if(admin)return showAllEvents();break;
    case 'guilds':return clubs.choose({admin,guilds,events:allEvents,activeId:activeGuild?.id,publicCalendar});
    case 'newGuild':if(admin)clubs.edit();break;
    case 'joinGuild':clubs.join(e);break;
    case 'enterGuild':{
      const saved=savedGuilds().find(item=>item.id===e?.guildId);
      if(saved)return goGuild(saved.id,saved.token,e);
      clubs.join(e);break;
    }
    case 'inviteGuild':if(admin)clubs.share({guild:findGuild(e?.guildId)||activeGuild});break;
    case 'collaborate':if(admin)clubs.share({event:e,editOnly:!e.hasSignupLink});break;
    case 'mine':showMine(events.filter(canJoin));break;
    case 'editMine':{
      const my=e.signups.filter(owns);
      if(my.length===1)signup(e,my[0]);else showMine([e]);
      break;
    }
    case 'login':login();break;
    case 'manage':select(e,{management:true,replace:true});await refresh();break;
    case 'logout':
      await api('/api/admin/logout',{method:'POST'});
      navigate(guildURL(),true);
      await refresh();toast('已退出管理模式');break;
    case 'prev':case 'next':case 'today':{
      const date=new Date(month+'-01T12:00');
      date.setMonth(date.getMonth()+(d.action==='prev'?-1:1));
      selectedDay=d.action==='today'?today:dateKey(date);
      month=selectedDay.slice(0,7);
      render();break;
    }
    case 'create':case 'sameDay':editEvent();break;
    case 'edit':editEvent(e);break;
    case 'signup':signup(e,null,d.role);break;
    case 'teams':case 'roster':tab=d.action;renderDetail(e);break;
    case 'toggle':
      if(e.open&&!confirm('关闭后将保留名单和分团结果，团员暂时不能报名、修改或取消。确定关闭？'))return;
      await api('/api/admin/events',{method:'POST',body:{id:e.id,open:!e.open}});
      await refresh();toast(e.open?'已关闭报名':'报名已重新开放');break;
    case 'deleteEvent':
      if(!confirm('确定删除这场活动及其全部报名和分团记录？删除后无法恢复。'))return;
      await api('/api/admin/events/'+e.id,{method:'DELETE'});
      modal.close();select(null,{replace:true});await refresh();toast('活动已删除');break;
    case 'cancelSignup':{
      if(!confirm('确定取消这个角色的报名？'))return;
      const saved=tokens();
      await api(`/api/signups/${d.id}?eventId=${e.id}`,{method:'DELETE',token:saved[d.id]});
      delete saved[d.id];localStorage.setItem(tokenKey,JSON.stringify(saved));
      modal.close();await refresh();toast('已取消报名');break;
    }
  }
}
document.addEventListener('click',ev=>{
  if(ev.target.closest('a.brand')&&!ev.ctrlKey&&!ev.metaKey&&!ev.shiftKey&&!ev.altKey){
    ev.preventDefault();
    goGuild().catch(err=>toast(err.message));return;
  }
  const el=ev.target.closest('button[data-action],button[data-date],[data-event],button[data-mine]');
  if(!el||el.disabled)return;
  action(el).catch(err=>{
    if(modal.open)modal.querySelector('.error').textContent=err.message;
    else toast(err.message);
  });
});
async function init(){
  try{
    game=await api('/game-data.json');
    await refresh({enter:true});
    const restore=()=>{
      document.querySelectorAll('dialog[open]').forEach(d=>d.close());
      tab='roster';access=null;
      refresh({enter:true}).catch(err=>toast(err.message));
    };
    window.addEventListener('popstate',restore);
    setInterval(()=>{
      if(!document.hidden&&!document.querySelector('dialog[open],.team-dragging'))
        refresh({quiet:true}).catch(()=>{});
    },20000);
  }catch{
    $('#calendar').hidden=false;
    $('#calendar').innerHTML='<p class="empty">暂时无法读取活动，请刷新页面重试。</p>';
  }
}
init();
