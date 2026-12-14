const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const escapeHtml = (value) => String(value ?? "").replace(/[&<>'"]/g, (char) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;",
}[char]));

const TOKEN_KEY = "raidSignupTokens";
const ADMIN_KEY = "raidSignupAdminSecret";

let gameData = null;
let documentState = null;
let viewMonth = startOfMonth(new Date());
let editingSignupId = null;
let focusSignupDay = null;
let monthSynced = false;

function startOfMonth(value) {
  return new Date(value.getFullYear(), value.getMonth(), 1);
}

function isoDate(value) {
  return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}-${String(value.getDate()).padStart(2, "0")}`;
}

function parseMonth(monthText) {
  const [year, month] = String(monthText || "").split("-").map(Number);
  return startOfMonth(new Date(year, (month || 1) - 1, 1));
}

function isAdmin() {
  return Boolean(adminSecret());
}

function readTokens() {
  try {
    return JSON.parse(localStorage.getItem(TOKEN_KEY) || "{}");
  } catch {
    return {};
  }
}

function saveToken(signupId, token) {
  const tokens = readTokens();
  tokens[signupId] = token;
  localStorage.setItem(TOKEN_KEY, JSON.stringify(tokens));
}

function adminSecret() {
  return sessionStorage.getItem(ADMIN_KEY) || "";
}

function setAdminSecret(secret) {
  if (secret) sessionStorage.setItem(ADMIN_KEY, secret);
  else sessionStorage.removeItem(ADMIN_KEY);
  refreshAdminChrome();
}

async function api(url, options = {}) {
  const headers = { "Content-Type": "application/json", ...(options.headers || {}) };
  if (options.admin) headers["X-Admin-Secret"] = adminSecret();
  if (options.signupToken) headers["X-Signup-Token"] = options.signupToken;
  const response = await fetch(url, { ...options, headers });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(payload.error || `请求失败（${response.status}）`), payload);
  return payload;
}

function toast(message, error = false) {
  const node = $("#toast");
  node.textContent = message;
  node.classList.toggle("error", error);
  node.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { node.hidden = true; }, 4200);
}

function classMeta(classKey) {
  return gameData?.classes?.[classKey] || { name: classKey || "未设置", color: "#e7edf5", icon: "" };
}

function iconUrl(classKey) {
  const icon = classMeta(classKey).icon;
  return icon ? `/assets/specs/${icon}` : "";
}

function editionLabel(edition) {
  return gameData?.editions?.[edition]?.label || edition;
}

function roleLabel(role) {
  return gameData?.roles?.[role]?.label || role;
}

function attendanceLabel(status) {
  return gameData?.attendance?.[status]?.label || status;
}

function campaign() {
  return documentState?.campaign || {};
}

function signups() {
  return campaign().signups || [];
}

function activityDays() {
  return campaign().activityDays || [];
}

function activityByDate(date) {
  return activityDays().find((row) => row.date === date);
}

function refreshAdminChrome() {
  const loggedIn = isAdmin();
  $("#adminBadge").hidden = !loggedIn;
  $("#openAdmin").hidden = loggedIn;
  $("#logoutAdmin").hidden = !loggedIn;
  $("#openGroupTools").hidden = !loggedIn;
  $("#calendarHint").textContent = loggedIn
    ? "已登录管理员：点击空白日期即可新建活动，点已有活动可编辑。"
    : "成员可直接报名编辑；管理员登录后点击日历日期新建活动。";
  document.body.classList.toggle("admin-mode", loggedIn);
}

function renderClassOptions(edition) {
  const keys = gameData?.editions?.[edition]?.classKeys || [];
  const select = $("#classSelect");
  select.innerHTML = keys.map((key) => {
    const meta = classMeta(key);
    return `<option value="${escapeHtml(key)}" style="color:${meta.color}">${escapeHtml(meta.name)}</option>`;
  }).join("");
}

function renderEditionOptions() {
  const select = $("#editionSelect");
  select.innerHTML = Object.entries(gameData?.editions || {}).map(([key, row]) => (
    `<option value="${escapeHtml(key)}">${escapeHtml(row.label)}</option>`
  )).join("");
  select.onchange = () => renderClassOptions(select.value);
}

function renderMonthGrid() {
  const monthText = isoDate(viewMonth).slice(0, 7);
  $("#monthLabel").textContent = `${viewMonth.getFullYear()} 年 ${viewMonth.getMonth() + 1} 月`;
  const firstWeekday = (viewMonth.getDay() + 6) % 7;
  const daysInMonth = new Date(viewMonth.getFullYear(), viewMonth.getMonth() + 1, 0).getDate();
  const raidDates = new Map(activityDays().map((row) => [row.date, row]));
  const html = [];
  for (let i = 0; i < firstWeekday; i += 1) html.push('<div class="day-cell muted"></div>');
  for (let day = 1; day <= daysInMonth; day += 1) {
    const date = `${monthText}-${String(day).padStart(2, "0")}`;
    const meta = raidDates.get(date);
    const clickable = isAdmin() || Boolean(meta);
    html.push(`<button type="button" class="day-cell ${meta ? "raid" : ""} ${clickable ? "clickable" : ""}"
      data-date="${escapeHtml(date)}" ${clickable ? "" : "disabled"}>
      <div class="day-num">${day}</div>
      ${meta
        ? `<div class="day-tag">${escapeHtml(meta.title || "活动")}<br><span>${escapeHtml(meta.startTime || "")}</span></div>`
        : (isAdmin() ? '<div class="day-tag add-hint">+ 新建</div>' : "")}
    </button>`);
  }
  while ((html.length % 7) !== 0) html.push('<div class="day-cell muted"></div>');
  $("#monthGrid").innerHTML = html.join("");
  $$("#monthGrid .day-cell.clickable").forEach((node) => {
    node.addEventListener("click", () => handleDayClick(node.dataset.date));
  });
}

function handleDayClick(date) {
  const activity = activityByDate(date);
  if (isAdmin()) {
    openActivityDialog(date, activity || null);
    return;
  }
  if (activity) {
    openSignupDialog(null, date);
    return;
  }
  toast("请管理员登录后创建活动。", true);
}

function statusDot(status) {
  const tone = gameData?.attendance?.[status]?.tone || "muted";
  return `<span class="status-dot ${tone}" aria-hidden="true"></span>`;
}

function nameplateHtml(signup, dayMeta) {
  const meta = classMeta(signup.classKey);
  const day = dayMeta?.date;
  const status = day ? (signup.days?.[day]?.status || "unknown") : "unknown";
  return `<article class="nameplate" draggable="${isAdmin() ? "true" : "false"}"
    data-signup-id="${escapeHtml(signup.id)}"
    data-day="${escapeHtml(day || "")}"
    style="--class-color:${meta.color}">
    <img src="${escapeHtml(iconUrl(signup.classKey))}" alt="" loading="lazy">
    <div>
      <strong>${escapeHtml(signup.name)}</strong>
      <small>${escapeHtml(editionLabel(signup.edition))} · ${statusDot(status)}${escapeHtml(attendanceLabel(status))}</small>
    </div>
    <span class="role-pill ${escapeHtml(signup.role)}">${escapeHtml(roleLabel(signup.role))}</span>
  </article>`;
}

function renderActivityList() {
  $("#campaignTitle").textContent = "活动列表";
  $("#pageTitle").textContent = campaign().title || "团本活动签到";
  const rows = activityDays();
  $("#activityList").innerHTML = rows.length
    ? rows.map((row) => `<button type="button" class="activity-card clickable" data-date="${escapeHtml(row.date)}">
      <time>${escapeHtml(row.date)} ${escapeHtml(row.startTime || "")}</time>
      <strong>${escapeHtml(row.title || "团本活动")}</strong>
      <p class="muted">${escapeHtml(row.notes || (isAdmin() ? "点击编辑" : "点击报名"))}</p>
    </button>`).join("")
    : `<p class="muted">${isAdmin() ? "点击上方日历空白日期即可新建活动。" : "还没有活动，请等管理员创建后再报名。"}</p>`;
  $$("#activityList .activity-card").forEach((node) => {
    node.addEventListener("click", () => handleDayClick(node.dataset.date));
  });
}

function renderDayColumns() {
  const days = activityDays();
  const rows = signups();
  const stats = { yes: 0, late: 0, no: 0 };
  rows.forEach((signup) => {
    days.forEach((day) => {
      const status = signup.days?.[day.date]?.status;
      if (status && stats[status] !== undefined) stats[status] += 1;
    });
  });
  $("#rosterStats").innerHTML = [
    `<span>能来 ${stats.yes}</span>`,
    `<span>迟到 ${stats.late}</span>`,
    `<span>请假 ${stats.no}</span>`,
    `<span>报名 ${rows.length}</span>`,
  ].join("");
  $("#dayColumns").innerHTML = days.length
    ? days.map((day) => {
      const plates = rows
        .filter((signup) => ["yes", "late"].includes(signup.days?.[day.date]?.status))
        .map((signup) => nameplateHtml(signup, day))
        .join("");
      return `<section class="day-column" data-day="${escapeHtml(day.date)}">
        <h3>${escapeHtml(day.date)} ${escapeHtml(day.title || "")}</h3>
        <button type="button" class="btn ghost mini-signup" data-date="${escapeHtml(day.date)}">在这天报名</button>
        <div class="plate-stack">${plates || '<p class="muted">暂无人挂牌</p>'}</div>
      </section>`;
    }).join("")
    : '<p class="muted">有活动日后，报名会挂在对应日期下面。</p>';
  $$(".mini-signup").forEach((node) => {
    node.addEventListener("click", () => openSignupDialog(null, node.dataset.date));
  });
  bindNameplateClicks();
}

function renderGroups() {
  const grouping = campaign().grouping || {};
  const groups = grouping.groups || [];
  const hasGroups = groups.length > 0;
  $("#groupPanel").hidden = !hasGroups && !isAdmin();
  if (!hasGroups) {
    $("#groupBoard").innerHTML = isAdmin() ? '<p class="muted">在「分团」里设置参数后点自动分团。</p>' : "";
    $("#groupDeficits").innerHTML = "";
    return;
  }
  $("#groupBoard").innerHTML = groups.map((group) => {
    const assignments = (group.assignments || []).map((slot) => {
      const signup = signups().find((row) => row.id === slot.signupId) || slot;
      return `<div class="group-slot" data-group-id="${escapeHtml(group.id)}">${nameplateHtml({
        id: slot.signupId,
        name: signup.name || slot.name,
        classKey: signup.classKey || slot.classKey,
        role: slot.role,
        edition: signup.edition || "retail",
        days: signup.days || {},
      })}</div>`;
    }).join("");
    return `<section class="group-card" data-group-id="${escapeHtml(group.id)}">
      <h3>${escapeHtml(group.name)}</h3>
      <div class="group-slots" data-drop-group="${escapeHtml(group.id)}">${assignments || '<div class="group-slot muted">空位</div>'}</div>
    </section>`;
  }).join("");
  const deficits = grouping.deficits || [];
  $("#groupDeficits").innerHTML = deficits.length
    ? deficits.map((row) => `<div class="deficit-card">
      <strong>${escapeHtml(row.groupName)} 缺口</strong><br>
      职责：${escapeHtml(JSON.stringify(row.openRoles || {}))}；
      职业：${escapeHtml((row.missingClasses || []).join("、")) || "无"}
    </div>`).join("")
    : "";
  if (isAdmin()) bindDragAndDrop();
}

function refreshMineButton() {
  const ids = Object.keys(readTokens());
  const button = $("#openMine");
  button.hidden = ids.length === 0;
  if (ids.length) {
    button.textContent = ids.length === 1 ? "我的报名" : `我的报名（${ids.length}）`;
    button.onclick = () => openSignupDialog(ids[0]);
  }
}

function renderAll() {
  if (!monthSynced && campaign().month) {
    viewMonth = parseMonth(campaign().month);
    monthSynced = true;
  }
  refreshAdminChrome();
  refreshMineButton();
  renderMonthGrid();
  renderActivityList();
  renderDayColumns();
  renderGroups();
  hydrateGroupForm();
}

async function refreshDocument() {
  documentState = await api("/api/document");
  renderAll();
}

function bindNameplateClicks() {
  $$(".nameplate").forEach((node) => {
    node.addEventListener("click", () => openSignupDialog(node.dataset.signupId));
  });
}

function openSignupDialog(signupId = null, preferDate = null) {
  editingSignupId = signupId;
  focusSignupDay = preferDate;
  const form = $("#signupForm");
  form.reset();
  const edition = documentState?.settings?.defaultEdition || "retail";
  $("#editionSelect").value = edition;
  renderClassOptions(edition);
  renderDayPickList(preferDate);
  $("#deleteSignup").hidden = !signupId;
  if (signupId) {
    const row = signups().find((item) => item.id === signupId);
    if (row) {
      form.name.value = row.name;
      form.edition.value = row.edition || edition;
      renderClassOptions(form.edition.value);
      form.classKey.value = row.classKey;
      form.role.value = row.role;
      applyDayPickValues(row.days || {});
    }
  } else if (preferDate) {
    applyDayPickValues({ [preferDate]: { status: "yes" } });
  }
  $("#signupDialog").showModal();
}

function openActivityDialog(date, existing) {
  if (!isAdmin()) {
    $("#loginDialog").showModal();
    return;
  }
  $("#activityDate").value = date;
  $("#activityDateLabel").textContent = `日期：${date}`;
  $("#activityDialogTitle").textContent = existing ? "编辑活动" : "新建活动";
  $("#activityTitle").value = existing?.title || "团本活动";
  $("#activityTime").value = existing?.startTime || "19:30";
  $("#activityNotes").value = existing?.notes || "";
  $("#deleteActivity").hidden = !existing;
  $("#activityDialog").showModal();
  $("#activityTitle").focus();
  $("#activityTitle").select();
}

function renderDayPickList(preferDate = null) {
  const host = $("#dayPickList");
  const days = activityDays();
  host.innerHTML = days.length
    ? days.map((day) => `<div class="day-pick-row ${preferDate === day.date ? "focus" : ""}" data-date="${escapeHtml(day.date)}">
      <span>${escapeHtml(day.date)} ${escapeHtml(day.title || "")}</span>
      <select data-status>
        <option value="yes">能来</option>
        <option value="late">迟到</option>
        <option value="no">请假</option>
        <option value="unknown">未确定</option>
      </select>
    </div>`).join("")
    : '<p class="muted">还没有活动日，请等管理员创建。</p>';
}

function applyDayPickValues(days) {
  $$(".day-pick-row").forEach((row) => {
    const status = days[row.dataset.date]?.status || "unknown";
    row.querySelector("[data-status]").value = status;
  });
}

function collectDayPicks() {
  const days = {};
  $$(".day-pick-row").forEach((row) => {
    days[row.dataset.date] = { status: row.querySelector("[data-status]").value, note: "" };
  });
  return days;
}

function hydrateGroupForm() {
  const grouping = campaign().grouping || {};
  const req = grouping.requirements || {};
  const per = req.perGroup || {};
  $("#adminMode").value = String(grouping.mode || 10);
  $("#adminGroupCount").value = grouping.groupCount || 2;
  $("input[name='tank']").value = per.tank ?? 2;
  $("input[name='healer']").value = per.healer ?? 2;
  $("input[name='dps']").value = per.dps ?? 6;
  $("#adminMandatory").value = (req.mandatoryClasses || []).join(",");
}

async function saveActivityFromDialog() {
  const payload = {
    date: $("#activityDate").value,
    title: $("#activityTitle").value.trim() || "团本活动",
    startTime: $("#activityTime").value.trim() || "19:30",
    notes: $("#activityNotes").value.trim(),
  };
  documentState = await api("/api/admin/activity-day", {
    method: "POST",
    body: JSON.stringify(payload),
    admin: true,
  });
  $("#activityDialog").close();
  toast("活动已保存。");
  renderAll();
}

async function deleteCurrentActivity() {
  const date = $("#activityDate").value;
  if (!date) return;
  documentState = await api(`/api/admin/activity-day/${encodeURIComponent(date)}`, {
    method: "DELETE",
    admin: true,
  });
  $("#activityDialog").close();
  toast("活动已删除。");
  renderAll();
}

async function saveGrouping() {
  const payload = {
    grouping: {
      mode: Number($("#adminMode").value),
      groupCount: Number($("#adminGroupCount").value),
      requirements: {
        perGroup: {
          tank: Number($("input[name='tank']").value),
          healer: Number($("input[name='healer']").value),
          dps: Number($("input[name='dps']").value),
        },
        mandatoryClasses: $("#adminMandatory").value.split(",").map((item) => item.trim()).filter(Boolean),
      },
      groups: campaign().grouping?.groups || [],
      unassigned: campaign().grouping?.unassigned || [],
      deficits: campaign().grouping?.deficits || [],
    },
  };
  documentState = await api("/api/admin/campaign", {
    method: "PUT",
    body: JSON.stringify(payload),
    admin: true,
  });
  toast("分团参数已保存。");
  renderAll();
}

async function runAutoGroup() {
  documentState = await api("/api/admin/auto-group", { method: "POST", body: "{}", admin: true });
  toast("已根据报名自动分团。");
  $("#groupDialog").close();
  renderAll();
}

function bindDragAndDrop() {
  let draggedId = null;
  $$(".nameplate[draggable='true']").forEach((node) => {
    node.addEventListener("dragstart", () => { draggedId = node.dataset.signupId; });
  });
  $$("[data-drop-group]").forEach((zone) => {
    zone.addEventListener("dragover", (event) => event.preventDefault());
    zone.addEventListener("drop", async (event) => {
      event.preventDefault();
      if (!draggedId) return;
      const grouping = structuredClone(campaign().grouping || {});
      const groups = grouping.groups || [];
      groups.forEach((group) => {
        group.assignments = (group.assignments || []).filter((slot) => slot.signupId !== draggedId);
      });
      const target = groups.find((group) => group.id === zone.dataset.dropGroup);
      const signup = signups().find((row) => row.id === draggedId);
      if (target && signup) {
        target.assignments = target.assignments || [];
        target.assignments.push({
          signupId: signup.id,
          role: signup.role,
          name: signup.name,
          classKey: signup.classKey,
        });
      }
      grouping.groups = groups;
      documentState = await api("/api/admin/campaign", {
        method: "PUT",
        body: JSON.stringify({ grouping }),
        admin: true,
      });
      toast("分团已手动调整并保存。");
      renderAll();
    });
  });
}

async function bootstrap() {
  const [data, bootstrapInfo] = await Promise.all([
    fetch("/api/game-data").then((response) => response.json()),
    api("/api/bootstrap").catch(() => ({})),
  ]);
  gameData = data;
  renderEditionOptions();
  renderClassOptions("retail");
  refreshAdminChrome();
  if (bootstrapInfo.adminSecretPlainOnce) {
    toast(`首次管理员密钥：${bootstrapInfo.adminSecretPlainOnce}`);
  }
  await refreshDocument();
}

$("#prevMonth").addEventListener("click", () => {
  viewMonth = new Date(viewMonth.getFullYear(), viewMonth.getMonth() - 1, 1);
  renderMonthGrid();
});
$("#nextMonth").addEventListener("click", () => {
  viewMonth = new Date(viewMonth.getFullYear(), viewMonth.getMonth() + 1, 1);
  renderMonthGrid();
});
$("#openSignup").addEventListener("click", () => openSignupDialog());
$("#openAdmin").addEventListener("click", () => $("#loginDialog").showModal());
$("#logoutAdmin").addEventListener("click", () => {
  setAdminSecret("");
  toast("已退出管理员。");
  renderAll();
});
$("#openGroupTools").addEventListener("click", () => {
  hydrateGroupForm();
  $("#groupDialog").showModal();
});
$$("[data-close]").forEach((node) => node.addEventListener("click", () => node.closest("dialog")?.close()));

$("#loginForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const secret = event.currentTarget.secret.value.trim();
  try {
    await api("/api/admin/login", {
      method: "POST",
      body: JSON.stringify({ secret }),
      headers: { "X-Admin-Secret": secret },
    });
    setAdminSecret(secret);
    $("#loginDialog").close();
    toast("管理员已登录。点击日历空白格即可新建活动。");
    renderAll();
  } catch (error) {
    toast(error.message, true);
  }
});

$("#activityForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    await saveActivityFromDialog();
  } catch (error) {
    toast(error.message, true);
  }
});
$("#deleteActivity").addEventListener("click", () => deleteCurrentActivity().catch((error) => toast(error.message, true)));
$("#saveGrouping").addEventListener("click", () => saveGrouping().catch((error) => toast(error.message, true)));
$("#runAutoGroup").addEventListener("click", () => runAutoGroup().catch((error) => toast(error.message, true)));

$("#signupForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const payload = {
    id: editingSignupId || undefined,
    token: editingSignupId ? readTokens()[editingSignupId] : undefined,
    name: form.name.value.trim(),
    edition: form.edition.value,
    classKey: form.classKey.value,
    role: form.role.value,
    days: collectDayPicks(),
  };
  try {
    const result = await api("/api/signups", {
      method: "POST",
      body: JSON.stringify(payload),
      signupToken: payload.token,
    });
    saveToken(result.signup.id, result.signup.token);
    toast(editingSignupId ? "报名已更新。" : "报名成功，可随时回来修改。");
    $("#signupDialog").close();
    await refreshDocument();
  } catch (error) {
    toast(error.message, true);
  }
});

$("#deleteSignup").addEventListener("click", async () => {
  if (!editingSignupId) return;
  const token = readTokens()[editingSignupId];
  try {
    await api(`/api/signups/${encodeURIComponent(editingSignupId)}?token=${encodeURIComponent(token || "")}`, {
      method: "DELETE",
      signupToken: token,
    });
    const tokens = readTokens();
    delete tokens[editingSignupId];
    localStorage.setItem(TOKEN_KEY, JSON.stringify(tokens));
    $("#signupDialog").close();
    toast("已删除报名。");
    await refreshDocument();
  } catch (error) {
    toast(error.message, true);
  }
});

bootstrap().catch((error) => toast(error.message, true));