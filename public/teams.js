import {enableTeamDrag} from './team-drag.js';
import {bindRules,roles,raidType,classNames} from './rules.js';

export function renderTeams(root, event, {canManage, game, api, refresh, toast, esc, icon}) {
  const {mode, groupCount, requirements, groups: savedGroups, unassigned} = event.grouping;
  const members = new Map(event.signups.map(row => [row.id, row]));
  const eligible = event.signups.filter(row => ["yes", "late"].includes(row.status));
  const published = savedGroups.length > 0;
  const groups = published ? savedGroups : Array.from({length:groupCount}, (_,i) => ({
    id:'g'+(i+1), name:`第 ${i+1} 团`, assignments:[],
    roleCounts:{tank:0,healer:0,dps:0}, openSlots:requirements.perGroup,
    mandatoryMissing:requirements.mandatoryClasses,
  }));
  const assigned = groups.reduce((sum, team) => sum + team.assignments.length, 0);
  const roleName = key => game.roles[key].label;
  const memberSpec = member => game.editions[event.edition].specs[member.classKey]?.find(spec => spec.key === member.specKey);
  const badge = entry => `<img src="/assets/specs/${entry.icon}" alt="" title="${esc(entry.name)}" draggable="false">`;
  const roleIcon = key => `<span class="team-role team-${key}" title="${roleName(key)}">${icon(key)}${roleName(key)}</span>`;
  const view = document.createElement("div");
  view.className = "team-view";
  root.replaceChildren(view);

  function memberRow({signupId}) {
    const member = members.get(signupId);
    if (!member) return "";
    const cls = Object.hasOwn(game.classes, member.classKey) ? game.classes[member.classKey] : null;
    const spec = cls && memberSpec(member);
    const tag = canManage ? "button" : "div";
    return `<${tag} class="team-member" data-member="${esc(signupId)}"
        ${canManage ? 'type="button" draggable="false" aria-description="点击调整队伍，或拖动更改位置"' : ""}>
      ${cls ? badge(spec || cls) : ""}
      <span class="team-member-info">
        <b style="--class-color:${cls?.color || "#c3d2e5"}">${esc(member.name)}</b>
        <small>${cls?.name || "职业未填"}　${spec?.name || "专精未填"}</small>
        ${member.status === "late" ? `<small class="team-late">迟到　${esc(member.note)}</small>` : ""}
      </span>
      ${roleIcon(member.role)}
      ${canManage ? '<span class="team-grip" aria-hidden="true"></span>' : ""}
    </${tag}>`;
  }

  function teamCard(group, index) {
    const reserve = group.id === "reserve";
    const needs = reserve ? [] : roles.filter(key => group.openSlots[key] > 0)
      .map(key => roleName(key) + " × " + group.openSlots[key]);
    if (!reserve && group.mandatoryMissing.length) needs.push(classNames(group.mandatoryMissing, game));
    const available = mode - group.assignments.length;
    return `<section class="team-card${reserve ? " team-reserve" : ""}" data-team="${esc(group.id)}">
      <div class="team-heading">
        <h3>${reserve ? group.name : `第 ${index + 1} 团`}</h3>
        <span><span data-size>${group.assignments.length}</span>${reserve ? " 人" : " / " + mode}</span>
      </div>
      ${reserve ? "" : `<div class="team-counts">${roles.map(key =>
        `<span>${roleIcon(key)} <span><span data-count="${key}">${group.roleCounts[key]}</span>/${requirements.perGroup[key]}</span></span>`).join("")}</div>`}
      <div class="team-stack">${group.assignments.map(memberRow).join("")}</div>
      ${canManage && (reserve || available > 0) ? `<div class="team-target">${reserve ? (published?"拖到这里转为候补":"拖到某团或点击名字分配") : "移入本团，剩余 " + available + " 位"}</div>` : ""}
      ${reserve ? "" : needs.length ? `<div class="team-gap">还缺${needs.join("、")}</div>` :
        `<div class="team-complete">${icon("check")} 配置已满足</div>`}
    </section>`;
  }

  const reserve = {id:"reserve", name:published?"候补席":"待分配",
    assignments:published?unassigned:eligible.map(r=>({signupId:r.id}))};
  const teams = [...groups, reserve];
  const availability = roles.map(key=>{
    const present=eligible.filter(row=>row.role===key).length;
    const need=groupCount*requirements.perGroup[key];
    return `<div class="team-stat">${roleIcon(key)}
      <strong>${present} <small>/ ${need}</small></strong>
      <span class="${present<need?'shortfall':''}">${present<need?'缺 '+(need-present):present>need?'多 '+(present-need):'已齐'}</span>
    </div>`;
  }).join('');
  const mandatory=classNames(requirements.mandatoryClasses,game);
  view.innerHTML=`<div class="team-toolbar">
    <div><strong>${raidType(event)}　${groupCount} 个团队</strong>
      <span class="muted">${published?`已分配 ${assigned} 人，候补 ${unassigned.length} 人`:`可参团 ${eligible.length} 人`}</span>
    </div>
    ${canManage?`<div class="team-buttons">
      <button type="button" data-configure>${icon("settings")}分团需求</button>
      <button type="button" class="primary" data-assign ${eligible.length?'':'disabled'}>${icon('flag')}${assigned?'重新分团':'一键分团'}</button>
    </div>`:''}
  </div>
  <div class="team-plan">
    <div><strong>每团需求</strong><span>${roles.map(key=>roleName(key)+' '+requirements.perGroup[key]).join('　')}</span>
      ${mandatory?`<span>必备职业　${mandatory}</span>`:''}
    </div>
    <div class="team-supply" aria-label="报名人数和总需求">${availability}</div>
  </div>
  ${canManage&&eligible.length?`<p class="team-rule">按报名顺序优先配齐前面的团，迟到计入，请假排除。拖动角色可调整位置，拖到满团成员上可互换。也可点名字调整。</p>`:''}
  ${published || (canManage&&eligible.length)?`<div class="team-board">${groups.map(teamCard).join("")}${canManage||unassigned.length?teamCard(reserve):""}</div>`:
    `<div class="team-empty">${icon("users")}
      <h3>${eligible.length?'等待分团':'暂无可参团成员'}</h3>
      <p class="muted">${canManage?'可先保存每团需求，有人报名后即可一键分团。':'管理员或协作者完成分团后，这里会显示团队名单和候补。'}</p>
    </div>`}`;
  if(!canManage)return;

  let saving = false;
  async function save(path, body, message, dialog, landed) {
    if (saving) return false;
    saving = true;
    view.setAttribute("aria-busy", "true");
    try {
      await api(path, {method: "POST", body});
      if (landed) await landed;
      dialog?.close();
      await refresh();
      if (message) toast(message);
      return true;
    } catch (error) {
      if (dialog?.open) dialog.querySelector(".team-error").textContent = error.message;
      else toast(error.message);
      return false;
    } finally {
      saving = false;
      view.removeAttribute("aria-busy");
    }
  }

  function showForm(title, content, actions) {
    const dialog = document.createElement("dialog");
    dialog.className = "team-dialog";
    dialog.setAttribute("aria-label", title);
    dialog.innerHTML = `<form>
      <div class="team-dialog-head"><h2>${title}</h2><button type="button" data-cancel aria-label="关闭">${icon("close")}</button></div>
      <div class="team-form-body">${content}</div>
      <div class="team-error" role="alert"></div>
      <div class="team-actions"><button type="button" data-cancel>取消</button>${actions}</div>
    </form>`;
    dialog.querySelectorAll("[data-cancel]").forEach(button => button.onclick = () => dialog.close());
    dialog.addEventListener("close", () => dialog.remove(), {once: true});
    view.append(dialog);
    dialog.showModal();
    return dialog;
  }

  function confirmRebuild(){
    return !assigned || confirm("重新分团会按当前需求替换所有手动编排，确定继续？");
  }

  view.querySelector("[data-assign]").onclick=()=>{
    if(confirmRebuild())save("/api/admin/auto-group",{eventId:event.id},"已按保存的需求分团");
  };
  view.querySelector("[data-configure]").onclick=()=>{
    const dialog=showForm("分团需求",`
      <div class="team-form-pair"><label>游戏版本<strong>${game.editions[event.edition].label}</strong></label>
        <label data-variant></label></div>
      <div data-requirements></div>
      <p class="muted">${published?'只保存需求会保留现有位置，超出人数或被撤团的成员转入候补。':'先按每团职业和职责选人，再按报名顺序补足各团。'}</p>`,
      `<button type="submit" value="rules">保存需求</button>
      ${eligible.length?'<button type="submit" class="primary" value="auto">保存并分团</button>':''}`);
    const form=dialog.querySelector("form");
    const readRules=bindRules(form,event,game,icon);
    form.onsubmit=e=>{
      e.preventDefault();
      let rules;
      try{rules=readRules();}
      catch(error){dialog.querySelector('.team-error').textContent=error.message;return;}
      if(e.submitter?.value==="auto"){
        if(confirmRebuild())save("/api/admin/auto-group",{eventId:event.id,...rules},"已保存需求并完成分团",dialog);
      }else{
        save("/api/admin/events",{id:event.id,grouping:rules},"已保存分团需求",dialog);
      }
    };
  };

  // The dialog and the pointer interaction use the same ordered roster.
  const teamOf = id => teams.find(team => team.assignments.some(member => member.signupId === id));
  function move(memberId, targetId, otherId, dialog, index, landed) {
    const source = teamOf(memberId);
    const target = teams.find(team => team.id === targetId);
    if (!source || !target || (otherId && (source === target || teamOf(otherId) !== target))) return false;
    if (source !== target && target !== reserve && target.assignments.length >= mode && !otherId) {
      toast("该团已满，请选择一名成员互换。");
      return false;
    }
    const lists = new Map(teams.map(team => [team, team.assignments.map(row => row.signupId)]));
    const from = lists.get(source), to = lists.get(target);
    from.splice(from.indexOf(memberId), 1, ...(otherId ? [otherId] : []));
    if (otherId) to[to.indexOf(otherId)] = memberId;
    else to.splice(index ?? to.length, 0, memberId);
    const payload = {
      eventId: event.id,
      groups: groups.map(team => ({id:team.id, signupIds:lists.get(team)})),
      reserveIds: lists.get(reserve)
    };
    return save("/api/admin/groups", payload, dialog ? "分团已更新" : "", dialog, landed);
  }

  view.querySelectorAll("[data-member]").forEach(button => {
    const id = button.dataset.member;
    button.onclick = () => {
      if (button.closest(".team-dragging")) return;
      const targets = teams.filter(team => team !== teamOf(id));
      const dialog = showForm("调整队伍", `
        <p>${esc(members.get(id).name)}　<span class="muted">当前在${esc(teamOf(id).name)}</span></p>
        <label>转入<select name="team">${targets.map(team =>
          `<option value="${esc(team.id)}">${esc(team.name)}</option>`).join("")}</select></label>
        <label>互换成员<select name="other"></select></label>`,
        '<button type="submit" class="primary">确认调整</button>');
      const form = dialog.querySelector("form");
      const targetField = form.elements.namedItem("team");
      const otherField = form.elements.namedItem("other");
      targetField.onchange = () => {
        const target = targets.find(team => team.id === targetField.value);
        const full = target !== reserve && target.assignments.length >= mode;
        otherField.required = full;
        otherField.innerHTML = `<option value="">${full ? "该团已满，请选择互换成员" : "直接移入"}</option>` +
          target.assignments.map(({signupId}) => {
            const row = members.get(signupId);
            const spec = memberSpec(row);
            return `<option value="${esc(signupId)}">${esc(row.name)}（${spec ? spec.name + " " : ""}${roleName(row.role)}）</option>`;
          }).join("");
      };
      targetField.onchange();
      form.onsubmit = e => {
        e.preventDefault();
        move(id, targetField.value, otherField.value, dialog);
      };
    };
  });
  const board = view.querySelector(".team-board");
  if (!board) return;
  enableTeamDrag(board, {
    capacity: mode,
    previewCounts(card, ids) {
      card.querySelector("[data-size]").textContent = ids.length;
      for (const counter of card.querySelectorAll("[data-count]")) {
        counter.textContent = ids.filter(id => members.get(id)?.role === counter.dataset.count).length;
      }
    },
    commit: ({id, teamId, otherId, index}, landed) =>
      move(id, teamId, otherId, null, index, landed)
  });
}