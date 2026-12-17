import {icon} from './icons.js?v=7';
import {raidType} from './rules.js?v=7';

const preview=document.querySelector('#preview');
export function hidePreview(){preview.hidden=true;}
window.addEventListener('scroll',hidePreview,true);
window.addEventListener('resize',hidePreview);
document.addEventListener('keydown',e=>{if(e.key==='Escape')hidePreview();});

function showPreview(cell, content){
  if(!content)return;
  preview.innerHTML=content;
  preview.hidden=false;
  const rect=cell.getBoundingClientRect();
  const width=preview.offsetWidth, height=preview.offsetHeight;
  const left=rect.right+width+20<innerWidth?rect.right+9:rect.left-width-9;
  preview.style.left=Math.max(8,Math.min(innerWidth-width-8,left))+'px';
  preview.style.top=Math.max(8,Math.min(innerHeight-height-8,rect.top-4))+'px';
}

export function renderCalendar(root,{month,events,today,admin,game,esc,counts,roleCount,capacity,dateKey,dateLabel,owns,btn,eventTitle:title,publicCalendar}){
  const firstDay=new Date(month+'-01T12:00');
  const first=(firstDay.getDay()+6)%7;
  const days=new Date(firstDay.getFullYear(),firstDay.getMonth()+1,0).getDate();
  const byDay=new Map();
  for(const event of events){
    if(!byDay.has(event.date))byDay.set(event.date,[]);
    byDay.get(event.date).push(event);
  }
  const status=e=>!e.open?'已关闭':e.signups.some(owns)?'已登记':'报名中';
  function summary(e){
    const g=e.grouping, late=e.summary?.late??e.signups.filter(r=>r.status==='late').length;
    const stats=['tank','healer','dps'].map(role=>{
      const n=roleCount(e,role);
      return `<span class="${role}">${icon(role)}${game.roles[role].label} ${n}/${g.requirements.perGroup[role]*g.groupCount}</span>`;
    }).join('');
    return `<article><b>${e.startTime}　${esc(title(e))}</b>
      <p>${game.editions[e.edition].label} ${raidType(e)}　${status(e)}　${counts(e)}/${capacity(e)} 人${late?'，'+late+' 人迟到':''}</p>
      <div class="miniRoles">${stats}</div>${e.notes?`<p class="previewNote">${esc(e.notes)}</p>`:''}</article>`;
  }
  function entry(e){
    const art=/基希克斯|基克西斯/.test(e.title)?'ember':/烈毒之渊|乌拉特克|盘卷祭坛/.test(e.title)?'venom':'ice';
    return `<span data-event="${esc(e.id)}" class="entry ${art} ${!e.open?'ended':''}">
      <span class="eventTime"><i class="dot ${e.open?'on':''}"></i>${e.startTime}<span class="calVariant">${raidType(e)}</span><small>${e.open?counts(e)+'/'+capacity(e):'已关闭'}</small></span>
      <strong>${esc(title(e))}</strong>
    </span>`;
  }
  let cells='';
  for(let i=0;i<Math.ceil((first+days)/7)*7;i++){
    const d=new Date(firstDay); d.setDate(i-first+1);
    const iso=dateKey(d), matches=byDay.get(iso)||[];
    const label=iso+' '+(matches.length?matches.map(e=>e.startTime+' '+title(e)+' '+status(e)).join('，'):admin?'创建活动':'没有活动');
    const flags=[iso===today?'today':'',iso.startsWith(month)?'':'other',matches.length?'filled':'',matches.length>1?'multiple':''].join(' ');
    cells+=`<button type="button" data-date="${iso}" class="${flags}" aria-label="${esc(label)}" ${iso===today?'aria-current="date"':''}>
      <span class="dayNo">${d.getDate()}${iso===today?'<small>今天</small>':''}
      ${matches.some(e=>e.signups.some(owns))?icon('check'):''}</span>
      ${matches.slice(0,2).map(entry).join('')}
      ${matches.length>2?`<span class="more">另有 ${matches.length-2} 场</span>`:''}
      ${admin&&!matches.length?icon('plus'):''}</button>`;
  }
  const monthEvents=events.filter(e=>e.date.startsWith(month));
  const agenda=monthEvents.map(e=>`<button data-event="${esc(e.id)}">
      <span>${+e.date.slice(8)} 日</span><i class="dot ${e.open?'on':''}"></i>
      <time>${e.startTime}</time><strong>${esc(title(e))}</strong>
      <small>${e.open?counts(e)+'/'+capacity(e):'已关闭'}</small></button>`).join('');
  root.innerHTML=`<div class="calTools">
    <div class="buttons">${btn('prev','','prev','square','aria-label="上个月"')}${btn('today','今天')}${btn('next','','next','square','aria-label="下个月"')}</div>
    <div class="legend"><span><i class="dot on"></i>报名中</span><span><i class="dot"></i>已关闭</span>${publicCalendar?'':`<span>${icon('check')}我已登记</span>`}</div>
    </div>
    <div class="week">${Array.from('一二三四五六日',d=>`<span>周${d}</span>`).join('')}</div>
    <div class="dates">${cells}</div>
    ${agenda?`<div class="mobileAgenda"><h3>本月活动</h3>${agenda}</div>`:''}`;
  for(const cell of root.querySelectorAll('.filled')){
    const day=cell.dataset.date;
    const rows=byDay.get(day);
    const peek=()=>showPreview(cell,`<h3>${dateLabel(day)}</h3>${rows.slice(0,3).map(summary).join('')}${rows.length>3?`<small>另有 ${rows.length-3} 场</small>`:''}`);
    cell.onpointerenter=ev=>{if(ev.pointerType==='mouse')peek();};
    cell.onfocus=()=>{if(cell.matches(':focus-visible'))peek();};
    cell.onblur=cell.onpointerleave=hidePreview;
  }
}
