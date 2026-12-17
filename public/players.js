import {icon} from './icons.js?v=7';

let active;
export function hidePlayer(){
  active?.close();
}

// Both lists use the original signup. Assignment snapshots only contain the main role.
export function playersFor(event, game, esc){
  const statuses={yes:'准时出席',late:'迟到',no:'请假'};
  const signups=new Map(event.signups.map(s=>[s.id,s]));
  const details=row=>{
    const cls=game.classes[row.classKey];
    const specs=game.editions[event.edition].specs[row.classKey]||[];
    const main=specs.find(s=>s.key===row.specKey);
    const alts=specs.filter(s=>s!==main&&row.altSpecKeys?.includes(s.key));
    return {cls,main,alts};
  };

  function card(row,{team=false,editable=false}={}){
    const {cls,main,alts}=details(row);
    const role=game.roles[row.role].label;
    const late=row.status==='late', note=late||!!row.note;
    const hint=[row.name,cls?.name,main?.name,role,statuses[row.status],
      alts.length?'可切换'+alts.map(s=>s.name).join('、'):'',row.note?'有备注':''].filter(Boolean).join('，');
    return `<button type="button" class="player-card ${team?'team-member':'member'}"
        data-player="${esc(row.id)}" ${team?`data-member="${esc(row.id)}"`:''}
        draggable="false" aria-label="${esc(hint)}" aria-expanded="false"
        style="--class:${cls?.color||'#aabbcc'}">
      <span class="player-face">
        ${cls?`<picture><source media="(max-width:700px)" srcset="/assets/specs/${cls.icon}">
          <img src="/assets/specs/${main?.icon||cls.icon}" alt="" draggable="false"></picture>`:''}
        <span class="player-role team-${row.role}">${icon(row.role)}</span>
        ${team&&editable?'<span class="team-grip face-grip" aria-hidden="true"></span>':''}
      </span>
      <span class="player-text ${team?'team-member-info':''}">
        <b>${esc(row.name)}</b>
        <span class="player-spec">${team?(cls?.name||'')+' ':''}${main?.name||(!team&&cls?.name)||''}</span>
        ${alts.length?`<small class="player-switch">可切 ${alts.map(s=>s.name).join('、')}</small>`:''}
      </span>
      ${alts.length?`<span class="player-alt-flag">${icon('swap')}</span>`:''}
      ${note?`<span class="player-note ${late?'is-late':''}">${icon(late?'clock':'note')}<span>${late?'迟到':'备注'}</span></span>`:''}
      ${team?`<span class="team-role team-${row.role}">${icon(row.role)}${role}</span>`:''}
      ${editable?(team?'<span class="team-grip row-grip" aria-hidden="true"></span>':icon('edit')):''}
    </button>`;
  }

  function content(row){
    const {cls,main,alts}=details(row);
    const talent=(spec,label)=>`<div class="talent-line">
      <span>${label}</span>
      ${cls?`<img src="/assets/specs/${spec?.icon||cls.icon}" alt="">`:'<span></span>'}
      <strong>${spec?.name||'未填写'}</strong>
      <span class="team-role team-${spec?.role||row.role}">${icon(spec?.role||row.role)}${game.roles[spec?.role||row.role].label}</span>
    </div>`;
    return `<header>${cls?`<img src="/assets/specs/${cls.icon}" alt="">`:''}
      <div><b style="color:${cls?.color||'#eee'}">${esc(row.name)}</b>
      <small>${cls?.name||'职业未填'}　<span class="attendance-${row.status}">${statuses[row.status]}</span></small></div></header>
      ${talent(main,'主天赋')}${alts.map(s=>talent(s,'可切换')).join('')}
      ${row.note?`<p class="attendance-${row.status}">${icon(row.status==='late'?'clock':'note')}${esc(row.note)}</p>`:''}`;
  }

  function bind(root,actionLabel,actionFor){
    for(const button of root.querySelectorAll('[data-player]')){
      const row=signups.get(button.dataset.player);
      const action=actionFor(row);
      let timer;
      const clear=()=>clearTimeout(timer);
      const show=pinned=>{
        hidePlayer();
        if(!button.isConnected||button.closest('.team-dragging'))return;
        const box=document.createElement('div');
        box.className='player-pop'+(pinned?' pinned':'');
        box.setAttribute('role',pinned?'dialog':'tooltip');
        box.setAttribute('aria-label',row.name+'的报名信息');
        box.innerHTML=content(row);
        const controller=new AbortController();
        const opts={signal:controller.signal};
        function close(){
          controller.abort();
          box.remove();
          button.setAttribute('aria-expanded','false');
          active=null;
        }
        active={button,close,pinned};
        if(pinned){
          const dismiss=document.createElement('button');
          dismiss.className='plain pop-close';
          dismiss.setAttribute('aria-label','关闭');
          dismiss.innerHTML=icon('close');
          dismiss.onclick=()=>{close();button.focus({preventScroll:true});};
          box.prepend(dismiss);
          if(action){
            const edit=document.createElement('button');
            edit.className='pop-action';
            edit.textContent=actionLabel;
            edit.onclick=()=>{close();button.focus({preventScroll:true});action();};
            box.append(edit);
          }
          const outside=ev=>{if(!box.contains(ev.target)&&!button.contains(ev.target))close();};
          document.addEventListener('pointerdown',outside,{...opts,capture:true});
          document.addEventListener('focusin',outside,opts);
        }
        document.body.append(box);
        button.setAttribute('aria-expanded','true');
        const rect=button.getBoundingClientRect(), gap=8;
        const left=rect.left+(rect.width-box.offsetWidth)/2;
        const below=innerHeight-rect.bottom-gap;
        const y=below>=box.offsetHeight+gap||below>rect.top?rect.bottom+gap:rect.top-gap-box.offsetHeight;
        box.style.left=Math.max(gap,Math.min(innerWidth-box.offsetWidth-gap,left))+'px';
        box.style.top=Math.max(gap,Math.min(innerHeight-box.offsetHeight-gap,y))+'px';
        if(pinned)box.querySelector('button').focus({preventScroll:true});
        document.addEventListener('keydown',ev=>{
          if(ev.key==='Escape'){close();if(pinned)button.focus({preventScroll:true});}
        },opts);
        window.addEventListener('resize',close,opts);
        window.addEventListener('scroll',close,opts);
      };
      button.onpointerenter=ev=>{
        if(ev.pointerType!=='mouse'||ev.buttons||active?.pinned)return;
        timer=setTimeout(()=>{if(!active?.pinned)show(false);},240);
      };
      button.onpointerleave=button.onpointerdown=()=>{
        clear();
        if(active?.button===button&&!active.pinned)hidePlayer();
      };
      button.onclick=ev=>{
        clear();
        if(button.closest('.team-dragging'))return;
        if(active?.button===button&&active.pinned)return hidePlayer();
        if(action&&ev.pointerType==='mouse'&&innerWidth>700){
          hidePlayer();
          action();
        }else show(true);
      };
    }
  }
  return {card,bind};
}
