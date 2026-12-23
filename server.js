require('dotenv').config();
const http = require("node:http");
const { execFile } = require("node:child_process");
const { createHash, randomBytes, scrypt, timingSafeEqual } = require("node:crypto");
const { isIP } = require("node:net");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { promisify } = require("node:util");

const port = Number(process.env.PORT) || 11342;
const host = process.env.HOST || "0.0.0.0";
const appUsername = process.env.APP_USERNAME || "";
const appPassword = process.env.APP_PASSWORD || "";
const dataDirectory = path.resolve(process.env.DATA_DIR || path.join(__dirname, "data"));
const credentialDirectory = path.join(dataDirectory, "credentials");
const usersFile = path.join(dataDirectory, "users.json");
const remoteLogDirectory = path.join(__dirname, "logs");
const legacyProfileDirectory = path.join(
  process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"),
  "robot-monitor",
  "remmina-profiles",
);
const sessionCookieName = "robot_monitor_session";
const sessionLifetimeMs = 8 * 60 * 60 * 1000;
const rdpLaunchLifetimeMs = 60 * 1000;
const scryptAsync = promisify(scrypt);
const sessions = new Map();
const rdpLaunchTokens = new Map();
const loginFailures = new Map();
const robotStatuses = new Map();
let robotWriteTail = Promise.resolve();
let userWriteTail = Promise.resolve();
let remoteLogTail = Promise.resolve();
let statusRefreshRunning = false;
const staticFiles = new Map([
  ["/", ["index.html", "text/html; charset=utf-8"]],
  ["/style.css", ["style.css", "text/css; charset=utf-8"]],
  ["/app.js", ["app.js", "text/javascript; charset=utf-8"]],
]);
const robotTypes = new Set(["galaxy", "fourier", "zhifangyuan", "lingyu"]);

if (
  !appUsername ||
  !appPassword ||
  appUsername.length > 256 ||
  appPassword.length < 16 ||
  /[\u0000-\u001f\u007f]/.test(appUsername) ||
  /[\u0000-\u001f\u007f]/.test(appPassword)
) {
  throw new Error("Set APP_USERNAME and a 16+ character APP_PASSWORD without control characters");
}

function sendJson(response, statusCode, data) {
  response.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  response.end(JSON.stringify(data));
}

function sendError(response, statusCode, message) {
  sendJson(response, statusCode, { error: message });
}

function readRequestBody(request, maxBytes = 1_048_576) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    request.on("data", (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error("Request body is too large"));
        request.resume();
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.on("error", reject);
  });
}

async function readJsonBody(request, response, maxBytes) {
  let body;
  try {
    body = await readRequestBody(request, maxBytes);
    const value = JSON.parse(body);
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid JSON");
    return value;
  } catch (error) {
    sendError(response, error.message === "Request body is too large" ? 413 : 400,
      error.message === "Request body is too large" ? error.message : "Invalid JSON");
    return null;
  }
}

function parseAddress(value) {
  let hostValue = value;
  let portValue;

  if (value.startsWith("[")) {
    const match = /^\[([^\]]+)\]:(\d+)$/.exec(value);
    if (!match || isIP(match[1]) !== 6) return null;
    hostValue = match[1];
    portValue = match[2];
  } else {
    const match = /^([^:]+):(\d+)$/.exec(value);
    if (!match || isIP(match[1]) !== 4) return null;
    hostValue = match[1];
    portValue = match[2];
  }

  const portNumber = Number(portValue);
  if (!Number.isInteger(portNumber) || portNumber < 1 || portNumber > 65535) return null;
  return { host: hostValue, port: String(portNumber) };
}

function ping(ip) {
  const args =
    process.platform === "win32"
      ? ["-n", "1", "-w", "1000", ip]
      : process.platform === "darwin"
        ? ["-n", "-c", "1", "-W", "1000", ip]
        : ["-n", "-c", "2", "-W", "3", ip];

  return new Promise((resolve, reject) => {
    execFile("ping", args, { timeout: 7000, windowsHide: true }, (error) => {
      if (!error) resolve(true);
      else if (error.code === "ENOENT") reject(new Error("ping command is not installed"));
      else resolve(false);
    });
  });
}

async function refreshRobotStatuses() {
  if (statusRefreshRunning) return;
  statusRefreshRunning = true;
  try {
    const state = await readRobotState();
    const activeIps = new Set(state.robots.map((robot) => robot.ip).filter((ip) => typeof ip === "string"));
    for (const ip of robotStatuses.keys()) {
      if (!activeIps.has(ip)) robotStatuses.delete(ip);
    }
    let nextIndex = 0;
    const workerCount = Math.min(5, state.robots.length);
    await Promise.all(Array.from({ length: workerCount }, async () => {
      while (nextIndex < state.robots.length) {
        const robot = state.robots[nextIndex];
        nextIndex += 1;
        const endpoint = typeof robot.ip === "string" ? parseAddress(robot.ip) : null;
        if (!endpoint) continue;
        const checkedAt = new Date().toISOString();
        try {
          const online = await ping(endpoint.host);
          robotStatuses.set(robot.ip, {
            status: online ? "online" : "offline",
            lastCheckedAt: new Date().toISOString(),
          });
        } catch (error) {
          console.error(`Unable to check robot ${robot.id}:`, error.message);
          robotStatuses.set(robot.ip, { status: "unknown", lastCheckedAt: checkedAt });
        }
      }
    }));
  } finally {
    statusRefreshRunning = false;
  }
}

function credentialPath(robotId) {
  if (!/^[\da-f-]{36}$/i.test(robotId)) throw new Error("机器人编号无效");
  return path.join(credentialDirectory, `${robotId}.json`);
}

function legacyProfilePath(robotId) {
  if (!/^[\da-f-]{36}$/i.test(robotId)) throw new Error("机器人编号无效");
  return path.join(legacyProfileDirectory, `${robotId}.remmina`);
}

function readRemminaField(contents, field) {
  const line = contents.split(/\r?\n/).find((item) => item.startsWith(`${field}=`));
  return line ? line.slice(field.length + 1) : "";
}

async function readCredentials(robotId) {
  const filePath = credentialPath(robotId);
  try {
    const value = JSON.parse(await fs.promises.readFile(filePath, "utf8"));
    if (typeof value.username !== "string" || typeof value.password !== "string") {
      throw new Error("保存的 RDP 凭据格式无效");
    }
    return value;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }

  try {
    const legacy = await fs.promises.readFile(legacyProfilePath(robotId), "utf8");
    const username = readRemminaField(legacy, "username");
    const password = readRemminaField(legacy, "password");
    if (username && password) return { username, password };
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  return null;
}

async function writeCredentials(robotId, credentials) {
  const filePath = credentialPath(robotId);
  await fs.promises.mkdir(credentialDirectory, { recursive: true, mode: 0o700 });
  await fs.promises.chmod(credentialDirectory, 0o700);
  const temporaryPath = `${filePath}.${randomBytes(8).toString("hex")}.tmp`;
  await fs.promises.writeFile(temporaryPath, JSON.stringify(credentials), { mode: 0o600 });
  await fs.promises.rename(temporaryPath, filePath);
  await fs.promises.chmod(filePath, 0o600);
}

function formatLocalDate(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function formatLocalTimestamp(date) {
  const datePart = formatLocalDate(date);
  const timePart = [
    String(date.getHours()).padStart(2, "0"),
    String(date.getMinutes()).padStart(2, "0"),
    String(date.getSeconds()).padStart(2, "0"),
  ].join(":");
  const offsetMinutes = -date.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? "+" : "-";
  const offsetHours = String(Math.floor(Math.abs(offsetMinutes) / 60)).padStart(2, "0");
  const offsetRemainder = String(Math.abs(offsetMinutes) % 60).padStart(2, "0");
  return `${datePart}T${timePart}${sign}${offsetHours}:${offsetRemainder}`;
}

async function pruneRemoteLogs() {
  const entries = await fs.promises.readdir(remoteLogDirectory, { withFileTypes: true });
  const expirationTime = Date.now() - 7 * 24 * 60 * 60 * 1000;
  for (const entry of entries) {
    if (!entry.isFile() || !/^remote-control-\d{4}-\d{2}-\d{2}\.log$/.test(entry.name)) continue;
    const filePath = path.join(remoteLogDirectory, entry.name);
    const metadata = await fs.promises.stat(filePath);
    if (metadata.mtimeMs >= expirationTime) continue;
    try {
      await fs.promises.unlink(filePath);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
}

function enqueueRemoteLogOperation(operation) {
  const pending = remoteLogTail.then(operation);
  remoteLogTail = pending.catch((error) => {
    console.error("Unable to maintain remote-control logs:", error);
  });
  return pending;
}

function recordRemoteOperation(request, current, robot, event) {
  const occurredAt = new Date();
  const record = {
    time: formatLocalTimestamp(occurredAt),
    event,
    username: current.session.username,
    role: current.session.role,
    robotId: robot.id,
    robotType: robot.type,
    robotNumber: robot.robotNumber || "",
    robotAddress: robot.ip,
    clientAddress: getClientAddress(request),
    note: "网页端远程操作请求；不代表机器人上的 RDP 会话已成功建立。",
  };
  return enqueueRemoteLogOperation(async () => {
    await fs.promises.mkdir(remoteLogDirectory, { recursive: true, mode: 0o700 });
    await fs.promises.chmod(remoteLogDirectory, 0o700);
    const filePath = path.join(remoteLogDirectory, `remote-control-${formatLocalDate(occurredAt)}.log`);
    await fs.promises.appendFile(filePath, `${JSON.stringify(record)}\n`, { encoding: "utf8", mode: 0o600 });
    await fs.promises.chmod(filePath, 0o600);
    await pruneRemoteLogs();
  });
}

async function readRobotState() {
  try {
    const state = JSON.parse(await fs.promises.readFile(path.join(dataDirectory, "robots.json"), "utf8"));
    if (!state || state.version !== 1 || !Array.isArray(state.robots)) {
      throw new Error("服务器上的机器人清单格式无效");
    }
    const revision = Number.isSafeInteger(state.revision) && state.revision >= 0 ? state.revision : 0;
    return { ...state, revision };
  } catch (error) {
    if (error.code === "ENOENT") return { version: 1, initialized: false, revision: 0, robots: [] };
    throw error;
  }
}

async function readUsers() {
  try {
    const state = JSON.parse(await fs.promises.readFile(usersFile, "utf8"));
    if (!state || state.version !== 1 || !Array.isArray(state.users)) {
      throw new Error("服务器上的用户数据格式无效");
    }
    const usernames = new Set();
    for (const user of state.users) {
      if (
        !user ||
        typeof user.username !== "string" ||
        user.username.length < 2 ||
        user.username.length > 64 ||
        /[\u0000-\u001f\u007f]/.test(user.username) ||
        typeof user.salt !== "string" ||
        !/^[A-Za-z0-9_-]{22}$/.test(user.salt) ||
        typeof user.passwordHash !== "string" ||
        !/^[\da-f]{128}$/i.test(user.passwordHash) ||
        (user.role !== undefined && !["user", "operator", "viewer"].includes(user.role)) ||
        usernames.has(user.username.toLocaleLowerCase("en-US"))
      ) {
        throw new Error("服务器上的用户数据格式无效");
      }
      usernames.add(user.username.toLocaleLowerCase("en-US"));
    }
    return state.users;
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}

async function persistUsers(users) {
  await fs.promises.mkdir(dataDirectory, { recursive: true, mode: 0o700 });
  const temporaryPath = `${usersFile}.${randomBytes(8).toString("hex")}.tmp`;
  await fs.promises.writeFile(temporaryPath, JSON.stringify({ version: 1, users }, null, 2), { mode: 0o600 });
  await fs.promises.rename(temporaryPath, usersFile);
  await fs.promises.chmod(usersFile, 0o600);
}

function updateUsers(update) {
  const operation = userWriteTail.then(update);
  userWriteTail = operation.catch(() => {});
  return operation;
}

function normalizedUserRole(role) {
  return role === "viewer" ? "viewer" : "operator";
}

async function hashUserPassword(password) {
  const salt = randomBytes(16);
  const passwordHash = await scryptAsync(password, salt, 64);
  return {
    salt: salt.toString("base64url"),
    passwordHash: passwordHash.toString("hex"),
  };
}

function validateRobots(value) {
  if (!Array.isArray(value) || value.length > 2000) throw new Error("机器人清单格式无效");
  const ids = new Set();
  return value.map((robot) => {
    if (
      !robot ||
      typeof robot.id !== "string" ||
      !/^[\da-f-]{36}$/i.test(robot.id) ||
      ids.has(robot.id) ||
      typeof robot.type !== "string" ||
      !robotTypes.has(robot.type) ||
      (robot.robotNumber !== undefined &&
        (typeof robot.robotNumber !== "string" ||
          robot.robotNumber.length > 64 ||
          /[\u0000-\u001f\u007f]/.test(robot.robotNumber))) ||
      typeof robot.ip !== "string" ||
      robot.ip.length > 64 ||
      (robot.ip !== "" && !parseAddress(robot.ip)) ||
      !Number.isFinite(robot.x) ||
      !Number.isFinite(robot.y) ||
      Math.abs(robot.x) > 10_000_000 ||
      Math.abs(robot.y) > 10_000_000
    ) {
      throw new Error("机器人清单中包含无效设备");
    }
    ids.add(robot.id);
    return {
      id: robot.id,
      type: robot.type,
      robotNumber: typeof robot.robotNumber === "string" ? robot.robotNumber.trim() : "",
      ip: robot.ip,
      x: robot.x,
      y: robot.y,
    };
  });
}

async function writeGuacMapping(robots) {
  const connectionBlocks = [];
  for (const robot of robots) {
    if (!robot.ip) continue;
    const credentials = await readCredentials(robot.id);
    const endpoint = parseAddress(robot.ip);
    if (!credentials || !endpoint) continue;
    connectionBlocks.push([
      `    <connection name="robot-${robot.id}">`,
      "      <protocol>rdp</protocol>",
      xmlParam("hostname", endpoint.host),
      xmlParam("port", endpoint.port),
      xmlParam("username", credentials.username),
      xmlParam("password", credentials.password),
      xmlParam("ignore-cert", "true"),
      "    </connection>",
    ].join("\n"));
  }
  const mapping = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    "<user-mapping>",
    `  <authorize username="${xmlEscape(appUsername)}" password="${xmlEscape(appPassword)}">`,
    ...connectionBlocks,
    "  </authorize>",
    "</user-mapping>",
    "",
  ].join("\n");
  await fs.promises.mkdir(guacConfigDirectory, { recursive: true, mode: 0o750 });
  await fs.promises.chmod(guacConfigDirectory, 0o750);
  const mappingPath = path.join(guacConfigDirectory, "user-mapping.xml");
  const temporaryPath = `${mappingPath}.${randomBytes(8).toString("hex")}.tmp`;
  await fs.promises.writeFile(temporaryPath, mapping, { mode: 0o640 });
  await fs.promises.rename(temporaryPath, mappingPath);
  await fs.promises.chmod(mappingPath, 0o640);
}

function persistRobots(robots, expectedRevision) {
  const operation = robotWriteTail.then(async () => {
    const previous = await readRobotState();
    if (expectedRevision !== previous.revision) {
      const error = new Error("设备清单已被其他用户修改；为避免覆盖数据，本次保存已取消，请刷新页面后重试");
      error.statusCode = 409;
      throw error;
    }
    await fs.promises.mkdir(dataDirectory, { recursive: true, mode: 0o700 });
    const statePath = path.join(dataDirectory, "robots.json");
    const temporaryPath = `${statePath}.${randomBytes(8).toString("hex")}.tmp`;
    const state = { version: 1, initialized: true, revision: previous.revision + 1, robots };
    await fs.promises.writeFile(temporaryPath, JSON.stringify(state, null, 2), { mode: 0o600 });
    await fs.promises.rename(temporaryPath, statePath);
    await fs.promises.chmod(statePath, 0o600);
    const retained = new Set(robots.map((robot) => robot.id));
    for (const oldRobot of previous.robots) {
      if (retained.has(oldRobot.id)) continue;
      try {
        await fs.promises.unlink(credentialPath(oldRobot.id));
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
    }
    return { saved: true, revision: state.revision };
  });
  robotWriteTail = operation.catch(() => {});
  return operation;
}

function getCookie(request, name) {
  const cookies = request.headers.cookie || "";
  const prefix = `${name}=`;
  const match = cookies.split(";").map((part) => part.trim()).find((part) => part.startsWith(prefix));
  return match ? match.slice(prefix.length) : "";
}

function getSession(request) {
  const token = getCookie(request, sessionCookieName);
  const session = sessions.get(token);
  if (!session) return null;
  if (session.expiresAt <= Date.now()) {
    sessions.delete(token);
    for (const [launchToken, launch] of rdpLaunchTokens) {
      if (launch.sessionToken === token) rdpLaunchTokens.delete(launchToken);
    }
    return null;
  }
  session.expiresAt = Date.now() + sessionLifetimeMs;
  return { token, session };
}

function requestHasSameOrigin(request) {
  const origin = request.headers.origin;
  if (!origin || !request.headers.host) return false;
  try {
    return new URL(origin).host === request.headers.host;
  } catch {
    return false;
  }
}

function getClientAddress(request) {
  const realIp = request.headers["x-real-ip"];
  if (typeof realIp === "string" && realIp.length < 128) return realIp;
  const forwarded = request.headers["x-forwarded-for"];
  if (typeof forwarded === "string" && forwarded.length < 256) {
    return forwarded.split(",")[0].trim();
  }
  return request.socket.remoteAddress || "unknown";
}

function hashed(value) {
  return createHash("sha256").update(value).digest();
}

function credentialsMatch(username, password) {
  const usernameMatches = timingSafeEqual(hashed(username), hashed(appUsername));
  const passwordMatches = timingSafeEqual(hashed(password), hashed(appPassword));
  return usernameMatches && passwordMatches;
}

async function authenticateUser(username, password) {
  if (credentialsMatch(username, password)) {
    return { username: appUsername, role: "admin" };
  }
  const users = await readUsers();
  const user = users.find((item) => item.username === username);
  if (!user || typeof user.salt !== "string" || typeof user.passwordHash !== "string") return null;
  const actualHash = await scryptAsync(password, Buffer.from(user.salt, "base64url"), 64);
  const expectedHash = Buffer.from(user.passwordHash, "hex");
  if (expectedHash.length !== actualHash.length || !timingSafeEqual(expectedHash, actualHash)) return null;
  return { username: user.username, role: normalizedUserRole(user.role) };
}

function isAdmin(current) {
  return current?.session.role === "admin";
}

function canOperate(current) {
  return isAdmin(current) || current?.session.role === "operator";
}

function revokeUserSessions(username) {
  const revokedSessions = new Set();
  for (const [token, session] of sessions) {
    if (session.role !== "admin" && session.username === username) {
      sessions.delete(token);
      revokedSessions.add(token);
    }
  }
  for (const [token, launch] of rdpLaunchTokens) {
    if (revokedSessions.has(launch.sessionToken)) rdpLaunchTokens.delete(token);
  }
}

function pruneRdpLaunchTokens() {
  for (const [token, launch] of rdpLaunchTokens) {
    if (launch.expiresAt <= Date.now() || !sessions.has(launch.sessionToken)) {
      rdpLaunchTokens.delete(token);
    }
  }
}

function secureHeaders(response) {
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("X-Frame-Options", "DENY");
  response.setHeader("Referrer-Policy", "no-referrer");
  response.setHeader("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'");
}

const server = http.createServer(async (request, response) => {
  secureHeaders(response);
  const requestUrl = new URL(request.url, `http://${request.headers.host || "localhost"}`);
  const pathname = requestUrl.pathname;

  if (request.method === "GET" && pathname === "/healthz") {
    sendJson(response, 200, { ok: true });
    return;
  }

  if (request.method === "GET" && pathname === "/api/session") {
    const current = getSession(request);
    if (!current) {
      sendError(response, 401, "请先登录");
      return;
    }
    sendJson(response, 200, {
      username: current.session.username,
      role: current.session.role,
    });
    return;
  }

  if (request.method === "POST" && pathname === "/api/login") {
    if (!requestHasSameOrigin(request)) {
      sendError(response, 403, "请求来源无效");
      return;
    }
    const payload = await readJsonBody(request, response, 4096);
    if (!payload) return;
    const clientAddress = getClientAddress(request);
    const failures = loginFailures.get(clientAddress);
    if (failures && failures.count >= 20 && failures.resetAt > Date.now()) {
      sendError(response, 429, "登录尝试过多，请 15 分钟后重试");
      return;
    }
    let identity = null;
    if (
      payload &&
      typeof payload.username === "string" &&
      typeof payload.password === "string"
    ) {
      try {
        identity = await authenticateUser(payload.username, payload.password);
      } catch (error) {
        sendError(response, 500, error.message || "无法读取用户数据");
        return;
      }
    }
    if (!identity) {
      const currentFailures = failures && failures.resetAt > Date.now()
        ? failures
        : { count: 0, resetAt: Date.now() + 15 * 60 * 1000 };
      currentFailures.count += 1;
      loginFailures.set(clientAddress, currentFailures);
      sendError(response, 401, "用户名或密码错误");
      return;
    }
    loginFailures.delete(clientAddress);
    const token = randomBytes(32).toString("base64url");
    sessions.set(token, {
      username: identity.username,
      role: identity.role,
      expiresAt: Date.now() + sessionLifetimeMs,
    });
    const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
    response.writeHead(200, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "Set-Cookie": `${sessionCookieName}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${Math.floor(sessionLifetimeMs / 1000)}${secure}`,
    });
    response.end(JSON.stringify(identity));
    return;
  }

  const current = getSession(request);
  const isRdpLaunchConsume = request.method === "POST" && pathname === "/api/rdp-launch/consume";
  if (["POST", "PUT", "DELETE", "PATCH"].includes(request.method) &&
    pathname !== "/api/login" && !isRdpLaunchConsume && !requestHasSameOrigin(request)) {
    sendError(response, 403, "请求来源无效");
    return;
  }
  if (pathname.startsWith("/api/") && pathname !== "/api/login" && !isRdpLaunchConsume && !current) {
    sendError(response, 401, "登录已失效，请重新登录");
    return;
  }
  const adminOnly =
    pathname === "/api/users" ||
    (pathname === "/api/robots" && request.method === "PUT") ||
    (pathname === "/api/robot-credentials" && ["POST", "DELETE"].includes(request.method));
  if (adminOnly && !isAdmin(current)) {
    sendError(response, 403, "只有管理员可以执行此操作");
    return;
  }
  const operatorOnly =
    pathname === "/api/rdp-info" ||
    pathname === "/api/rdp-launch" ||
    (pathname === "/api/robot-credentials" && request.method === "GET");
  if (operatorOnly && !canOperate(current)) {
    sendError(response, 403, "只读用户没有检测或远程连接权限");
    return;
  }

  if (request.method === "POST" && pathname === "/api/rdp-info") {
    const payload = await readJsonBody(request, response, 4096);
    if (!payload) return;
    const robotId = typeof payload.robotId === "string" ? payload.robotId : "";
    if (!/^[\da-f-]{36}$/i.test(robotId)) {
      sendError(response, 400, "机器人编号无效");
      return;
    }
    try {
      const state = await readRobotState();
      const robot = state.robots.find((item) => item.id === robotId);
      const endpoint = robot?.ip ? parseAddress(robot.ip) : null;
      const credentials = robot ? await readCredentials(robot.id) : null;
      if (!robot || !endpoint || !credentials?.username || !credentials.password) {
        sendError(response, 400, "找不到完整的机器人远程连接配置");
        return;
      }
      await recordRemoteOperation(request, current, robot, "remote_info_viewed");
      sendJson(response, 200, {
        robotId: robot.id,
        host: endpoint.host,
        port: endpoint.port,
        username: credentials.username,
        password: credentials.password,
      });
    } catch (error) {
      sendError(response, 500, error.message || "无法读取 RDP 连接信息");
    }
    return;
  }

  if (request.method === "GET" && pathname === "/api/users") {
    try {
      const users = await readUsers();
      sendJson(response, 200, {
        users: users.map(({ username, role }) => ({
          username,
          role: normalizedUserRole(role),
        })),
      });
    } catch (error) {
      sendError(response, 500, error.message || "无法读取用户列表");
    }
    return;
  }

  if (request.method === "POST" && pathname === "/api/users") {
    const payload = await readJsonBody(request, response, 8192);
    if (!payload) return;
    const username = typeof payload.username === "string" ? payload.username.trim() : "";
    const password = typeof payload.password === "string" ? payload.password : "";
    const role = payload.role === "viewer" ? "viewer" : payload.role === "operator" ? "operator" : "";
    if (
      username.length < 2 ||
      username.length > 64 ||
      /[\u0000-\u001f\u007f]/.test(username) ||
      username.toLocaleLowerCase("en-US") === appUsername.toLocaleLowerCase("en-US")
    ) {
      sendError(response, 400, "用户名需为 2–64 个字符，且不能与管理员账号重复");
      return;
    }
    if (!role) {
      sendError(response, 400, "请选择有效的用户类型");
      return;
    }
    if (password.length < 8 || password.length > 1024 || /[\u0000-\u001f\u007f]/.test(password)) {
      sendError(response, 400, "用户密码需至少 8 个字符，且不能包含控制字符");
      return;
    }
    try {
      await updateUsers(async () => {
        const users = await readUsers();
        if (users.some((user) => user.username.toLocaleLowerCase("en-US") === username.toLocaleLowerCase("en-US"))) {
          const error = new Error("这个用户名已经存在");
          error.statusCode = 409;
          throw error;
        }
        const passwordHash = await hashUserPassword(password);
        users.push({
          username,
          ...passwordHash,
          role,
        });
        await persistUsers(users);
      });
      sendJson(response, 201, { username, role });
    } catch (error) {
      sendError(response, error.statusCode || 500, error.message || "无法创建用户");
    }
    return;
  }

  if (request.method === "PUT" && pathname === "/api/users") {
    const payload = await readJsonBody(request, response, 8192);
    if (!payload) return;
    const username = requestUrl.searchParams.get("username") || "";
    const role = payload.role === "viewer" ? "viewer" : payload.role === "operator" ? "operator" : "";
    const password = typeof payload.password === "string" ? payload.password : "";
    if (!role) {
      sendError(response, 400, "请选择有效的用户类型");
      return;
    }
    if (password && (password.length < 8 || password.length > 1024 || /[\u0000-\u001f\u007f]/.test(password))) {
      sendError(response, 400, "新密码需至少 8 个字符，且不能包含控制字符");
      return;
    }
    let updatedUser;
    try {
      await updateUsers(async () => {
        const users = await readUsers();
        const user = users.find((item) => item.username === username);
        if (!user) {
          const error = new Error("找不到这个用户");
          error.statusCode = 404;
          throw error;
        }
        user.role = role;
        if (password) Object.assign(user, await hashUserPassword(password));
        updatedUser = { username: user.username, role };
        await persistUsers(users);
      });
      revokeUserSessions(username);
      sendJson(response, 200, updatedUser);
    } catch (error) {
      sendError(response, error.statusCode || 500, error.message || "无法更新用户");
    }
    return;
  }

  if (request.method === "DELETE" && pathname === "/api/users") {
    const username = requestUrl.searchParams.get("username") || "";
    try {
      await updateUsers(async () => {
        const users = await readUsers();
        const filteredUsers = users.filter((user) => user.username !== username);
        if (filteredUsers.length === users.length) {
          const error = new Error("找不到这个用户");
          error.statusCode = 404;
          throw error;
        }
        await persistUsers(filteredUsers);
      });
      revokeUserSessions(username);
      response.writeHead(204, { "Cache-Control": "no-store" });
      response.end();
    } catch (error) {
      sendError(response, error.statusCode || 500, error.message || "无法删除用户");
    }
    return;
  }

  if (request.method === "POST" && pathname === "/api/rdp-launch") {
    const payload = await readJsonBody(request, response, 4096);
    if (!payload) return;
    const robotId = typeof payload.robotId === "string" ? payload.robotId : "";
    if (!/^[\da-f-]{36}$/i.test(robotId)) {
      sendError(response, 400, "机器人编号无效");
      return;
    }
    try {
      const state = await readRobotState();
      const robot = state.robots.find((item) => item.id === robotId);
      if (!robot || !robot.ip || !parseAddress(robot.ip)) {
        sendError(response, 400, "找不到已配置 IP 的机器人");
        return;
      }
      const credentials = await readCredentials(robot.id);
      if (!credentials?.username || !credentials.password) {
        sendError(response, 400, "请先配置这台机器人的 RDP 用户名和密码");
        return;
      }
      pruneRdpLaunchTokens();
      const activeTokens = [...rdpLaunchTokens.values()]
        .filter((launch) => launch.sessionToken === current.token);
      if (activeTokens.length >= 5) {
        sendError(response, 429, "连接请求过多，请稍后重试");
        return;
      }
      await recordRemoteOperation(request, current, robot, "connection_requested");
      const launchToken = randomBytes(32).toString("base64url");
      rdpLaunchTokens.set(launchToken, {
        robotId,
        sessionToken: current.token,
        expiresAt: Date.now() + rdpLaunchLifetimeMs,
      });
      sendJson(response, 201, { token: launchToken, expiresIn: rdpLaunchLifetimeMs / 1000 });
    } catch (error) {
      sendError(response, 500, error.message || "无法准备 RDP 连接");
    }
    return;
  }

  if (isRdpLaunchConsume) {
    const payload = await readJsonBody(request, response, 4096);
    if (!payload) return;
    const launchToken = typeof payload.token === "string" ? payload.token : "";
    if (!/^[\w-]{43}$/.test(launchToken)) {
      sendError(response, 400, "一次性连接授权无效或已过期");
      return;
    }
    const launch = rdpLaunchTokens.get(launchToken);
    rdpLaunchTokens.delete(launchToken);
    if (!launch || launch.expiresAt <= Date.now()) {
      sendError(response, 410, "一次性连接授权无效或已过期，请重新点击连接");
      return;
    }
    const session = sessions.get(launch.sessionToken);
    if (!session || session.expiresAt <= Date.now()) {
      sendError(response, 401, "网页登录已失效，请重新登录");
      return;
    }
    if (session.role !== "admin" && session.role !== "operator") {
      sendError(response, 403, "只读用户没有远程连接权限");
      return;
    }
    try {
      const state = await readRobotState();
      const robot = state.robots.find((item) => item.id === launch.robotId);
      const endpoint = robot?.ip ? parseAddress(robot.ip) : null;
      const credentials = robot ? await readCredentials(robot.id) : null;
      if (!robot || !endpoint || !credentials?.username || !credentials.password) {
        sendError(response, 410, "机器人连接配置已更改，请返回网页重新连接");
        return;
      }
      sendJson(response, 200, {
        robotId: robot.id,
        host: endpoint.host,
        port: endpoint.port,
        username: credentials.username,
        password: credentials.password,
      });
    } catch (error) {
      sendError(response, 500, error.message || "无法读取 RDP 连接配置");
    }
    return;
  }

  if (request.method === "POST" && pathname === "/api/logout") {
    for (const [launchToken, launch] of rdpLaunchTokens) {
      if (launch.sessionToken === current.token) rdpLaunchTokens.delete(launchToken);
    }
    sessions.delete(current.token);
    response.writeHead(204, {
      "Cache-Control": "no-store",
      "Set-Cookie": `${sessionCookieName}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${process.env.NODE_ENV === "production" ? "; Secure" : ""}`,
    });
    response.end();
    return;
  }

  if (request.method === "GET" && pathname === "/api/robots") {
    try {
      const state = await readRobotState();
      const robots = await Promise.all(state.robots.map(async (robot) => {
        const status = robotStatuses.get(robot.ip) || { status: "unknown", lastCheckedAt: null };
        if (!canOperate(current)) {
          return {
            id: robot.id,
            type: robot.type,
            robotNumber: robot.robotNumber || "",
            ip: robot.ip,
            x: robot.x,
            y: robot.y,
            ...status,
          };
        }
        const credentials = await readCredentials(robot.id);
        return {
          ...robot,
          username: credentials?.username || "",
          credentialsConfigured: Boolean(credentials?.password),
          ...status,
        };
      }));
      sendJson(response, 200, { initialized: state.initialized, revision: state.revision, robots });
    } catch (error) {
      sendError(response, 500, error.message || "无法读取机器人清单");
    }
    return;
  }

  if (request.method === "PUT" && pathname === "/api/robots") {
    const payload = await readJsonBody(request, response, 1_048_576);
    if (!payload) return;
    try {
      const robots = validateRobots(payload && typeof payload === "object" ? payload.robots : null);
      if (!Number.isSafeInteger(payload.expectedRevision) || payload.expectedRevision < 0) {
        sendError(response, 428, "缺少设备清单版本号，请刷新页面后重试");
        return;
      }
      const result = await persistRobots(robots, payload.expectedRevision);
      sendJson(response, 200, result);
    } catch (error) {
      sendError(response, error.statusCode || 400, error.message || "无法保存机器人清单");
    }
    return;
  }

  if (request.method === "GET" && pathname === "/api/robot-credentials") {
    if (!isAdmin(current)) {
      sendError(response, 403, "普通用户请通过设备卡片查看远程连接信息");
      return;
    }
    try {
      const credentials = await readCredentials(requestUrl.searchParams.get("robotId") || "");
      sendJson(response, 200, {
        username: credentials?.username || "",
        password: credentials?.password || "",
        configured: Boolean(credentials?.password),
      });
    } catch (error) {
      sendError(response, 400, error.message);
    }
    return;
  }

  if (request.method === "POST" && pathname === "/api/robot-credentials") {
    const payload = await readJsonBody(request, response, 8192);
    if (!payload) return;
    const robotId = payload && typeof payload === "object" && typeof payload.robotId === "string" ? payload.robotId : "";
    const username = payload && typeof payload === "object" && typeof payload.username === "string" ? payload.username.trim() : "";
    const password = payload && typeof payload === "object" && typeof payload.password === "string" ? payload.password : "";
    if (!/^[\da-f-]{36}$/i.test(robotId)) {
      sendError(response, 400, "机器人编号无效");
      return;
    }
    if (!username || username.length > 256 || /[\u0000-\u001f\u007f]/.test(username)) {
      sendError(response, 400, "请输入有效的 RDP 用户名");
      return;
    }
    if (password.length > 1024 || /[\u0000-\u001f\u007f]/.test(password)) {
      sendError(response, 400, "RDP 密码无效或过长");
      return;
    }
    try {
      const existing = await readCredentials(robotId);
      const savedPassword = password || existing?.password || "";
      if (!savedPassword) {
        sendError(response, 400, "请填写 RDP 密码");
        return;
      }
      await writeCredentials(robotId, { username, password: savedPassword });
      sendJson(response, 200, { username, configured: true });
    } catch (error) {
      sendError(response, 503, error.message || "无法保存 RDP 凭据");
    }
    return;
  }

  if (request.method === "DELETE" && pathname === "/api/robot-credentials") {
    try {
      await fs.promises.unlink(credentialPath(requestUrl.searchParams.get("robotId") || ""));
      response.writeHead(204, { "Cache-Control": "no-store" });
      response.end();
    } catch (error) {
      if (error.code === "ENOENT") {
        response.writeHead(204, { "Cache-Control": "no-store" });
        response.end();
      } else {
        sendError(response, 500, error.message || "无法删除 RDP 凭据");
      }
    }
    return;
  }

  if (request.method === "POST" && pathname === "/api/ping") {
    const payload = await readJsonBody(request, response, 4096);
    if (!payload) return;
    const requestedAddress = typeof payload.ip === "string" ? payload.ip.trim() : "";
    const endpoint = payload && typeof payload === "object" && typeof payload.ip === "string"
      ? parseAddress(requestedAddress)
      : null;
    if (!endpoint) {
      sendError(response, 400, "请输入 IP 和端口（1–65535）；IPv6 请使用 [地址]:端口");
      return;
    }
    if (!canOperate(current)) {
      try {
        const state = await readRobotState();
        if (!state.robots.some((robot) => robot.ip === requestedAddress)) {
          sendError(response, 403, "只读用户只能检测机器人清单中的设备");
          return;
        }
      } catch (error) {
        sendError(response, 500, error.message || "无法读取机器人清单");
        return;
      }
    }
    try {
      const online = await ping(endpoint.host);
      const checkedAt = new Date().toISOString();
      robotStatuses.set(requestedAddress, {
        status: online ? "online" : "offline",
        lastCheckedAt: checkedAt,
      });
      sendJson(response, 200, { online, checkedAt });
    } catch (error) {
      sendError(response, 503, error.message);
    }
    return;
  }

  const file = staticFiles.get(pathname);
  if (request.method !== "GET" || !file) {
    response.writeHead(404);
    response.end("Not found");
    return;
  }

  fs.readFile(path.join(__dirname, file[0]), (error, contents) => {
    if (error) {
      sendError(response, 500, "Unable to load page");
      return;
    }
    response.writeHead(200, {
      "Content-Type": file[1],
      "Cache-Control": "no-cache",
    });
    response.end(contents);
  });
});

async function start() {
  await fs.promises.mkdir(dataDirectory, { recursive: true, mode: 0o700 });
  await fs.promises.mkdir(remoteLogDirectory, { recursive: true, mode: 0o700 });
  await fs.promises.chmod(remoteLogDirectory, 0o700);
  await pruneRemoteLogs();
  server.listen(port, host, () => {
    console.log(`Robot monitor is running at http://${host}:${port}`);
  });
  const cleanupTimer = setInterval(() => {
    enqueueRemoteLogOperation(pruneRemoteLogs).catch((error) => {
      console.error("Unable to prune expired remote-control logs:", error);
    });
  }, 24 * 60 * 60 * 1000);
  cleanupTimer.unref();
  const statusTimer = setInterval(() => {
    refreshRobotStatuses().catch((error) => {
      console.error("Unable to refresh robot statuses:", error);
    });
  }, 60_000);
  statusTimer.unref();
  refreshRobotStatuses().catch((error) => {
    console.error("Unable to refresh robot statuses:", error);
  });
}

start().catch((error) => {
  console.error("Unable to initialize the robot monitor:", error);
  process.exitCode = 1;
});
