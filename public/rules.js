export const roles=['tank','healer','dps'];
const difficulties={normal:'普通',heroic:'英雄',mythic:'史诗'};
const defaults={10:{tank:2,healer:2,dps:6},20:{tank:2,healer:4,dps:14}};

export function raidType(e){
  return e.edition==='classic'?`${e.grouping.mode} 人团`:difficulties[e.difficulty]||'普通';
}

// A fixed class and an OR group each represent one distinct seat. Combine
// identical seats for display and editing, keeping their order in the form.
function classCounts(entries){
  const counts=new Map();
  for(const entry of entries){
    const id=JSON.stringify(Array.isArray(entry)?[...entry].sort():entry);
    if(!counts.has(id))counts.set(id,{entry,count:0});
    counts.get(id).count++;
  }
  return [...counts.values()];
}
export function classNames(entries,game){
  return classCounts(entries).map(({entry,count})=>{
    const name=Array.isArray(entry)?entry.map(k=>game.classes[k].name).join('或'):game.classes[entry].name;
    if(count===1)return name;
    return (Array.isArray(entry)?'（'+name+'）':name)+' × '+count;
  }).join('、');
}

// 活动和分团设置编辑同一份需求。切换版本或团型时保留尚未提交的输入。
export function bindRules(form,event,game,icon){
  const field=name=>form.elements.namedItem(name);
  const edition=()=>field('edition')?.value||event.edition;
  const number=name=>Number(field(name).value);
  const container=form.querySelector('[data-requirements]');
  const variant=form.querySelector('[data-variant]');
  const feedback=form.querySelector('.team-error,.error');
  let ruleError='';
  const drafts=new Map();
  const original=event?.grouping;
  const initialMode=event?.edition==='classic'?original.mode:10;
  const initialKey=event?.edition==='classic'?'classic'+initialMode:'retail';
  let draftKey, keys, classicMode=initialMode;
  if(original)drafts.set(initialKey,original.requirements);
  const repeat=(entry,n)=>Array(Math.min(30,Math.max(0,Math.trunc(n)||0))).fill(entry);
  function choices(){
    return [...container.querySelectorAll('.rule-alternative')].map(row=>({
      entry:[...row.querySelectorAll('input:checked')].map(el=>el.value),
      count:row.querySelector('[data-min]').valueAsNumber,
      row
    }));
  }
  function readRequirements(options){
    const fixed=keys.flatMap(k=>repeat(k,number(k)));
    return {
      perGroup:Object.fromEntries(roles.map(k=>[k,number(k)])),
      mandatoryClasses:fixed.concat(options.flatMap(({entry,count})=>repeat(entry,count)))
    };
  }
  function remember(){
    const options=choices();
    drafts.set(draftKey,{...readRequirements([]),options:options.map(({entry,count})=>({entry,count}))});
  }
  function addChoice({entry=[],count=1}={}){
    const row=document.createElement('div');
    row.className='rule-alternative';
    row.innerHTML=`<div class="rule-alternative-head">
        <strong></strong>
        <label>合计至少<input data-min type="number" min="1" max="${edition()==='classic'?classicMode:30}"
          value="${Number.isFinite(count)?count:''}" required>人</label>
        <button type="button" class="plain" aria-label="删除任选组" title="删除任选组">${icon('close')}</button>
      </div>
      <div class="rule-options" role="group" aria-label="任选职业">${keys.map(k=>{
        const cls=game.classes[k];
        return `<label class="choice" style="--ink:${cls.color}">
          <input type="checkbox" value="${k}" ${entry.includes(k)?'checked':''}>
          <span><img src="/assets/specs/${cls.icon}" alt="">${cls.name}${icon('check')}</span></label>`;
      }).join('')}</div>`;
    row.querySelector('button').onclick=()=>{
      row.remove();
      display();
      container.querySelector('[data-add-choice]').focus();
    };
    container.querySelector('.rule-alternatives').append(row);
    return row;
  }
  function display(){
    if(ruleError&&feedback?.textContent===ruleError)feedback.textContent='';
    ruleError='';
    const classic=edition()==='classic';
    const options=choices();
    for(const {entry,row} of options){
      row.querySelector('strong').textContent=entry.length>=2?classNames([entry],game):
        entry.length?'再选至少一种职业':'选择两种或更多职业';
    }
    const {perGroup,mandatoryClasses}=readRequirements(options);
    const total=roles.reduce((n,k)=>n+perGroup[k],0);
    const error=classic&&total!==classicMode?`三种职责合计需要 ${classicMode} 人。`:
      !classic&&(total<1||total>30)?'每团职责合计应为 1 至 30 人。':
      mandatoryClasses.length>total?'必备职业的人数不能超过每团总人数。':'';
    container.querySelector('output').textContent=`每团 ${total} 人，共 ${total*number('count')} 个位置`;
    container.querySelector('.rule-warning').textContent=error;
    const complete=mandatoryClasses.filter(k=>!Array.isArray(k)||k.length>=2);
    container.querySelector('.rule-classes').textContent=classNames(complete,game)||'不限';
    container.querySelector('[data-add-choice]').disabled=options.length>=(classic?classicMode:30);
    return {error,options};
  }
  function render(){
    const classic=edition()==='classic';
    keys=game.editions[edition()].classKeys;
    draftKey=classic?'classic'+classicMode:'retail';
    const plan=drafts.get(draftKey);
    const per=plan?.perGroup||defaults[classic?classicMode:20];
    const mandatory=plan?.mandatoryClasses||[];
    const expanded=container.querySelector('details')?.open??!field('edition');
    const count=field('count')?.value??original?.groupCount??1;
    container.innerHTML=`<div class="team-subhead"><h3>每团职责需求</h3><output></output></div>
      <div class="rule-slots">
        <label><span>团队数量</span><input type="number" name="count" min="1" max="8" value="${count}" required></label>
        ${roles.map(k=>`<label><span class="team-role team-${k}">${icon(k)}${game.roles[k].label}</span>
          <input type="number" name="${k}" min="0" max="${classic?classicMode:30}" value="${per[k]}" required></label>`).join('')}
      </div>
      <p class="rule-warning" role="alert"></p>
      <details ${expanded?'open':''}>
        <summary>每团必备职业<span class="rule-classes"></span></summary>
        <div class="team-class-grid">${keys.map(k=>`<label><img src="/assets/specs/${game.classes[k].icon}" alt="">
          <span>${game.classes[k].name}</span><input name="${k}" type="number" min="0" max="${classic?classicMode:30}"
          value="${mandatory.filter(c=>c===k).length}" required></label>`).join('')}</div>
        <p class="muted">填写每个职业的最低人数，0 表示不限。</p>
        <div class="rule-choice-bar">
          <button type="button" data-add-choice>${icon('plus')}添加任选组</button>
          <span class="muted">例如圣骑士或萨满祭司，合计至少 1 人</span>
        </div>
        <div class="rule-alternatives"></div>
        <p class="muted rule-note">每位团员只计入一项职业需求，同时占用对应的职责名额。</p>
      </details>`;
    for(const rule of plan?.options??classCounts(mandatory.filter(Array.isArray)))addChoice(rule);
    container.querySelector('[data-add-choice]').onclick=()=>{
      const row=addChoice();
      display();
      row.scrollIntoView({block:'center'});
      row.querySelector('[type=checkbox]').focus({preventScroll:true});
    };
    display();
  }
  function variantInput(){
    if(edition()==='classic'){
      variant.innerHTML=`团型<select name="mode">${[10,20].map(n=>`<option value="${n}" ${n===classicMode?'selected':''}>${n} 人团</option>`).join('')}</select>`;
      field('mode').onchange=()=>{
        remember();
        classicMode=number('mode');
        render();
      };
    }else if(field('edition')){
      variant.innerHTML=`难度<select name="difficulty">${Object.entries(difficulties).map(([k,v])=>
        `<option value="${k}" ${event?.difficulty===k?'selected':''}>${v}</option>`).join('')}</select>`;
    }else{
      variant.innerHTML=`活动难度<strong>${raidType(event)}</strong>`;
    }
  }
  if(field('edition')){
    let difficulty=event?.difficulty||'normal';
    field('edition').onchange=()=>{
      remember();
      if(field('difficulty'))difficulty=field('difficulty').value;
      variantInput();
      if(field('difficulty'))field('difficulty').value=difficulty;
      render();
    };
  }
  variantInput();
  render();
  container.oninput=display;
  return function readRules(){
    const {error,options}=display();
    const incomplete=options.find(option=>option.entry.length<2);
    if(incomplete){
      container.querySelector('details').open=true;
      incomplete.row.scrollIntoView({block:'center'});
      incomplete.row.querySelector('input[type=checkbox]:not(:checked)').focus({preventScroll:true});
      ruleError='每个任选组至少选两种职业，不需要时可删除该组。';
      throw new Error(ruleError);
    }
    if(error){
      ruleError=error;
      container.querySelector('.rule-warning').scrollIntoView({block:'center'});
      throw new Error(error);
    }
    return {
      ...(edition()==='classic'?{mode:classicMode}:{}),
      groupCount:number('count'),requirements:readRequirements(options)
    };
  };
}
