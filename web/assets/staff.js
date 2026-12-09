import "./shared.js";

const { api, json, message, money, node } = globalThis.TakeoutUI;

const byId = id => document.getElementById(id);
const timeFormat = new Intl.DateTimeFormat("zh-CN", { dateStyle: "short", timeStyle: "short" });
const labels = { pending: "待接单", accepted: "派送中", rejected: "已拒单", completed: "已送达" };
const actions = { pending: [["accepted", "接单"], ["rejected", "拒单"]], accepted: [["completed", "标记送达"]] };

let audio = null;
let previousPending = new Set();
let previousList = "";
let refreshing = false;
let changing = false;
let revision = 0;

function chime() {
  if (audio?.state !== "running") return;
  [587, 784].forEach((frequency, index) => {
    const start = audio.currentTime + 0.02 + index * 0.14;
    const tone = audio.createOscillator();
    const volume = audio.createGain();
    tone.frequency.value = frequency;
    volume.gain.setValueAtTime(0.001, start);
    volume.gain.exponentialRampToValueAtTime(0.12, start + 0.025);
    volume.gain.exponentialRampToValueAtTime(0.001, start + 0.23);
    tone.connect(volume).connect(audio.destination);
    tone.start(start);
    tone.stop(start + 0.24);
  });
}

const sound = byId("sound");
sound.addEventListener("click", async () => {
  const feedback = byId("sound-message");
  sound.disabled = true;
  try {
    if (audio?.state === "running") {
      await audio.suspend();
      message(feedback, "");
    } else {
      audio ??= new AudioContext();
      await Promise.race([
        audio.resume(),
        new Promise((_, reject) => setTimeout(() => reject(new Error("Audio unavailable")), 1500)),
      ]);
      if (audio.state !== "running") throw new Error("Audio unavailable");
      message(feedback, "已开启，试播了一次提示音。");
      chime();
    }
  } catch {
    message(feedback, "未能播放提示音，请留意待接单文字提醒。");
  } finally {
    const enabled = audio?.state === "running";
    sound.textContent = enabled ? "关闭提示音" : "开启提示音";
    sound.setAttribute("aria-pressed", String(enabled));
    sound.disabled = false;
  }
});

function orderCard(order) {
  const article = node("article", undefined, "staff-order");
  article.dataset.state = order.status;
  const header = node("div", undefined, "staff-order-header");
  const title = node("h3", order.order_number, "order-number");
  const status = node("span", labels[order.status], "status-label");
  header.append(title, status);
  article.append(header, node("p", `下单 ${timeFormat.format(new Date(order.created_at))}`, "order-time"));

  const lines = node("ul", undefined, "basket-lines");
  for (const line of order.items) lines.append(node("li", `${line.name} × ${line.quantity}`));
  article.append(lines);
  if (order.note) article.append(node("p", `备注：${order.note}`, "order-note"));

  if (order.contact) {
    const contact = node("dl", undefined, "order-contact");
    for (const [label, value] of [["收货人", order.contact.name], ["电话", order.contact.phone], ["地址", order.contact.address]]) {
      const field = node("div");
      field.append(node("dt", label), node("dd", value));
      contact.append(field);
    }
    article.append(contact);
  } else if (actions[order.status]) {
    article.append(node("p", "此订单创建时未填写收货信息。", "order-note"));
  }

  const footer = node("div", undefined, "staff-order-footer");
  footer.append(node("strong", money(order.total_cents)));
  const buttons = node("div", undefined, "actions");
  for (const [status, label] of actions[order.status] || []) {
    const button = node("button", label, status === "rejected" ? "reject" : "primary");
    button.type = "button";
    button.dataset.status = status;
    button.dataset.id = order.id;
    button.setAttribute("aria-label", `${label} ${order.order_number}`);
    buttons.append(button);
  }
  if (buttons.childElementCount) footer.append(buttons);
  article.append(footer);
  return article;
}

function renderOrders(orders) {
  const active = orders.filter(order => order.status === "pending" || order.status === "accepted");
  const history = orders.filter(order => order.status === "completed" || order.status === "rejected");
  const pending = active.filter(order => order.status === "pending");
  const accepted = active.filter(order => order.status === "accepted");
  byId("active").replaceChildren(...[...pending, ...accepted].map(orderCard));
  byId("history").replaceChildren(...history.map(orderCard));
  if (!active.length) byId("active").append(node("p", "顾客提交的订单会自动出现在这里。", "empty-panel"));
  if (!history.length) byId("history").append(node("p", "送达或拒绝的订单会显示在这里。", "empty-panel"));

  message(byId("pending-alert"), pending.length ? `有 ${pending.length} 笔新单待接单` : "", "warning");
  if (pending.some(order => !previousPending.has(order.id))) chime();
  previousPending = new Set(pending.map(order => order.id));
}

async function refresh() {
  if (refreshing || changing) return;
  refreshing = true;
  const before = revision;
  try {
    const orders = await api("/api/staff/orders");
    if (before !== revision) return;
    const signature = JSON.stringify(orders);
    if (signature !== previousList) {
      renderOrders(orders);
      previousList = signature;
    }
    message(byId("connection"), "已连接 · 每 3 秒自动刷新", "connected");
  } catch (error) {
    const text = error.status === 401 ? "登录失效，请刷新页面重新登录。" : "连接暂时中断，正在重试。";
    message(byId("connection"), text, "error");
  } finally {
    byId("active").setAttribute("aria-busy", "false");
    byId("history").setAttribute("aria-busy", "false");
    refreshing = false;
  }
}

byId("active").addEventListener("click", async event => {
  const button = event.target.closest("button[data-status]");
  if (!button || changing) return;
  const buttons = byId("active").querySelectorAll("button[data-status]");
  changing = true;
  revision++;
  buttons.forEach(control => { control.disabled = true; });
  const feedback = byId("action-message");
  message(feedback, "正在更新订单…");
  try {
    const order = await api(`/api/staff/orders/${button.dataset.id}/status`, json({ status: button.dataset.status }));
    message(feedback, `${order.order_number} ${labels[order.status]}`, "connected");
  } catch (error) {
    const text = error.status === 409 ? error.message : "暂未确认操作结果，正在刷新订单状态。";
    message(feedback, text, "warning");
  } finally {
    changing = false;
    await refresh();
    buttons.forEach(control => { control.disabled = false; });
  }
});

refresh();
setInterval(refresh, 3000);
