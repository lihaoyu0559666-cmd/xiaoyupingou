import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const python = process.env.TEST_PYTHON || "python";
const staffUser = "browser-test-staff";
const staffPassword = randomBytes(16).toString("hex");
const authorization = "Basic " + Buffer.from(staffUser + ":" + staffPassword).toString("base64");
const firstDish = "#menu li:first-child button:nth-of-type(2)";
const runtimeErrors = [];

async function browserExecutable() {
  if (process.env.TEST_BROWSER) return process.env.TEST_BROWSER;
  const roots = [process.env.PROGRAMFILES, process.env["PROGRAMFILES(X86)"], process.env.LOCALAPPDATA].filter(Boolean);
  const installed = roots.flatMap(folder => [
    path.join(folder, "Google/Chrome/Application/chrome.exe"),
    path.join(folder, "Microsoft/Edge/Application/msedge.exe"),
  ]);
  for (const folder of (process.env.PATH || "").split(path.delimiter).filter(Boolean)) {
    for (const name of ["chromium", "chromium-browser", "google-chrome", "msedge"]) {
      installed.push(path.join(folder, process.platform === "win32" ? name + ".exe" : name));
    }
  }
  for (const executable of installed) {
    if (await fs.access(executable).then(() => true, () => false)) return executable;
  }
  throw new Error("未找到 Chrome、Edge 或 Chromium。可用 TEST_BROWSER 指定可执行文件路径。");
}

async function until(check, description, timeout = 12000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const result = await check();
    if (result) return result;
    await delay(80);
  }
  throw new Error("等待超时：" + description);
}

function launch(executable, args) {
  const child = spawn(executable, args, {
    cwd: root, stdio: ["ignore", "ignore", "inherit"], windowsHide: true,
    env: { ...process.env, PYTHONUTF8: "1" },
  });
  const done = new Promise(resolve => child.once("close", resolve));
  let spawnError;
  child.on("error", error => { spawnError = error; });
  return {
    check() {
      if (spawnError) throw spawnError;
      if (child.exitCode !== null) throw new Error(executable + " 提前退出，退出码 " + child.exitCode);
    },
    async stop(gracePeriod = 0) {
      if (gracePeriod) await Promise.race([done, delay(gracePeriod)]);
      if (child.pid && child.exitCode === null && child.signalCode === null) child.kill();
      await done;
    },
  };
}

const serverCode = [
  "import socket, sys",
  "from pathlib import Path",
  "from fastapi.responses import FileResponse",
  "import uvicorn",
  "from server import create_app",
  "directory = Path(sys.argv[1])",
  "order_app = create_app(directory / 'orders.sqlite3', sys.argv[2], sys.argv[3])",
  "# Serve the static artifact like Pages, with its inline assets. Keep API headers intact.",
  "async def app(scope, receive, send):",
  "    if scope['type'] == 'http' and scope['path'] == '/test-preview':",
  "        await FileResponse('docs/index.html')(scope, receive, send)",
  "    else:",
  "        await order_app(scope, receive, send)",
  "with socket.create_server(('127.0.0.1', 0)) as listener:",
  "    (directory / 'port').write_text(str(listener.getsockname()[1]), encoding='ascii')",
  "    uvicorn.Server(uvicorn.Config(app, log_level='warning')).run(sockets=[listener])",
].join("\n");

async function connect(url) {
  const socket = new WebSocket(url);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.close();
      reject(new Error("连接 Chromium 超时。"));
    }, 8000);
    socket.addEventListener("open", () => { clearTimeout(timer); resolve(); }, { once: true });
    socket.addEventListener("error", () => { clearTimeout(timer); reject(new Error("无法连接 Chromium。")); }, { once: true });
  });
  const requests = new Map();
  const handlers = new Map();
  let nextId = 0;

  function command(method, params = {}, sessionId) {
    const id = ++nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        requests.delete(id);
        reject(new Error("浏览器命令超时：" + method));
      }, 8000);
      requests.set(id, { resolve, reject, timer });
      socket.send(JSON.stringify({ id, method, params, sessionId }));
    });
  }

  socket.addEventListener("message", ({ data }) => {
    const event = JSON.parse(data);
    if (event.id) {
      const request = requests.get(event.id);
      if (!request) return;
      requests.delete(event.id);
      clearTimeout(request.timer);
      if (event.error) request.reject(new Error(event.error.message));
      else request.resolve(event.result);
    } else {
      const handler = handlers.get(event.sessionId + ":" + event.method);
      if (handler) Promise.resolve().then(() => handler(event.params)).catch(error => runtimeErrors.push(error));
    }
  });
  socket.addEventListener("close", () => {
    for (const request of requests.values()) {
      clearTimeout(request.timer);
      request.reject(new Error("Chromium 连接已关闭。"));
    }
    requests.clear();
  });

  return {
    command,
    on(session, method, handler) { handlers.set(session + ":" + method, handler); },
    close() {
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({ id: ++nextId, method: "Browser.close" }));
        socket.close();
      }
    },
  };
}

async function tab(browser, base, route, mobile = false, authenticate = false) {
  const { targetId } = await browser.command("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await browser.command("Target.attachToTarget", { targetId, flatten: true });
  const call = (method, params) => browser.command(method, params, sessionId);
  browser.on(sessionId, "Runtime.exceptionThrown", event => runtimeErrors.push(event.exceptionDetails));
  await call("Runtime.enable");
  await call("Page.enable");
  await call("Emulation.setDeviceMetricsOverride", { width: mobile ? 390 : 1280, height: 844, deviceScaleFactor: 1, mobile });
  if (authenticate) {
    browser.on(sessionId, "Fetch.requestPaused", ({ requestId }) => call("Fetch.continueRequest", { requestId }));
    browser.on(sessionId, "Fetch.authRequired", ({ requestId, request }) => call("Fetch.continueWithAuth", {
      requestId,
      authChallengeResponse: request.url.startsWith(base + "/")
        ? { response: "ProvideCredentials", username: staffUser, password: staffPassword }
        : { response: "CancelAuth" },
    }));
    await call("Fetch.enable", { patterns: [{ urlPattern: base + "/*" }], handleAuthRequests: true });
  }
  await call("Page.navigate", { url: base + route });

  async function evaluate(fn, ...args) {
    const result = await call("Runtime.evaluate", {
      expression: "(" + fn + ")(..." + JSON.stringify(args) + ")",
      returnByValue: true,
      userGesture: true,
    });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  }

  return {
    evaluate,
    async see(selector, text) {
      await until(() => evaluate((selector, text) => {
        const element = document.querySelector(selector);
        return element?.getClientRects().length > 0 && element.textContent.includes(text);
      }, selector, text), selector + " 显示「" + text + "」");
    },
    click(selector) {
      return until(() => evaluate(selector => {
        const element = document.querySelector(selector);
        if (!element || element.disabled || !element.getClientRects().length) return false;
        element.click();
        return true;
      }, selector), "点击 " + selector);
    },
  };
}

async function checkOrderFlow(browser, base) {
  const readOrders = async () => {
    const response = await fetch(base + "/api/staff/orders", { headers: { Authorization: authorization }, signal: AbortSignal.timeout(5000) });
    assert.equal(response.status, 200);
    return response.json();
  };
  const staff = await tab(browser, base, "/staff", false, true);
  await staff.see("#connection", "已连接");
  const customer = await tab(browser, base, "/order", true);
  await customer.see("#menu", "照烧鸡腿饭");
  await customer.click("#mobile-submit");
  await customer.see("#checkout-hint", "请先选购商品再下单");
  assert.equal(await customer.evaluate(() => document.querySelector("#checkout-sheet").open), false);
  await customer.click(firstDish);
  await customer.click("#mobile-submit");
  await customer.see("#submit-message", "请填写详细地址");
  assert.equal(await customer.evaluate(() => document.querySelector("#delivery-assist").open), true);
  await customer.evaluate(() => {
    document.querySelector("#delivery-text").value = "姓名测试顾客，电话13800001234，地址验收示例路8号";
  });
  await customer.click("#organize");
  await customer.see("#delivery-status", "已填入三项");
  await customer.click("#confirm-details");
  await customer.see("#mobile-submit", "提交测试订单");
  assert.equal(await customer.evaluate(() => document.querySelector("#checkout-sheet").open), false);
  assert.deepEqual(await readOrders(), [], "建议补填和确认信息不应产生订单");
  await customer.click("#mobile-submit");
  await customer.see("#tracking", "等待派送员接单");
  await staff.see("#pending-alert", "有 1 笔新单待接单");
  await staff.see("#active .order-contact", "验收示例路8号");
  await staff.click("#active [data-status=accepted]");
  await customer.see("#tracking", "派送员已接单");
  await staff.click("#active [data-status=completed]");
  await customer.see("#tracking", "订单已送达");
  await staff.see("#history", "已送达");
  const orders = await readOrders();
  assert.equal(orders.length, 1);
  assert.equal(orders[0].status, "completed");
  console.log("通过：移动端空单与缺地址提示，确认后才提交，派送台接单和送达回传。");
  return readOrders;
}

async function checkDemo(browser, base, readOrders) {
  const desk = await tab(browser, base, "/test-preview#staff");
  await desk.see("#demo-desk-orders", "等待顾客提交");
  const customer = await tab(browser, base, "/test-preview");
  await customer.see("#menu", "照烧鸡腿饭");
  await customer.click(firstDish);
  await customer.click("#sample");
  await customer.click("#organize");
  await customer.click("#confirm-details");
  await customer.click("#submit");
  await customer.see("#tracking", "等待派送员接单");
  await desk.see("#demo-desk-alert", "收到 1 笔");
  await desk.click("#demo-desk-orders .reject");
  await customer.see("#tracking", "派送员已拒单");
  const stored = await desk.evaluate(() => localStorage.getItem("xiaoyupingou-demo-orders-v1"));
  assert.ok(stored, "演示订单状态应保存在浏览器");
  assert.doesNotMatch(stored, /13800001234|林小满|示例路/);
  assert.equal((await readOrders()).length, 1, "静态演示不应写入接单数据库");
  console.log("通过：导出的静态演示跨标签页回传状态，收货资料与接单数据库保持隔离。");
}

if (typeof WebSocket !== "function") throw new Error("浏览器验收需要 Node.js 22 或更新版本。");
const executable = await browserExecutable();
const tempRoot = await fs.realpath(os.tmpdir());
const directory = await fs.mkdtemp(path.join(tempRoot, "takeout-browser-"));
let server;
let chrome;
let browser;
try {
  server = launch(python, ["-c", serverCode, directory, staffUser, staffPassword]);
  const port = await until(async () => {
    server.check();
    const port = await fs.readFile(path.join(directory, "port"), "ascii").catch(() => "");
    return /^\d+$/.test(port) && port;
  }, "临时 API 端口");
  const base = "http://127.0.0.1:" + port;
  await until(async () => {
    server.check();
    try { return (await fetch(base + "/api/menu", { signal: AbortSignal.timeout(1000) })).ok; }
    catch { return false; }
  }, "临时 API 就绪");
  const profile = path.join(directory, "profile");
  chrome = launch(executable, [
    "--headless=new", "--disable-background-networking", "--disable-component-update", "--disable-sync",
    "--disable-background-timer-throttling", "--disable-renderer-backgrounding", "--no-first-run",
    "--no-proxy-server", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
    "--user-data-dir=" + profile, "--remote-debugging-port=0", "about:blank",
  ]);
  const [debugPort, endpoint] = await until(async () => {
    chrome.check();
    const data = await fs.readFile(path.join(profile, "DevToolsActivePort"), "utf8").catch(() => "");
    const parts = data.trim().split(/\r?\n/);
    return /^\d+$/.test(parts[0]) && parts[1]?.startsWith("/devtools/browser/") && parts;
  }, "Chromium 就绪");
  browser = await connect("ws://127.0.0.1:" + debugPort + endpoint);
  const readOrders = await checkOrderFlow(browser, base);
  await checkDemo(browser, base, readOrders);
  assert.deepEqual(runtimeErrors, []);
} finally {
  browser?.close();
  await Promise.all([chrome?.stop(1500), server?.stop()]);
  const resolved = await fs.realpath(directory);
  if (path.dirname(resolved) === tempRoot && path.basename(resolved).startsWith("takeout-browser-")) {
    await fs.rm(resolved, { recursive: true, maxRetries: 5, retryDelay: 100 });
  }
}
