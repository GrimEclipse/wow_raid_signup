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
  select.addEventListener("change", () => renderClassOptions(select.value));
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
    html.push(`<div class="day-cell ${meta ? "raid" : ""}">
      <div class="day-num">${day}</div>
      ${meta ? `<div class="day-tag">${escapeHtml(meta.title || meta.startTime || "活动日")}</div>` : ""}
    </div>`);
  }
  while ((html.length % 7) !== 0) html.push('<div class="day-cell muted"></div>');
  $("#monthGrid").innerHTML = html.join("");
}

function statusDot(status) {
  const tone = gameData?.attendance?.[status]?.tone || "muted";
  return `<span class="status-dot ${tone}" aria-hidden="true"></span>`;
}

function nameplateHtml(signup, dayMeta) {
  const meta = classMeta(signup.classKey);
  const day = dayMeta?.date;
  const status = day ? (signup.days?.[day]?.status || "unknown") : "unknown";
  return `<article class="nameplate" draggable="${adminSecret() ? "true" : "false"}"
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
  $("#campaignTitle").textContent = campaign().title || "本周活动";
  $("#pageTitle").textContent = campaign().title || "团本活动签到";
  const rows = activityDays();
  $("#activityList").innerHTML = rows.length
    ? rows.map((row) => `<article class="activity-card">
      <time>${escapeHtml(row.date)} ${escapeHtml(row.startTime || "")}</time>
      <strong>${escapeHtml(row.title || "团本活动")}</strong>
      <p class="muted">${escapeHtml(row.notes || "")}</p>
    </article>`).join("")
    : '<p class="muted">管理员尚未配置活动日。可先打开「管理员」添加周四/周五/周六等活动时间。</p>';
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
        <div class="plate-stack">${plates || '<p class="muted">暂无人挂牌</p>'}</div>
      </section>`;
    }).join("")
    : '<p class="muted">配置活动日后，成员报名会自动出现在对应日期下方。</p>';
  bindNameplateClicks();
}

function renderGroups() {
  const grouping = campaign().grouping || {};
  const groups = grouping.groups || [];
  const hasGroups = groups.length > 0;
  $("#groupPanel").hidden = !hasGroups && !adminSecret();
  if (!hasGroups) {
    $("#groupBoard").innerHTML = "";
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
  if (adminSecret()) bindDragAndDrop();
}

function refreshMineButton() {
  const ids = Object.keys(readTokens());
  const button = $("#openMine");
  button.hidden = ids.length === 0;
  if (ids.length === 1) {
    button.textContent = "我的报名";
    button.onclick = () => openSignupDialog(ids[0]);
  } else if (ids.length > 1) {
    button.textContent = `我的报名（${ids.length}）`;
    button.onclick = () => openSignupDialog(ids[0]);
  }
}

function renderAll() {
  if (campaign().month) viewMonth = parseMonth(campaign().month);
  refreshMineButton();
  renderMonthGrid();
  renderActivityList();
  renderDayColumns();
  renderGroups();
  hydrateAdminForm();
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

function openSignupDialog(signupId = null) {
  editingSignupId = signupId;
  const form = $("#signupForm");
  form.reset();
  const edition = documentState?.settings?.defaultEdition || "retail";
  $("#editionSelect").value = edition;
  renderClassOptions(edition);
  renderDayPickList();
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
  }
  $("#signupDialog").showModal();
}

function renderDayPickList() {
  const host = $("#dayPickList");
  const days = activityDays();
  host.innerHTML = days.length
    ? days.map((day) => `<div class="day-pick-row" data-date="${escapeHtml(day.date)}">
      <span>${escapeHtml(day.date)} ${escapeHtml(day.title || "")}</span>
      <select data-status>
        <option value="yes">能来</option>
        <option value="late">迟到</option>
        <option value="no">请假</option>
        <option value="unknown">未确定</option>
      </select>
    </div>`).join("")
    : '<p class="muted">请等管理员添加活动日。</p>';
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

function hydrateAdminForm() {
  const grouping = campaign().grouping || {};
  const req = grouping.requirements || {};
  const per = req.perGroup || {};
  $("#adminTitle").value = campaign().title || "";
  $("#adminMonth").value = campaign().month || isoDate(viewMonth).slice(0, 7);
  $("#adminMode").value = String(grouping.mode || 10);
  $("#adminGroupCount").value = grouping.groupCount || 2;
  $("input[name='tank']").value = per.tank ?? 2;
  $("input[name='healer']").value = per.healer ?? 2;
  $("input[name='dps']").value = per.dps ?? 6;
  $("#adminMandatory").value = (req.mandatoryClasses || []).join(",");
  renderAdminDayRows();
  const secretInput = $("input[name='adminSecret']");
  if (adminSecret()) secretInput.value = adminSecret();
}

function renderAdminDayRows() {
  const host = $("#adminDayRows");
  const rows = activityDays();
  host.innerHTML = (rows.length ? rows : [{ date: "", title: "", startTime: "", notes: "" }]).map((row) => `
    <div class="admin-day-row">
      <input data-field="date" type="date" value="${escapeHtml(row.date)}">
      <input data-field="title" placeholder="活动标题" value="${escapeHtml(row.title || "")}">
      <input data-field="startTime" placeholder="19:30" value="${escapeHtml(row.startTime || "")}">
      <button class="btn ghost" type="button" data-remove-day>删</button>
    </div>`).join("");
  host.querySelectorAll("[data-remove-day]").forEach((button) => {
    button.addEventListener("click", () => {
      button.closest(".admin-day-row")?.remove();
      if (!host.querySelector(".admin-day-row")) renderAdminDayRows();
    });
  });
}

function collectAdminDays() {
  return $$("#adminDayRows .admin-day-row").map((row) => ({
    date: row.querySelector('[data-field="date"]').value,
    title: row.querySelector('[data-field="title"]').value.trim(),
    startTime: row.querySelector('[data-field="startTime"]').value.trim(),
    notes: "",
  })).filter((row) => row.date);
}

async function saveCampaignFromAdmin() {
  const secret = $("input[name='adminSecret']").value.trim();
  if (!secret) return toast("请填写管理员密钥。", true);
  sessionStorage.setItem(ADMIN_KEY, secret);
  const payload = {
    title: $("#adminTitle").value.trim(),
    month: $("#adminMonth").value.trim(),
    activityDays: collectAdminDays(),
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
  documentState = await api("/api/admin/campaign", { method: "PUT", body: JSON.stringify(payload), admin: true });
  toast("活动配置已保存。");
  renderAll();
}

async function runAutoGroup() {
  const secret = $("input[name='adminSecret']").value.trim();
  if (!secret) return toast("请先填写管理员密钥。", true);
  sessionStorage.setItem(ADMIN_KEY, secret);
  documentState = await api("/api/admin/auto-group", { method: "POST", body: "{}", admin: true });
  toast("已根据报名自动分团。");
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
  renderClassOptions(campaign()?.defaultEdition || "retail");
  if (bootstrapInfo.adminSecretPlainOnce) {
    toast(`首次管理员密钥：${bootstrapInfo.adminSecretPlainOnce}（请保存到环境变量 SIGNUP_ADMIN_SECRET）`);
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
$("#openAdmin").addEventListener("click", () => {
  hydrateAdminForm();
  $("#adminDialog").showModal();
});
$$("[data-close]").forEach((node) => node.addEventListener("click", () => node.closest("dialog")?.close()));
$("#addAdminDay").addEventListener("click", () => {
  $("#adminDayRows").insertAdjacentHTML("beforeend", `<div class="admin-day-row">
    <input data-field="date" type="date">
    <input data-field="title" placeholder="活动标题">
    <input data-field="startTime" placeholder="19:30">
    <button class="btn ghost" type="button" data-remove-day>删</button>
  </div>`);
  $("#adminDayRows [data-remove-day]").forEach((button) => {
    button.onclick = () => button.closest(".admin-day-row")?.remove();
  });
});
$("#saveCampaign").addEventListener("click", () => saveCampaignFromAdmin().catch((error) => toast(error.message, true)));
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
    toast(editingSignupId ? "报名已更新。" : "报名成功。编辑口令已保存在本机浏览器。");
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