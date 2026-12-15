import {playersFor,hidePlayer} from './players.js';
import {renderCalendar,hidePreview} from './calendar.js';
import {icon} from './icons.js';
import {renderTeams} from './teams.js';
import {roles,bindRules,raidType} from './rules.js';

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
const tokenKey = 'raidSignupTokens';
function tokens(){
  try {return JSON.parse(localStorage.getItem(tokenKey)) || {};} catch {return {};}
}
const owns = row => Boolean(tokens()[row.id]);
const counts = event => event.signups.filter(r=>r.status!=='no').length;
const capacity = e => e.grouping.mode * e.grouping.groupCount;
const btn = (action,label,symbol='',style='',attr='') =>
  `<button type="button" data-action="${action}" class="${style}" ${attr}>${symbol?icon(symbol):''}${label}</button>`;
const statuses = {yes:'准时出席',late:'迟到',no:'请假'};
let game, events=[], admin=false, selectedId, month=today.slice(0,7), selectedDay=today, tab='roster';
let snapshot='', revision=0;
const current = () => events.find(e=>e.id===selectedId);
const inMonth = () => events.filter(e=>e.date.startsWith(month));
const monthText = () => `${month.slice(0,4)} 年 ${+month.slice(5)} 月`;
// 只在当前页面内记住经过验证的场次。重进原场时服务端仍须重新验权。
const verifiedLinks=new Map();
let access=null, allowLogin=true, signedIn=false, supportsAltSpecs=false;
const fragment=()=>new URLSearchParams(location.hash.slice(1));
function linkToken(){
  const value=fragment().get('key');
  return /^[A-Za-z0-9_-]{43}$/.test(value||'')?value:null;
}
const granted=e=>!!e && access?.eventId===e.id && access.token===linkToken();
const canEdit=e=>admin || (granted(e) && access.kind==='edit');
const canJoin=e=>admin || granted(e);
const specsFor=(e,key)=>game.editions[e.edition].specs[key]||[];

async function api(path,{method='GET',body,token}={}){
  const headers={};
  if(linkToken() && queryId()) headers['X-Event-Token']=linkToken();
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
function select(event,{replace=false,management=false}={}){
  const url=new URL('/',location.origin);
  if(event){
    url.searchParams.set('event',event.id);
    if(!management){
      if(queryId()===event.id)url.hash=location.hash;
      else if(!signedIn&&verifiedLinks.has(event.id))url.hash='key='+verifiedLinks.get(event.id);
    }
    selectedDay=event.date;
    month=selectedDay.slice(0,7);
  }
  if(url.href!==location.href){
    access=null;
    history[replace?'replaceState':'pushState'](null,'',url);
    admin=signedIn&&!fragment().has('key');
    ++revision;
  }
  selectedId=event?.id;
  tab='roster';
}
async function refresh({quiet=false,enter=false}={}){
  const seq=++revision;
  const data=await api('/api/document');
  if(seq!==revision || (quiet && (document.querySelector('dialog[open],.team-dragging') || snapshot===JSON.stringify(data))))return;
  events=data.events;
  supportsAltSpecs=data.supportsAltSpecs===true;
  signedIn=data.isAdmin;
  allowLogin=data.adminLoginAllowed;
  selectedId=queryId();
  const viaLink=fragment().has('key'), token=linkToken();
  // 管理员也能从分享地址看到收件人的实际界面。
  admin=signedIn&&!viaLink;
  access=token&&data.access?.eventId===selectedId?{...data.access,token}:null;
  if(access)verifiedLinks.set(selectedId,token);
  else if(viaLink)verifiedLinks.delete(selectedId);
  if(enter)tab=access?.kind==='edit'?'teams':'roster';
  snapshot=JSON.stringify(data);
  if(current()){
    selectedDay=current().date;
    month=selectedDay.slice(0,7);
  }
  render();
}
function render(){
  hidePreview();
  hidePlayer();
  const calendar=$('#calendar'), detail=$('#detail'), sessions=$('#sessions');
  calendar.hidden=!!selectedId;
  detail.hidden=!selectedId;
  sessions.hidden=true;
  $('#nav').innerHTML=btn('home','活动日历','calendar','active')+btn('mine','我的报名','user');
  $('#account').innerHTML=admin
    ? btn('create','创建活动','plus','primary')+btn('logout','退出管理','logout','plain')
    : signedIn?btn('manage','返回管理','shield','login')
    : allowLogin?btn('login','管理员登录','shield','login'):'';
  const e=current();
  const heading=$('#heading');
  if(!selectedId){
    detail.replaceChildren();
    sessions.replaceChildren();
    const list=inMonth();
    heading.innerHTML=`<h1>${monthText()}</h1>
      <div id="summary"><span>${icon('calendar')} 本月共 <b>${list.length}</b> 场活动</span><i></i><span><em></em> ${list.filter(x=>x.open).length} 场开放报名</span></div>`;
    renderCalendar(calendar,{month,events,today,admin,game,esc,counts,capacity,dateKey,dateLabel,owns,btn});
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
    sessions.innerHTML=list.map(x=>`<button data-event="${esc(x.id)}" aria-pressed="${x.id===e.id}"><b>${x.startTime}</b>${esc(x.title)}</button>`).join('');
  }
  renderDetail(e);
}
function renderDetail(e){
  hidePlayer();
  const joined=counts(e), late=e.signups.filter(r=>r.status==='late').length;
  const leave=e.signups.filter(r=>r.status==='no');
  const mine=e.signups.filter(owns);
  const {grouping:g}=e, edit=canEdit(e), join=canJoin(e)&&e.open;
  const hint=!admin&&fragment().has('key')&&!granted(e)?'链接已失效或与本场不符，请向管理员索取新链接。'
    : granted(e)&&edit?'可编辑本场活动、调整所有人的报名并分团。'
    : granted(e)?'可管理自己的报名和查看分团结果。'
    : e.open&&!join&&!mine.length?'请通过管理员分享的报名链接加入本场活动。':'';
  const identity=admin?'管理员':edit?'协作编辑':granted(e)?'团员报名':'';
  $('#detail').innerHTML=`<div class="eventHead">
    <div class="eventTitle"><h2>${esc(e.title)}</h2><span class="state ${e.open?'open':''}"><i class="dot"></i>${e.open?'报名中':'已关闭'}</span>${identity?`<span class="accessTag ${edit?'editor':''}">${icon(edit?'shield':'user')}${identity}</span>`:''}</div>
    <div class="buttons actions">${admin?btn('share','分享链接','share'):''}${join||(mine.length&&e.open)?btn(mine.length?'editMine':'signup',mine.length?'修改报名':'我要报名',mine.length?'edit':'plus',edit?'':'primary'):''}</div>
    <div class="facts"><span>${icon('calendar')}${dateLabel(e.date)}</span><span>${icon('clock')}${esc(e.startTime)}</span><span>${icon('users')}${g.groupCount} 个团队</span><span>${game.editions[e.edition].label}　${raidType(e)}</span></div>
    ${e.notes?`<div class="event-notes"><p class="notes" id="eventNotes">${esc(e.notes)}</p>
      <button type="button" class="plain expand-notes" hidden aria-controls="eventNotes" aria-expanded="false">展开</button></div>`:''}
    ${hint?`<p class="permission">${hint}</p>`:''}
    ${edit?`<div class="buttons adminTools">${tab==='roster'?btn('teams','管理分团','flag','primary'):''}${btn('edit','编辑活动','edit')}${admin?btn('toggle',e.open?'关闭报名':'重新开放','',e.open?'danger':'')+btn('sameDay','同日开团','plus'):''}</div>`:''}
    </div>
    <div class="tabs">
      ${btn('roster','报名名单','users',tab==='roster'?'active':'')}
      ${btn('teams','分团安排','flag',tab==='teams'?'active':'')}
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
  if(tab==='teams'){
    renderTeams(root,e,{canManage:edit,game,api,refresh,toast,esc,icon,players});
    return;
  }
  const editable=r=>e.open&&(edit||owns(r));
  const member=r=>players.card(r,{editable:editable(r)});
  root.innerHTML=`<div class="roles">${roles.map(role=>{
    const members=e.signups.filter(r=>r.role===role&&r.status!=='no');
    const goal=g.requirements.perGroup[role]*g.groupCount;
    return `<section class="role ${role}"><div class="rolehead">
      <span class="roleIcon">${icon(role)}</span>${game.roles[role].label}
      <span class="tally"><b>${members.length}</b> / ${goal}</span></div>
      <div class="progress"><div style="width:${Math.min(100,100*members.length/(goal||1))}%"></div></div>
      <div class="members">${members.map(member).join('')}
      ${goal>members.length?btn('signup','缺 '+(goal-members.length)+' 名'+game.roles[role].label,join?'plus':'','slot',`data-role="${role}" ${join?'':'disabled'}`):''}
      </div></section>`;
  }).join('')}</div>
  <div class="exceptions">${late?`<span class="late">${icon('clock')}${late} 人迟到</span>`:''}
  <span>请假 ${leave.length} 人</span>${leave.map(member).join('')}
  ${mine.length&&join?btn('signup','添加其他角色','plus','plain'):''}</div>`;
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
  show('管理员登录',`<p class="muted">登录后可创建活动、管理报名时间和编排团队。</p>
    <label>管理员密钥<input type="password" autocomplete="current-password" name="secret" required autofocus placeholder="输入管理员密钥"></label>`,'登录',async body=>{
      await api('/api/admin/login',{method:'POST',body});
      modal.close();verifiedLinks.clear();
      select(current(),{management:true,replace:true});
      await refresh();toast('已进入管理模式');
    });
}
function editEvent(e,day=selectedDay){
  const edition=e?.edition||'retail';
  const form=show(e?'编辑活动':'创建活动',`
    <label>活动标题<input required autofocus maxlength="120" name="title" value="${esc(e?.title)}" placeholder="例如：烈毒之渊英雄全通"></label>
    <div class="pair"><label>开团日期<input name="date" type="date" required value="${e?.date||day}"></label>
    <label>开团时间<input name="startTime" type="time" required value="${e?.startTime||'19:30'}"></label></div>
    <div class="pair"><label>游戏版本<select name="edition">${Object.entries(game.editions).map(([k,v])=>`<option value="${k}" ${edition===k?'selected':''}>${v.label}</option>`).join('')}</select></label>
    <label data-variant></label></div>
    <div data-requirements></div>
    <label>活动说明<textarea rows="2" name="notes" maxlength="500" placeholder="集合地点、开荒目标、装备要求等（选填）">${esc(e?.notes)}</textarea></label>`,
    e?'保存修改':'创建并开放报名',async ({title,date,startTime,edition,difficulty,notes})=>{
      const grouping=readRules();
      const changed=!e||e.edition!==edition||JSON.stringify(grouping)!==initialRules;
      const {event}=await api('/api/admin/events',{method:'POST',body:{
        id:e?.id,title,date,startTime,edition,difficulty,notes,...(changed?{grouping}:{})
      }});
      modal.close();
      if(!e)select(event);
      await refresh();
      if(!e)share(event);
      else toast('活动已更新');
    },e&&admin?btn('deleteEvent','删除活动','','danger'):'');
  const readRules=bindRules(form,e,game,icon);
  const initialRules=JSON.stringify(readRules());
}
function signup(e,row,preferred){
  if(!e?.open)return toast('该活动已关闭报名');
  const classes=game.editions[e.edition].classKeys;
  let saved={};
  try{saved=JSON.parse(localStorage.getItem('lastCharacter:'+e.edition))||{};}catch{}
  const profile=row || (e.signups.some(r=>r.name===saved.name)?{}:saved);
  const editingOther=row&&!owns(row);
  const form=show(row?'修改报名':'报名参团',`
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
    <small class="muted">${editingOther?'正在修改其他团员的报名记录。':'报名后可在当前浏览器的「我的报名」中修改或取消。'}</small>`,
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
      if(!editingOther){
        try{localStorage.setItem(tokenKey,JSON.stringify(ids));}
        catch{throw new Error('请允许这个站点保存浏览器数据，以便之后能修改报名。');}
      }
      const {signup:s}=await api('/api/signups',{method:'POST',body:{...fields,altSpecKeys,role:spec.role,id:row?.id,eventId:e.id},token:ids[row?.id]});
      if(s.token){
        localStorage.setItem(tokenKey,JSON.stringify({...tokens(),[s.id]:s.token}));
        const {name,classKey,specKey}=s;
        localStorage.setItem('lastCharacter:'+e.edition,JSON.stringify({name,classKey,specKey,altSpecKeys:s.altSpecKeys||[]}));
      }
      modal.close();select(e);await refresh();
      toast(row?'报名已更新':'登记成功，可在「我的报名」中修改');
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
function share(e){
  const form=show('分享活动',`<div class="context"><b>${esc(e.title)}</b>${dateLabel(e.date)}　${e.startTime}</div>
    <div class="pair">
      <label class="choice"><input name="kind" value="signup" type="radio" checked><span>${icon('user')}报名链接</span></label>
      <label class="choice"><input name="kind" value="edit" type="radio"><span>${icon('edit')}协作编辑链接</span></label>
    </div>
    <p class="muted" id="linkHint"></p>
    <label>活动链接<input name="url" readonly placeholder="正在生成链接…"></label>`,'复制链接',async ()=>{
    if(!form.elements.url.value)return;
    try{await navigator.clipboard.writeText(form.elements.url.value);}
    catch{
      form.elements.url.select();
      if(!document.execCommand('copy'))throw new Error('已选中链接，请手动复制。');
    }
    modal.close();toast('活动链接已复制');
  },'<button type="button" class="danger" id="rotate">重置链接</button>');
  const field=form.elements.url, copy=form.querySelector('[type=submit]'), reset=form.querySelector('#rotate');
  async function generate(rotate=false){
    const kind=form.elements.kind.value;
    form.querySelector('#linkHint').textContent=kind==='edit'
      ? '打开后直接进入分团安排，可修改本场需求、调整所有报名并分团。请只分享给排团人员。'
      : e.open?'团员无需登录，可报名、修改自己的记录和查看分团结果。':'目前已关闭报名，重新开放后可用此链接报名。';
    form.querySelector('.error').textContent='';
    field.value='';
    copy.disabled=reset.disabled=true;
    for(const input of form.elements.kind)input.disabled=true;
    try{
      const {token}=await api('/api/admin/links',{method:'POST',body:{eventId:e.id,kind,rotate}});
      const url=new URL('/',location.origin);
      url.searchParams.set('event',e.id);
      url.hash='key='+token;
      field.value=url.href;
      copy.disabled=false;
      if(rotate)form.querySelector('#linkHint').textContent='旧链接已失效，请复制新链接。';
    }catch(err){
      form.querySelector('.error').textContent=err.message;
    }finally{
      reset.disabled=false;
      for(const input of form.elements.kind)input.disabled=false;
    }
  }
  field.onclick=()=>field.select();
  form.onchange=()=>generate();
  reset.onclick=()=>{
    if(confirm('重置后，已分享的本类链接将立即失效。确定重置？'))generate(true);
  };
  generate();
}
function showMine(list){
  const rows=list.flatMap(e=>e.signups.filter(owns).map(r=>`<button class="myRow" data-mine="${esc(r.id)}" data-eid="${e.id}">
    <span><b>${esc(e.title)}</b><small>${e.date}　${e.startTime}</small></span>
    <span>${esc(r.name)}<small>${statuses[r.status]}　${e.open?'编辑':'已关闭'}</small></span>${icon('next')}</button>`));
  show('我的报名',rows.join('')||'<p class="muted">这个浏览器还没有保存报名记录。打开管理员分享的报名链接即可登记。</p>');
}
function chooseDay(day){
  const first=events.find(e=>e.date===day);
  if(first)return openEvent(first);
  if(admin)return editEvent(null,day);
  show(dateLabel(day),'<p class="muted">当天没有安排活动。</p>');
}
async function openEvent(e){
  modal.close();select(e);
  if(fragment().has('key'))await refresh({enter:true});
  else render();
  window.scrollTo(0,0);
}
async function action(el){
  const e=current(), d=el.dataset;
  if(d.event)return openEvent(events.find(x=>x.id===d.event));
  if(d.date)return chooseDay(d.date);
  if(d.mine){
    const target=events.find(x=>x.id===d.eid);
    await openEvent(target);
    if(target.open)signup(target,target.signups.find(x=>x.id===d.mine));
    return;
  }
  switch(d.action){
    case 'close':modal.close();break;
    case 'home':select(null);render();window.scrollTo(0,0);break;
    case 'mine':showMine(events);break;
    case 'editMine':{
      const my=e.signups.filter(owns);
      if(my.length===1)signup(e,my[0]);else showMine([e]);
      break;
    }
    case 'login':login();break;
    case 'manage':select(e,{management:true,replace:true});await refresh();break;
    case 'logout':await api('/api/admin/logout',{method:'POST'});verifiedLinks.clear();await refresh();toast('已退出管理模式');break;
    case 'prev':case 'next':case 'today':{
      const date=new Date(month+'-01T12:00');
      date.setMonth(date.getMonth()+(d.action==='prev'?-1:1));
      selectedDay=d.action==='today'?today:dateKey(date);
      month=selectedDay.slice(0,7);
      render();break;
    }
    case 'create':case 'sameDay':editEvent();break;
    case 'edit':editEvent(e);break;
    case 'share':share(e);break;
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
    select(null);render();window.scrollTo(0,0);return;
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
    window.addEventListener('popstate',()=>{
      document.querySelectorAll('dialog[open]').forEach(d=>d.close());
      tab='roster';access=null;
      refresh({enter:true}).catch(err=>toast(err.message));
    });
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
