const ROBOT_TYPES = [
  { id: "galaxy", name: "银河通用", subtitle: "Galaxy", color: "#6d7ef1", background: "#eef0ff", icon: "orbit" },
  { id: "fourier", name: "傅利叶", subtitle: "Fourier", color: "#35af91", background: "#e8f7f2", icon: "wave" },
  { id: "zhifangyuan", name: "智平方", subtitle: "AI² Robotics", color: "#e39c49", background: "#fff5e7", icon: "cube" },
  { id: "lingyu", name: "灵域智能", subtitle: "Lingyu", color: "#ad72da", background: "#f5edfb", icon: "spark" },
];

const TYPE_ICONS = {
  orbit: '<circle cx="12" cy="12" r="2" fill="currentColor"/><ellipse cx="12" cy="12" rx="9" ry="4.5" stroke="currentColor" stroke-width="1.5"/><ellipse cx="12" cy="12" rx="4.5" ry="9" stroke="currentColor" stroke-width="1.5" transform="rotate(35 12 12)"/><circle cx="19" cy="7" r="1.5" fill="currentColor"/>',
  wave: '<path d="M3 13h3l2.2-7L12 19l3.3-11 2.1 5H21" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/><circle cx="3" cy="13" r="1" fill="currentColor"/>',
  cube: '<path d="m12 3 8 4.5v9L12 21l-8-4.5v-9L12 3Z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path d="m4.5 7.8 7.5 4.4 7.5-4.4M12 12.5V21" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/>',
  spark: '<path d="m12 2 1.8 7.2L21 12l-7.2 1.8L12 21l-1.8-7.2L3 12l7.2-2.8L12 2Z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path d="m19 2 .8 2.2L22 5l-2.2.8L19 8l-.8-2.2L16 5l2.2-.8L19 2Z" fill="currentColor"/>',
};

const CANVAS_BASE_WIDTH = 1400;
const CANVAS_BASE_HEIGHT = 900;
const CANVAS_MARGIN = 500;
const CARD_WIDTH = 190;
const CARD_HEIGHT = 160;
const COORDINATE_VERSION = "2";

const robotTypesElement = document.querySelector("#robot-types");
const typeSummaryElement = document.querySelector("#type-summary");
const canvas = document.querySelector("#canvas");
const canvasWorld = document.querySelector("#canvas-world");
const canvasLayer = document.querySelector("#canvas-layer");
const snapGuides = document.querySelector("#snap-guides");
const emptyState = document.querySelector("#canvas-empty");
const dialog = document.querySelector("#ip-dialog");
const connectionDialog = document.querySelector("#connection-dialog");
const ipForm = document.querySelector("#ip-form");
const robotNumberInput = document.querySelector("#robot-number-input");
const ipInput = document.querySelector("#ip-input");
const usernameInput = document.querySelector("#username-input");
const passwordInput = document.querySelector("#password-input");
const dialogTitle = document.querySelector("#dialog-title");
const dialogError = document.querySelector("#dialog-error");
const refreshButton = document.querySelector("#refresh-button");
const loginScreen = document.querySelector("#login-screen");
const loginForm = document.querySelector("#login-form");
const loginError = document.querySelector("#login-error");
const loginUsername = document.querySelector("#login-username");
const loginPassword = document.querySelector("#login-password");
const appShell = document.querySelector("#app-shell");
const loginDescription = document.querySelector("#login-description");
const loginPlatform = document.querySelector("#login-platform");
const userDialog = document.querySelector("#user-dialog");
const userForm = document.querySelector("#user-form");
const userList = document.querySelector("#user-list");
const userError = document.querySelector("#user-error");
const userUsernameInput = document.querySelector("#user-username");
const userPasswordInput = document.querySelector("#user-password");
const clientPlatform = detectClientPlatform();
const robots = [];
let zoom = 1;
let canvasWidth = 0;
let canvasHeight = 0;
let worldLeft = 0;
let worldTop = 0;
let isDraggingRobot = false;
let editingRobotId = null;
let pendingRobot = null;
let queuedSaves = 0;
let resizeObserver = null;
let saveTail = Promise.resolve();
let sharedSyncTimer = null;
let toastTimer;
let currentRole = "user";
let robotRevision = 0;
let robotSaveBlocked = false;

function detectClientPlatform() {
  const platform = (navigator.userAgentData?.platform || navigator.platform || navigator.userAgent).toLowerCase();
  if (platform.includes("win")) return "windows";
  if (platform.includes("linux")) return "linux";
  if (platform.includes("mac")) return "mac";
  return "other";
}

function configureClientPlatform() {
  if (clientPlatform === "windows") {
    loginPlatform.textContent = "已检测到：Windows";
    loginDescription.textContent = "登录后点击远程按钮即可查看 IP 地址、用户名和密码，无需下载文件。";
  } else if (clientPlatform === "linux") {
    loginPlatform.textContent = "已检测到：Linux（Ubuntu 使用 Remmina）";
    loginDescription.textContent = "登录后将保持当前 Ubuntu Remmina 连接方式。";
  } else {
    loginPlatform.textContent = clientPlatform === "mac" ? "已检测到：macOS" : "无法识别控制电脑系统";
    loginDescription.textContent = "登录后将尝试使用当前电脑已安装并注册的远程桌面客户端。";
  }
  document.querySelector("#dashboard-description").textContent =
    clientPlatform === "windows"
      ? "服务器共享设备清单；点击远程按钮查看连接地址和登录凭据。"
      : `服务器共享设备清单；远程桌面由本机 ${remoteClientName()} 打开。`;
}

connectionDialog.addEventListener("close", () => {
  document.querySelector("#connection-ip").textContent = "";
  document.querySelector("#connection-username").textContent = "";
  document.querySelector("#connection-password").textContent = "";
});

function remoteClientName() {
  return clientPlatform === "windows" ? "Windows 远程桌面" : "Remmina";
}

configureClientPlatform();

async function apiFetch(url, options) {
  const response = await fetch(url, options);
  if (response.status === 401 && url !== "/api/login") {
    showLoginScreen();
  }
  return response;
}

function showLoginScreen() {
  if (sharedSyncTimer) clearInterval(sharedSyncTimer);
  sharedSyncTimer = null;
  appShell.hidden = true;
  loginScreen.hidden = false;
  loginPassword.value = "";
  loginUsername.focus();
}

async function login(username, password) {
  const response = await fetch("/api/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "登录失败");
  loginScreen.hidden = true;
  appShell.hidden = false;
  applyIdentity(result);
  await initializeDashboard();
}

function applyIdentity(identity) {
  currentRole = identity.role;
  const roleLabel = {
    admin: "管理员",
    operator: "操作用户",
    viewer: "只读用户",
  }[currentRole] || "用户";
  document.querySelector("#signed-in-user").textContent =
    `${identity.username} · ${roleLabel}`;
  document.querySelector("#user-management-button").hidden = currentRole !== "admin";
  document.querySelector("#robot-types-section").hidden = currentRole !== "admin";
  refreshButton.hidden = false;
  appShell.classList.toggle("read-only", currentRole !== "admin");
}

loginForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const submitButton = loginForm.querySelector("button[type=submit]");
  submitButton.disabled = true;
  loginError.textContent = "";
  try {
    await login(loginUsername.value.trim(), loginPassword.value);
    loginPassword.value = "";
  } catch (error) {
    appShell.hidden = true;
    loginScreen.hidden = false;
    loginError.textContent = error.message;
  } finally {
    submitButton.disabled = false;
  }
});

document.querySelector("#logout-button").addEventListener("click", async () => {
  try {
    const response = await apiFetch("/api/logout", { method: "POST" });
    if (!response.ok) {
      const result = await response.json();
      throw new Error(result.error || "退出登录失败");
    }
    if (sharedSyncTimer) clearInterval(sharedSyncTimer);
    sharedSyncTimer = null;
    robots.splice(0, robots.length);
    appShell.hidden = true;
    loginScreen.hidden = false;
    loginPassword.value = "";
    currentRole = "user";
    robotRevision = 0;
    robotSaveBlocked = false;
  } catch (error) {
    showToast(error.message);
  }
});

async function loadManagedUsers() {
  const response = await apiFetch("/api/users");
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "无法读取用户列表");
  userList.replaceChildren();
  if (result.users.length === 0) {
    const empty = document.createElement("p");
    empty.className = "user-list-empty";
    empty.textContent = "还没有已添加用户";
    userList.append(empty);
    return;
  }
  result.users.forEach((user) => {
    const row = document.createElement("div");
    row.className = "user-row";
    const name = document.createElement("span");
    name.textContent = user.username;
    const roleSelect = document.createElement("select");
    roleSelect.className = "user-role-select";
    roleSelect.setAttribute("aria-label", `${user.username}的用户类型`);
    [
      ["operator", "操作用户"],
      ["viewer", "只读用户"],
    ].forEach(([value, label]) => {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = label;
      roleSelect.append(option);
    });
    roleSelect.value = user.role;
    const passwordInput = document.createElement("input");
    passwordInput.className = "user-password-change";
    passwordInput.type = "password";
    passwordInput.autocomplete = "new-password";
    passwordInput.minLength = 8;
    passwordInput.maxLength = 1024;
    passwordInput.placeholder = "新密码（留空不修改）";
    passwordInput.setAttribute("aria-label", `${user.username}的新密码`);
    const saveButton = document.createElement("button");
    saveButton.className = "button-secondary";
    saveButton.type = "button";
    saveButton.textContent = "保存";
    saveButton.addEventListener("click", async () => {
      saveButton.disabled = true;
      try {
        const updateResponse = await apiFetch(`/api/users?username=${encodeURIComponent(user.username)}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ role: roleSelect.value, password: passwordInput.value }),
        });
        const updateResult = await updateResponse.json();
        if (!updateResponse.ok) throw new Error(updateResult.error || "无法更新用户");
        userError.textContent = `${user.username} 已更新；该用户需要重新登录。`;
        await loadManagedUsers();
      } catch (error) {
        userError.textContent = error.message;
      } finally {
        saveButton.disabled = false;
      }
    });
    const removeButton = document.createElement("button");
    removeButton.className = "button-secondary";
    removeButton.type = "button";
    removeButton.textContent = "删除";
    removeButton.addEventListener("click", async () => {
      if (!window.confirm(`确定删除用户“${user.username}”吗？该用户将立即失去访问权限。`)) return;
      removeButton.disabled = true;
      try {
        const deleteResponse = await apiFetch(`/api/users?username=${encodeURIComponent(user.username)}`, {
          method: "DELETE",
        });
        if (!deleteResponse.ok) {
          const error = await deleteResponse.json();
          throw new Error(error.error || "无法删除用户");
        }
        await loadManagedUsers();
      } catch (error) {
        showToast(error.message);
        removeButton.disabled = false;
      }
    });
    row.append(name, roleSelect, passwordInput, saveButton, removeButton);
    userList.append(row);
  });
}

document.querySelector("#user-management-button").addEventListener("click", async () => {
  userError.textContent = "";
  userDialog.showModal();
  try {
    await loadManagedUsers();
  } catch (error) {
    userError.textContent = error.message;
  }
});

document.querySelector("#close-user-dialog").addEventListener("click", () => userDialog.close());

userForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  userError.textContent = "";
  const submitButton = userForm.querySelector("button[type=submit]");
  submitButton.disabled = true;
  try {
    const response = await apiFetch("/api/users", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: userUsernameInput.value.trim(),
        password: userPasswordInput.value,
        role: document.querySelector("#new-user-role").value,
      }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "无法创建用户");
    userForm.reset();
    await loadManagedUsers();
  } catch (error) {
    userError.textContent = error.message;
  } finally {
    submitButton.disabled = false;
  }
});

function iconMarkup(type, className = "") {
  return `<span class="${className}" style="color:${type.color};background:${type.background}" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none">${TYPE_ICONS[type.icon]}</svg></span>`;
}

function renderPalette() {
  robotTypesElement.innerHTML = "";
  ROBOT_TYPES.forEach((type) => {
    const card = document.createElement("div");
    card.className = "type-card";
    card.dataset.type = type.id;
    card.setAttribute("role", "button");
    card.setAttribute("tabindex", "0");
    card.setAttribute("aria-label", `添加${type.name}机器人`);
    card.innerHTML = `${iconMarkup(type, "type-icon")}<span class="type-name"><strong>${type.name}</strong><small>${type.subtitle}</small></span><span class="type-add" aria-hidden="true">+</span>`;
    let lastPointerDragAt = 0;
    card.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      const pointerId = event.pointerId;
      const startX = event.clientX;
      const startY = event.clientY;
      let dragging = false;
      let preview = null;
      card.setPointerCapture(pointerId);

      const move = (moveEvent) => {
        if (!dragging && Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY) > 8) {
          dragging = true;
          card.classList.add("dragging");
          preview = card.cloneNode(true);
          preview.classList.add("type-card-drag-preview");
          preview.style.width = `${card.getBoundingClientRect().width}px`;
          document.body.append(preview);
          canvas.classList.add("drag-over");
        }
        if (!dragging || !preview) return;
        moveEvent.preventDefault();
        preview.style.left = `${moveEvent.clientX + 12}px`;
        preview.style.top = `${moveEvent.clientY + 12}px`;
      };
      const finish = (finishEvent) => {
        card.removeEventListener("pointermove", move);
        card.removeEventListener("pointerup", finish);
        card.removeEventListener("pointercancel", cancel);
        card.classList.remove("dragging");
        canvas.classList.remove("drag-over");
        preview?.remove();
        if (!dragging) return;
        lastPointerDragAt = Date.now();
        const bounds = canvas.getBoundingClientRect();
        if (
          finishEvent.type === "pointerup" &&
          finishEvent.clientX >= bounds.left &&
          finishEvent.clientX <= bounds.right &&
          finishEvent.clientY >= bounds.top &&
          finishEvent.clientY <= bounds.bottom
        ) {
          addRobot(
            type.id,
            (finishEvent.clientX - bounds.left + canvas.scrollLeft) / zoom + worldLeft,
            (finishEvent.clientY - bounds.top + canvas.scrollTop) / zoom + worldTop,
          );
        }
      };
      const cancel = (cancelEvent) => finish(cancelEvent);
      card.addEventListener("pointermove", move);
      card.addEventListener("pointerup", finish);
      card.addEventListener("pointercancel", cancel);
    });
    card.addEventListener("click", () => {
      if (Date.now() - lastPointerDragAt < 500) return;
      addRobotAtViewportCenter(type.id);
    });
    card.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        addRobotAtViewportCenter(type.id);
      }
    });
    robotTypesElement.append(card);
  });
}

function saveRobots() {
  const savedRobots = robots.map(({ id, type, robotNumber, ip, x, y }) => ({
    id, type, robotNumber: robotNumber || "", ip, x, y,
  }));
  queuedSaves += 1;
  const save = async () => {
    if (robotSaveBlocked) throw new Error("设备清单保存已暂停，请刷新页面并核对服务器数据");
    const response = await apiFetch("/api/robots", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ robots: savedRobots, expectedRevision: robotRevision }),
    });
    if (!response.ok) {
      const result = await response.json();
      if (response.status === 409 || response.status === 428) {
        robotSaveBlocked = true;
        if (sharedSyncTimer) clearInterval(sharedSyncTimer);
        sharedSyncTimer = null;
        showToast(result.error || "设备清单已变化，为避免覆盖数据，本次保存已停止");
      }
      throw new Error(result.error || "无法保存服务器上的机器人清单");
    }
    const result = await response.json();
    robotRevision = result.revision;
  };
  const pending = saveTail.then(save);
  saveTail = pending.catch((error) => {
    if (!robotSaveBlocked) showToast(error.message);
  });
  return pending.finally(() => {
    queuedSaves = Math.max(0, queuedSaves - 1);
  });
}

function renderRobot(robot) {
  const type = ROBOT_TYPES.find((item) => item.id === robot.type);
  const card = document.createElement("article");
  card.className = "robot-node";
  card.dataset.id = robot.id;
  card.setAttribute("aria-label", `${type.name}机器人，IP ${robot.ip || "未设置"}`);
  card.innerHTML = `
    <div class="robot-node-head">
      ${iconMarkup(type, "node-icon")}
      <span class="node-title"><strong></strong><small>${type.name} · 机器人</small></span>
      <span class="node-actions">
        <button class="node-action node-edit" type="button" aria-label="修改连接配置" title="修改 RDP 连接配置">
          <svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="m10.8 2.8 2.4 2.4M3 13l2.8-.6 7.7-7.7a1.7 1.7 0 0 0-2.4-2.4l-7.7 7.7L3 13Z" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></svg>
        </button>
        <button class="node-action node-delete" type="button" aria-label="删除机器人" title="删除机器人">
          <svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M3.5 4.5h9m-8 0 .5 8h5l.5-8M6 4.5V3h4v1.5m-3 2v3m2-3v3" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/></svg>
        </button>
      </span>
    </div>
    <div class="node-divider"></div>
    <div class="node-details"><span class="node-ip"></span><span class="node-status"></span></div>
    <button class="remote-button" type="button">
      <svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><rect x="2" y="3" width="12" height="8" rx="1.5" stroke="currentColor" stroke-width="1.3"/><path d="M5 14h6m-3-3v3" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>
      <span class="remote-button-label"></span>
    </button>
    <div class="node-check-row">
    <span class="node-last-check">尚未检测</span>
    <button class="node-check" type="button">立即检测</button>
    </div>`;
  const remoteButton = card.querySelector(".remote-button");
  card.querySelector(".node-actions").hidden = currentRole !== "admin";
  remoteButton.hidden = currentRole === "viewer";
  card.querySelector(".node-check-row").hidden = false;
  const clientName = remoteClientName();
  remoteButton.setAttribute("aria-label", clientPlatform === "windows"
    ? "显示这台机器人的远程连接信息"
    : `在本机 ${clientName} 中连接这台机器人`);
  remoteButton.querySelector(".remote-button-label").textContent = clientPlatform === "windows"
    ? "显示远程连接信息"
    : "本机 Remmina 连接";
  card.querySelector(".node-title strong").textContent = robot.name || type.name;
  card.querySelector(".node-title small").textContent = robot.robotNumber
    ? `编号 ${robot.robotNumber}`
    : "";
  card.querySelector(".node-ip").textContent = robot.ip || "点击设置 IP 地址";
  card.querySelector(".node-last-check").textContent = robot.lastCheckedAt
    ? `最近检测 ${new Date(robot.lastCheckedAt).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", second: "2-digit" })}`
    : "尚未检测";
  setCardStatus(card, robot.status);
  updateRemoteButton(card, robot);
  card.querySelector(".node-edit").addEventListener("click", (event) => {
    event.stopPropagation();
    editRobot(robot).catch((error) => showToast(error.message));
  });
  card.querySelector(".node-delete").addEventListener("click", async (event) => {
    event.stopPropagation();
    if (!window.confirm(`确定删除${type.name}机器人吗？`)) return;
    const index = robots.findIndex((item) => item.id === robot.id);
    if (index < 0) return;
    robots.splice(index, 1);
    try {
      await saveRobots();
      renderAll();
    } catch {
      robots.splice(index, 0, robot);
      renderAll();
    }
  });
  card.querySelector(".remote-button").addEventListener("click", (event) => {
    event.stopPropagation();
    launchRemoteDesktop(robot, event.currentTarget).catch((error) => showToast(error.message));
  });
  card.querySelector(".node-check").addEventListener("click", (event) => {
    event.stopPropagation();
    checkRobot(robot);
  });
  card.addEventListener("pointerdown", (event) => startDragging(event, card, robot));
  canvasLayer.append(card);
  setRobotPosition(card, robot);
}

async function launchRemoteDesktop(robot, button) {
  if (!robot.ip) {
    showToast("请先设置机器人的 IP 地址和 RDP 端口。");
    return;
  }
  if (!robot.credentialsConfigured || !robot.username) {
    showToast("请先配置这台机器人的 RDP 用户名和密码。");
    return;
  }
  const endpoint = parseAddress(robot.ip);
  if (!endpoint) {
    showToast("机器人 IP 地址或 RDP 端口无效。");
    return;
  }
  button.disabled = true;
  try {
    if (clientPlatform === "windows") {
      const response = await apiFetch("/api/rdp-info", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ robotId: robot.id }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "无法读取这台机器人的 RDP 用户名和密码。");
      robot.username = result.username;
      robot.credentialsConfigured = true;
      document.querySelector("#connection-ip").textContent = robot.ip;
      document.querySelector("#connection-username").textContent = robot.username;
      document.querySelector("#connection-password").textContent = result.password;
      connectionDialog.showModal();
      document.querySelector("#connection-close").focus();
      return;
    }
    const response = await apiFetch("/api/rdp-launch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ robotId: robot.id }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || `无法准备本机 ${remoteClientName()} 连接`);
    const launchUri = new URL("robot-rdp://launch");
    launchUri.searchParams.set("server", window.location.origin);
    launchUri.searchParams.set("token", result.token);
    window.location.href = launchUri.toString();
    showToast(`正在请求本机 ${remoteClientName()} 自动连接；首次使用请允许浏览器打开外部应用。`);
  } finally {
    updateRemoteButton(button.closest(".robot-node"), robot);
  }
}

function updateRemoteButton(card, robot) {
  const button = card.querySelector(".remote-button");
  button.disabled = !robot.ip || !robot.credentialsConfigured;
  button.title = !robot.credentialsConfigured
    ? "请先配置 RDP 用户名和密码"
    : !robot.ip
      ? "请先配置机器人 IP 和 RDP 端口"
      : clientPlatform === "windows"
      ? "显示机器人的 IP 地址、用户名和密码"
        : `在本机 ${remoteClientName()} 中打开连接`;
}

function setCardStatus(card, status) {
  const label = card.querySelector(".node-status");
  label.className = `node-status ${status}`;
  label.textContent = {
    online: "在线",
    offline: "离线",
    checking: "检测中",
    unknown: "待检测",
  }[status] || "待检测";
  const checkButton = card.querySelector(".node-check");
  if (checkButton) {
    checkButton.disabled =
      status === "checking" || card.querySelector(".node-ip").textContent === "点击设置 IP 地址";
  }
}

function renderAll() {
  updateCanvasGeometry();
  canvasLayer.querySelectorAll(".robot-node").forEach((card) => card.remove());
  robots.forEach(renderRobot);
  updateCanvasGeometry();
  emptyState.hidden = robots.length > 0;
  renderTypeSummary();
  updateSummary();
}

function renderTypeSummary() {
  typeSummaryElement.replaceChildren();
  ROBOT_TYPES.forEach((type) => {
    const card = document.createElement("article");
    card.className = "type-summary-card";
    card.dataset.typeSummary = type.id;
    const name = document.createElement("strong");
    name.textContent = type.name;
    const total = document.createElement("span");
    total.className = "type-summary-total";
    const online = document.createElement("span");
    online.className = "type-summary-online";
    card.append(name, total, online);
    typeSummaryElement.append(card);
  });
}

function updateSummary() {
  document.querySelector("#total-count").textContent = String(robots.length);
  document.querySelector("#online-count").textContent = String(robots.filter((robot) => robot.status === "online").length);
  document.querySelector("#offline-count").textContent = String(robots.filter((robot) => robot.status === "offline").length);
  const latestCheckedAt = robots
    .map((robot) => robot.lastCheckedAt)
    .filter(Boolean)
    .sort()
    .at(-1);
  if (latestCheckedAt) {
    document.querySelector("#last-check").textContent =
      `最近检测 ${new Date(latestCheckedAt).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", second: "2-digit" })}`;
  }
  ROBOT_TYPES.forEach((type) => {
    const typeRobots = robots.filter((robot) => robot.type === type.id);
    const card = typeSummaryElement.querySelector(`[data-type-summary="${CSS.escape(type.id)}"]`);
    if (!card) return;
    card.querySelector(".type-summary-total").textContent = `设备总数 ${typeRobots.length}`;
    card.querySelector(".type-summary-online").textContent =
      `在线 ${typeRobots.filter((robot) => robot.status === "online").length}`;
  });
}

function setRobotPosition(card, robot) {
  const left = robot.x - worldLeft - card.offsetWidth / 2;
  const top = robot.y - worldTop - card.offsetHeight / 2;
  card.style.left = `${left}px`;
  card.style.top = `${top}px`;
}

function startDragging(event, card, robot) {
  if (currentRole !== "admin" || event.button !== 0 || event.target.closest("button")) return;
  event.preventDefault();
  card.setPointerCapture(event.pointerId);
  card.classList.add("is-dragging");
  isDraggingRobot = true;
  const bounds = canvas.getBoundingClientRect();
  const pointerX = (event.clientX - bounds.left + canvas.scrollLeft) / zoom + worldLeft;
  const pointerY = (event.clientY - bounds.top + canvas.scrollTop) / zoom + worldTop;
  const offsetX = pointerX - (robot.x - card.offsetWidth / 2);
  const offsetY = pointerY - (robot.y - card.offsetHeight / 2);
  let dragged = false;

  const move = (moveEvent) => {
    const layoutX = (moveEvent.clientX - bounds.left + canvas.scrollLeft) / zoom + worldLeft;
    const layoutY = (moveEvent.clientY - bounds.top + canvas.scrollTop) / zoom + worldTop;
    let left = layoutX - offsetX;
    let top = layoutY - offsetY;
    const horizontalSnap = findSnap(left, card.offsetWidth, robot, "x");
    const verticalSnap = findSnap(top, card.offsetHeight, robot, "y");
    left += horizontalSnap.offset;
    top += verticalSnap.offset;
    dragged ||= Math.abs(left - (robot.x - card.offsetWidth / 2)) > 1 ||
      Math.abs(top - (robot.y - card.offsetHeight / 2)) > 1;
    robot.x = left + card.offsetWidth / 2;
    robot.y = top + card.offsetHeight / 2;
    updateCanvasGeometry();
    showSnapGuides(horizontalSnap.guide, verticalSnap.guide);
  };
  const finish = () => {
    card.classList.remove("is-dragging");
    card.removeEventListener("pointermove", move);
    card.removeEventListener("pointerup", finish);
    card.removeEventListener("pointercancel", finish);
    if (dragged) card.dataset.dragged = "true";
    hideSnapGuides();
    saveRobots().catch(() => {});
    isDraggingRobot = false;
    updateZoomLimits();
  };
  card.addEventListener("pointermove", move);
  card.addEventListener("pointerup", finish);
  card.addEventListener("pointercancel", finish);
}

function findSnap(start, size, movingRobot, axis) {
  const threshold = 10 / zoom;
  const movingEdges = [start, start + size / 2, start + size];
  let closest = { offset: 0, guide: null, distance: threshold + 1 };

  robots.forEach((robot) => {
    if (robot.id === movingRobot.id) return;
    const center = axis === "x" ? robot.x : robot.y;
    const otherCard = canvasLayer.querySelector(`[data-id="${CSS.escape(robot.id)}"]`);
    const otherSize = axis === "x" ? otherCard?.offsetWidth : otherCard?.offsetHeight;
    if (!otherSize) return;
    const targetEdges = [center - otherSize / 2, center, center + otherSize / 2];
    movingEdges.forEach((edge) => {
      targetEdges.forEach((target) => {
        const distance = Math.abs(target - edge);
        if (distance < closest.distance) {
          closest = { offset: target - edge, guide: target, distance };
        }
      });
    });
  });
  return closest.distance <= threshold ? closest : { offset: 0, guide: null };
}

function showSnapGuides(x, y) {
  const [vertical, horizontal] = snapGuides.children;
  vertical.classList.toggle("visible", x !== null);
  horizontal.classList.toggle("visible", y !== null);
  if (x !== null) vertical.style.left = `${x - worldLeft}px`;
  if (y !== null) horizontal.style.top = `${y - worldTop}px`;
}

function hideSnapGuides() {
  snapGuides.querySelectorAll(".snap-guide").forEach((guide) => guide.classList.remove("visible"));
}

canvas.addEventListener("wheel", (event) => {
  event.preventDefault();
  const bounds = canvas.getBoundingClientRect();
  const anchorX = event.clientX - bounds.left;
  const anchorY = event.clientY - bounds.top;
  const direction = event.deltaY < 0 ? 1 : -1;
  setZoom(zoom + direction * 0.1, anchorX, anchorY);
}, { passive: false });

canvas.addEventListener("pointerdown", (event) => {
  if (
    event.button !== 0 ||
    event.target.closest("button") ||
    (currentRole === "admin" && event.target.closest(".robot-node"))
  ) return;
  event.preventDefault();
  canvas.setPointerCapture(event.pointerId);
  canvas.classList.add("is-panning");
  const startX = event.clientX;
  const startY = event.clientY;
  const startScrollLeft = canvas.scrollLeft;
  const startScrollTop = canvas.scrollTop;
  let panned = false;

  const move = (moveEvent) => {
    const deltaX = moveEvent.clientX - startX;
    const deltaY = moveEvent.clientY - startY;
    panned ||= Math.abs(deltaX) > 2 || Math.abs(deltaY) > 2;
    canvas.scrollLeft = startScrollLeft - deltaX;
    canvas.scrollTop = startScrollTop - deltaY;
  };
  const finish = () => {
    canvas.classList.remove("is-panning");
    canvas.removeEventListener("pointermove", move);
    canvas.removeEventListener("pointerup", finish);
    canvas.removeEventListener("pointercancel", finish);
    if (panned) canvas.dataset.panned = "true";
  };
  canvas.addEventListener("pointermove", move);
  canvas.addEventListener("pointerup", finish);
  canvas.addEventListener("pointercancel", finish);
});

function updateCanvasGeometry() {
  const previousLeft = worldLeft;
  const previousTop = worldTop;
  const minLeft = Math.min(0, ...robots.map((robot) => robot.x - CARD_WIDTH / 2 - CANVAS_MARGIN));
  const minTop = Math.min(0, ...robots.map((robot) => robot.y - CARD_HEIGHT / 2 - CANVAS_MARGIN));
  const maxRight = Math.max(CANVAS_BASE_WIDTH, ...robots.map((robot) => robot.x + CARD_WIDTH / 2 + CANVAS_MARGIN));
  const maxBottom = Math.max(CANVAS_BASE_HEIGHT, ...robots.map((robot) => robot.y + CARD_HEIGHT / 2 + CANVAS_MARGIN));
  worldLeft = minLeft;
  worldTop = minTop;
  canvasWidth = Math.max(canvas.clientWidth / zoom, maxRight - worldLeft);
  canvasHeight = Math.max(canvas.clientHeight / zoom, maxBottom - worldTop);
  canvasWorld.style.width = `${canvasWidth * zoom}px`;
  canvasWorld.style.height = `${canvasHeight * zoom}px`;
  canvasLayer.style.width = `${canvasWidth}px`;
  canvasLayer.style.height = `${canvasHeight}px`;
  canvasLayer.style.left = "0";
  canvasLayer.style.top = "0";
  canvas.scrollLeft += (previousLeft - worldLeft) * zoom;
  canvas.scrollTop += (previousTop - worldTop) * zoom;
  canvasLayer.style.transform = `scale(${zoom})`;
  canvasLayer.querySelectorAll(".robot-node").forEach((card) => {
    const robot = robots.find((item) => item.id === card.dataset.id);
    if (robot) setRobotPosition(card, robot);
  });
  updateZoomLimits();
}

function getFitZoom() {
  if (robots.length === 0) return 0.5;
  const bounds = robots.map((robot) => {
    const card = canvasLayer.querySelector(`[data-id="${CSS.escape(robot.id)}"]`);
    const width = card?.offsetWidth || CARD_WIDTH;
    const height = card?.offsetHeight || CARD_HEIGHT;
    return {
      left: robot.x - width / 2,
      right: robot.x + width / 2,
      top: robot.y - height / 2,
      bottom: robot.y + height / 2,
    };
  });
  const minX = Math.min(...bounds.map((item) => item.left));
  const maxX = Math.max(...bounds.map((item) => item.right));
  const minY = Math.min(...bounds.map((item) => item.top));
  const maxY = Math.max(...bounds.map((item) => item.bottom));
  const availableWidth = Math.max(1, canvas.clientWidth - 48);
  const availableHeight = Math.max(1, canvas.clientHeight - 48);
  return Math.min(0.5, availableWidth / (maxX - minX), availableHeight / (maxY - minY));
}

function updateZoomLimits() {
  const minimum = Math.max(0.001, Math.floor(getFitZoom() * 1000) / 1000);
  const slider = document.querySelector("#zoom-slider");
  slider.min = String(Number((minimum * 100).toFixed(1)));
  if (zoom < minimum && !isDraggingRobot) setZoom(minimum);
}

function setZoom(nextZoom, anchorX = canvas.clientWidth / 2, anchorY = canvas.clientHeight / 2) {
  const worldX = (canvas.scrollLeft + anchorX) / zoom + worldLeft;
  const worldY = (canvas.scrollTop + anchorY) / zoom + worldTop;
  const minimum = Math.max(0.001, Math.floor(getFitZoom() * 1000) / 1000);
  zoom = Math.max(minimum, Math.min(2, Math.round(nextZoom * 1000) / 1000));
  document.querySelector("#zoom-slider").value = String(Number((zoom * 100).toFixed(1)));
  document.querySelector("#zoom-label").textContent = `${Number((zoom * 100).toFixed(1))}%`;
  updateCanvasGeometry();
  if (zoom <= minimum) {
    centerRobotsInView();
    return;
  }
  canvas.scrollLeft = (worldX - worldLeft) * zoom - anchorX;
  canvas.scrollTop = (worldY - worldTop) * zoom - anchorY;
}

function centerRobotsInView() {
  if (robots.length === 0) {
    canvas.scrollLeft = 0;
    canvas.scrollTop = 0;
    return;
  }
  const minX = Math.min(...robots.map((robot) => robot.x - CARD_WIDTH / 2));
  const maxX = Math.max(...robots.map((robot) => robot.x + CARD_WIDTH / 2));
  const minY = Math.min(...robots.map((robot) => robot.y - CARD_HEIGHT / 2));
  const maxY = Math.max(...robots.map((robot) => robot.y + CARD_HEIGHT / 2));
  canvas.scrollLeft = ((minX + maxX) / 2 - worldLeft) * zoom - canvas.clientWidth / 2;
  canvas.scrollTop = ((minY + maxY) / 2 - worldTop) * zoom - canvas.clientHeight / 2;
}

document.querySelector("#zoom-out").addEventListener("click", () => setZoom(zoom - 0.1));
document.querySelector("#zoom-in").addEventListener("click", () => setZoom(zoom + 0.1));
document.querySelector("#zoom-reset").addEventListener("click", () => setZoom(1));
document.querySelector("#zoom-slider").addEventListener("input", (event) => {
  setZoom(Number(event.currentTarget.value) / 100);
});

function addRobot(type, x, y) {
  pendingRobot = {
    id: createRobotId(),
    type,
    robotNumber: "",
    ip: "",
    x,
    y,
    status: "unknown",
    username: "",
    credentialsConfigured: false,
  };
  editingRobotId = null;
  dialogTitle.textContent = `设置${ROBOT_TYPES.find((item) => item.id === type).name}机器人 RDP 连接`;
  robotNumberInput.value = "";
  ipInput.value = "";
  usernameInput.value = "";
  passwordInput.type = "password";
  passwordInput.value = "";
  passwordInput.placeholder = "";
  passwordInput.required = true;
  dialogError.textContent = "";
  dialog.showModal();
  ipInput.focus();
}

function createRobotId() {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function addRobotAtViewportCenter(type) {
  addRobot(
    type,
    (canvas.scrollLeft + canvas.clientWidth / 2) / zoom + worldLeft,
    (canvas.scrollTop + canvas.clientHeight / 2) / zoom + worldTop,
  );
}

async function loadRobotCredentials(robot) {
  const response = await apiFetch(`/api/robot-credentials?robotId=${encodeURIComponent(robot.id)}`);
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "无法读取已保存的 RDP 凭据");
  robot.username = result.username;
  robot.credentialsConfigured = result.configured;
  const card = canvas.querySelector(`[data-id="${CSS.escape(robot.id)}"]`);
  if (card) updateRemoteButton(card, robot);
  return result.password;
}

async function editRobot(robot) {
  const password = await loadRobotCredentials(robot);
  pendingRobot = null;
  editingRobotId = robot.id;
  dialogTitle.textContent = "修改机器人 RDP 连接";
  robotNumberInput.value = robot.robotNumber || "";
  ipInput.value = robot.ip;
  usernameInput.value = robot.username;
  passwordInput.type = "text";
  passwordInput.value = password;
  passwordInput.placeholder = "";
  passwordInput.required = !robot.credentialsConfigured;
  dialogError.textContent = "";
  dialog.showModal();
  ipInput.focus();
}

ipForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const address = ipInput.value.trim();
  if (!parseAddress(address)) {
    dialogError.textContent = "请填写有效的 IP 和端口（1–65535）。IPv6 请使用 [地址]:端口。";
    ipInput.focus();
    return;
  }
  const robot = pendingRobot || robots.find((item) => item.id === editingRobotId);
  if (!robot) return;
  const isNewRobot = Boolean(pendingRobot);
  const previousRobot = { ...robot };
  const username = usernameInput.value.trim();
  const password = passwordInput.value;
  const robotNumber = robotNumberInput.value.trim();
  if (!username) {
    dialogError.textContent = "请输入 RDP 用户名。";
    usernameInput.focus();
    return;
  }
  if (!password && !robot.credentialsConfigured) {
    dialogError.textContent = "首次配置时必须填写 RDP 密码。";
    passwordInput.focus();
    return;
  }
  const saveButton = ipForm.querySelector(".button-primary");
  saveButton.disabled = true;
  try {
    const response = await apiFetch("/api/robot-credentials", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ robotId: robot.id, username, password }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "无法保存 RDP 凭据");
    robot.username = result.username;
    robot.credentialsConfigured = result.configured;
    robot.robotNumber = robotNumber;
    if (robot.ip !== address) robot.lastCheckedAt = null;
    robot.ip = address;
    robot.status = "unknown";
    if (pendingRobot) robots.push(pendingRobot);
  } catch (error) {
    dialogError.textContent = error.message;
    return;
  } finally {
    saveButton.disabled = false;
  }
  try {
    await saveRobots();
  } catch (error) {
    if (isNewRobot) {
      const newRobotIndex = robots.findIndex((item) => item.id === robot.id);
      if (newRobotIndex >= 0) robots.splice(newRobotIndex, 1);
    } else {
      Object.assign(robot, previousRobot);
    }
    dialogError.textContent = error.message;
    return;
  }
  renderAll();
  dialog.close();
  passwordInput.type = "password";
  passwordInput.value = "";
  pendingRobot = null;
  editingRobotId = null;
  await checkRobot(robot);
});

document.querySelector("#cancel-dialog").addEventListener("click", () => {
  dialog.close();
  robotNumberInput.value = "";
  passwordInput.type = "password";
  passwordInput.value = "";
  pendingRobot = null;
  editingRobotId = null;
});

function parseAddress(value) {
  let host = value;
  let port;

  if (value.startsWith("[")) {
    const match = /^\[([^\]]+)\](?::(\d+))?$/.exec(value);
    if (!match || !isValidIpLiteral(match[1], 6)) return null;
    host = match[1];
    port = match[2];
  } else if (!isValidIpLiteral(value)) {
    const match = /^([^:]+):(\d+)$/.exec(value);
    if (!match || !isValidIpLiteral(match[1], 4)) return null;
    host = match[1];
    port = match[2];
  }

  if (!isValidIpLiteral(host)) return null;
  if (port === undefined) return null;
  const portNumber = Number(port);
  if (!Number.isInteger(portNumber) || portNumber < 1 || portNumber > 65535) return null;
  port = String(portNumber);
  return { host, port };
}

function isValidIpLiteral(value, expectedVersion) {
  const ipv4Part = "(25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)";
  const ipv4 = new RegExp(`^${ipv4Part}(\\.${ipv4Part}){3}$`);
  if (ipv4.test(value)) return expectedVersion !== 6;
  if (expectedVersion === 4) return false;
  if (!value.includes(":") || !/^[0-9a-f:.]+$/i.test(value)) return false;
  try {
    return new URL(`http://[${value}]/`).hostname.length > 0;
  } catch {
    return false;
  }
}

async function checkRobot(robot) {
  if (!robot.ip) return;
  const checkedIp = robot.ip;
  robot.status = "checking";
  const card = canvas.querySelector(`[data-id="${CSS.escape(robot.id)}"]`);
  if (card) setCardStatus(card, "checking");
  let online = false;
  let checkSucceeded = false;
  try {
    const response = await apiFetch("/api/ping", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ip: checkedIp }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "检测请求失败");
    online = result.online;
    robot.lastCheckedAt = result.checkedAt;
    checkSucceeded = true;
  } catch (error) {
    if (robot.ip !== checkedIp) return;
    showToast(`检测 ${checkedIp} 失败：${error.message}`);
  }
  if (robot.ip !== checkedIp) return;
  robot.status = !checkSucceeded ? "unknown" : online ? "online" : "offline";
  const updatedCard = canvas.querySelector(`[data-id="${CSS.escape(robot.id)}"]`);
  if (updatedCard) setCardStatus(updatedCard, robot.status);
  if (updatedCard) {
    updatedCard.querySelector(".node-last-check").textContent = robot.lastCheckedAt
      ? `最近检测 ${new Date(robot.lastCheckedAt).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", second: "2-digit" })}`
      : "尚未检测";
  }
  if (updatedCard) updateRemoteButton(updatedCard, robot);
  updateSummary();
  document.querySelector("#last-check").textContent = `最近检测 ${new Date().toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", second: "2-digit" })}`;
}

async function checkAll() {
  refreshButton.disabled = true;
  try {
    await Promise.all(robots.map(checkRobot));
  } finally {
    refreshButton.disabled = false;
  }
}

function showToast(message) {
  const toast = document.querySelector("#toast");
  toast.textContent = message;
  toast.classList.add("visible");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("visible"), 3500);
}

function readLegacyRobots() {
  const hasWorldCoordinates = localStorage.getItem("robot-monitor-coordinate-version") === COORDINATE_VERSION;
  try {
    const savedRobots = JSON.parse(localStorage.getItem("robot-monitor-devices") || "[]");
    if (!Array.isArray(savedRobots)) return [];
    return savedRobots.flatMap((robot) => {
      if (
        !robot ||
        typeof robot.id !== "string" ||
        !/^[\da-f-]{36}$/i.test(robot.id) ||
        !ROBOT_TYPES.some((type) => type.id === robot.type) ||
        typeof robot.ip !== "string" ||
        !Number.isFinite(robot.x) ||
        !Number.isFinite(robot.y)
      ) return [];
      return [{
        id: robot.id,
        type: robot.type,
        ip: parseAddress(robot.ip) ? robot.ip : "",
        x: hasWorldCoordinates ? robot.x : robot.x * CANVAS_BASE_WIDTH,
        y: hasWorldCoordinates ? robot.y : robot.y * CANVAS_BASE_HEIGHT,
        status: "unknown",
        username: "",
        credentialsConfigured: false,
      }];
    });
  } catch {
    return [];
  }
}

async function fetchSharedRobots() {
  const response = await apiFetch("/api/robots");
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "无法读取服务器上的机器人清单");
  return result;
}

async function initializeDashboard() {
  if (sharedSyncTimer) clearInterval(sharedSyncTimer);
  robots.splice(0, robots.length);
  robotSaveBlocked = false;
  renderPalette();
  const result = await fetchSharedRobots();
  robotRevision = result.revision;
  if (!result.initialized) {
    robots.push(...readLegacyRobots());
    await saveRobots();
  } else {
    robots.push(...result.robots.map((robot) => ({ ...robot, status: robot.status || "unknown" })));
  }
  renderAll();
  if (!resizeObserver) {
    resizeObserver = new ResizeObserver(updateCanvasGeometry);
    resizeObserver.observe(canvas);
  }
  sharedSyncTimer = setInterval(syncSharedRobots, 15_000);
}

async function syncSharedRobots() {
  if (queuedSaves || isDraggingRobot || dialog.open) return;
  try {
    const result = await fetchSharedRobots();
    robotRevision = result.revision;
    const current = robots.map(({ id, type, ip, x, y, username, credentialsConfigured, status, lastCheckedAt }) =>
      ({ id, type, ip, x, y, username, credentialsConfigured, status, lastCheckedAt }));
    const incoming = result.robots.map(({ id, type, ip, x, y, username, credentialsConfigured, status, lastCheckedAt }) =>
      ({ id, type, ip, x, y, username, credentialsConfigured, status, lastCheckedAt }));
    if (JSON.stringify(current) === JSON.stringify(incoming)) return;
    robots.splice(0, robots.length, ...result.robots.map((robot) => ({ ...robot, status: robot.status || "unknown" })));
    renderAll();
  } catch (error) {
    showToast(error.message);
  }
}

async function bootstrap() {
  try {
    const response = await fetch("/api/session");
    if (response.status === 401) {
      showLoginScreen();
      return;
    }
    const result = await response.json();
    loginScreen.hidden = true;
    appShell.hidden = false;
    applyIdentity(result);
    await initializeDashboard();
  } catch (error) {
    loginError.textContent = error.message || "无法连接到监控服务器";
    showLoginScreen();
  }
}

refreshButton.addEventListener("click", checkAll);
bootstrap();
