(function () {
  const { api, json, message, money, node } = globalThis.TakeoutUI;
  const delivery = globalThis.DeliveryForm;

  const storageKey = "xiaozhao-customer-v1";
  const byId = id => document.getElementById(id);
  const note = byId("note");
  const transcript = byId("delivery-text");
  const contactFields = Object.fromEntries(Object.keys(delivery.fields).map(key => [key, byId(key)]));
  const standalonePreview = location.protocol === "file:" || document.body.hasAttribute("data-standalone-demo");
  const preview = standalonePreview || location.pathname === "/demo";
  const previewMenu = [
    { id: "chicken-rice", name: "照烧鸡腿饭", description: "照烧鸡腿、炒青菜和米饭", price_cents: 2380 },
    { id: "tomato-noodles", name: "番茄鸡蛋面", description: "番茄汤底、鸡蛋和面条", price_cents: 1880 },
    { id: "cucumber", name: "蒜香拍黄瓜", description: "爽脆黄瓜，拌蒜末和香醋", price_cents: 680 },
    { id: "soy-milk", name: "原味豆浆", description: "一杯原味豆浆", price_cents: 500 },
  ];
  const cart = new Map();
  const menuRows = [];
  let sending = false;
  let polling = false;
  let demoCount = 0;
  let state = emptyState();
  try {
    if (!preview) state = readSaved();
  } catch {
    // The submit handler reports storage failures before sending an order.
  }

  function emptyState() {
    return { pending: null, latest: null };
  }

  function readSaved() {
    return JSON.parse(localStorage.getItem(storageKey)) || emptyState();
  }

  function save(next) {
    localStorage.setItem(storageKey, JSON.stringify(next));
    state = next;
  }

  function readContact() {
    return Object.fromEntries(Object.entries(contactFields).map(([key, input]) => [key, input.value]));
  }

  function showContact(values) {
    for (const [key, input] of Object.entries(contactFields)) {
      input.value = values?.[key] || "";
      input.removeAttribute("aria-invalid");
    }
  }

  function restorePending() {
    cart.clear();
    for (const { menu_id, quantity } of state.pending?.items || []) cart.set(menu_id, quantity);
    note.value = state.pending?.note || "";
    showContact(state.pending?.contact);
  }

  for (const input of Object.values(contactFields)) {
    input.addEventListener("input", () => input.removeAttribute("aria-invalid"));
  }

  function updateAssist() {
    const locked = sending || Boolean(state.pending);
    for (const input of Object.values(contactFields)) input.readOnly = locked;
    transcript.readOnly = locked;
    byId("organize").disabled = locked;
    byId("sample").disabled = locked;
  }

  byId("organize").addEventListener("click", () => {
    if (!transcript.value.trim()) {
      message(byId("delivery-status"), "请先输入收货信息原文。", "warning");
      transcript.focus();
      return;
    }
    const organized = delivery.fillDeliveryFields(readContact(), transcript.value);
    showContact(organized.contact);
    message(byId("delivery-status"), organized.message);
  });

  if (preview) {
    byId("page-mode").textContent = "静态演示";
    byId("page-description").textContent = standalonePreview
      ? "选菜后可使用示例收货信息，生成只显示在本页的演示单。"
      : "演示单只在本页显示。要让派送工作台收到订单，请在联调点餐页提交。";
    byId("connected-order-link").hidden = standalonePreview;
    byId("submit").textContent = "生成演示订单";
    byId("sample").hidden = false;
    byId("sample").addEventListener("click", () => {
      transcript.value = delivery.sample;
      message(byId("delivery-status"), "示例已填入原文，点击整理并填入。");
    });
  }

  function addMenuRow(item) {
    const row = node("li", undefined, "menu-row");
    const info = node("div");
    info.append(node("h3", item.name), node("p", item.description, "muted"));
    const stepper = node("div", undefined, "stepper");
    const minus = node("button", "−");
    const plus = node("button", "+");
    minus.type = plus.type = "button";
    minus.setAttribute("aria-label", `减少${item.name}`);
    plus.setAttribute("aria-label", `增加${item.name}`);
    const quantity = node("output", "0");
    quantity.setAttribute("aria-label", `${item.name}数量`);
    stepper.append(minus, quantity, plus);
    row.append(info, node("span", money(item.price_cents), "menu-price"), stepper);
    byId("menu").append(row);
    minus.addEventListener("click", () => changeQuantity(item.id, -1));
    plus.addEventListener("click", () => changeQuantity(item.id, 1));
    menuRows.push({ item, minus, plus, quantity });
  }

  function changeQuantity(id, delta) {
    cart.set(id, (cart.get(id) || 0) + delta);
    renderCart();
  }

  function renderCart() {
    let total = 0;
    const lines = [];
    const locked = Boolean(state.pending);
    for (const { item, quantity, minus, plus } of menuRows) {
      const count = cart.get(item.id) || 0;
      quantity.value = count;
      minus.disabled = locked || count === 0;
      plus.disabled = locked || count === 20;
      if (count > 0) {
        const subtotal = item.price_cents * count;
        total += subtotal;
        const line = node("li");
        line.append(node("span", `${item.name} × ${count}`), node("span", money(subtotal)));
        lines.push(line);
      }
    }
    byId("basket-lines").replaceChildren(...lines);
    const empty = byId("basket-empty");
    empty.hidden = lines.length > 0;
    empty.textContent = locked ? "已保留这次提交。" : "请先选择菜品。";
    byId("total").textContent = money(total);
    note.readOnly = locked;
    byId("submit").hidden = locked;
    byId("submit").disabled = sending || lines.length === 0;
    byId("retry").hidden = !locked;
    byId("retry").disabled = sending;
    byId("retry").textContent = sending ? "正在确认…" : "重试确认同一单";
    updateAssist();
  }

  async function loadMenu() {
    byId("reload-menu").hidden = true;
    message(byId("menu-message"), "正在读取菜单…");
    try {
      const menu = preview ? previewMenu : await api("/api/menu");
      menu.forEach(addMenuRow);
      message(byId("menu-message"), "");
      renderCart();
    } catch {
      message(byId("menu-message"), "菜单暂时无法读取，请重试。");
      byId("reload-menu").hidden = false;
    }
  }

  const statusCopy = {
    pending: "已提交，等待派送员接单",
    accepted: "派送员已接单",
    rejected: "派送员已拒单",
    completed: "订单已送达",
    demo: "演示订单已生成",
  };

  function renderTracking() {
    const latest = state.latest;
    if (!latest) return;
    byId("tracking").hidden = false;
    byId("order-number").textContent = latest.order_number;
    message(byId("order-status"), statusCopy[latest.status], latest.status);
    message(byId("tracking-detail"), `订单金额 ${money(latest.total_cents)}`);
  }

  async function pollStatus() {
    const latest = state.latest;
    if (preview || polling || !latest || ["completed", "rejected"].includes(latest.status)) return;
    polling = true;
    try {
      const result = await api(`/api/orders/${encodeURIComponent(latest.order_number)}`, {
        headers: { Authorization: `Bearer ${latest.lookup_token}` },
      });
      if (latest === state.latest) {
        Object.assign(latest, result);
        message(byId("poll-message"), "");
        renderTracking();
      }
    } catch {
      if (latest === state.latest) message(byId("poll-message"), "暂时无法刷新进度，稍后会重试。");
    } finally {
      polling = false;
    }
  }

  byId("basket").addEventListener("submit", async event => {
    event.preventDefault();
    if (sending) return;
    const feedback = byId("submit-message");
    if (!state.pending) {
      const items = [...cart].filter(([, quantity]) => quantity > 0).map(([menu_id, quantity]) => ({ menu_id, quantity }));
      if (items.length === 0) return;
      const checked = delivery.validateContact(readContact());
      if (!checked.contact) {
        const input = contactFields[checked.key];
        input.setAttribute("aria-invalid", "true");
        message(feedback, checked.message, "error");
        input.focus();
        return;
      }
      if (preview) {
        const total_cents = previewMenu.reduce((sum, item) => sum + item.price_cents * (cart.get(item.id) || 0), 0);
        state.latest = { order_number: `DEMO-${String(++demoCount).padStart(4, "0")}`, total_cents, status: "demo" };
        resetDraft();
        renderCart();
        renderTracking();
        byId("tracking").scrollIntoView({ block: "nearest" });
        return;
      }
      try {
        const stored = readSaved();
        if (stored.pending) {
          state = stored;
          restorePending();
          renderCart();
          message(feedback, "此浏览器已有一笔待确认订单，请先确认同一单。", "warning");
          return;
        }
        const request_id = Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, "0")).join("");
        save({ ...stored, pending: { request_id, items, note: note.value, contact: checked.contact } });
      } catch {
        message(feedback, "浏览器无法保存下单凭证。请允许本地存储后重试。", "error");
        return;
      }
    }
    sending = true;
    const attempt = state.pending;
    renderCart();
    message(feedback, "正在联系店家…");
    try {
      const order = await api("/api/orders", json(attempt));
      if (!order?.order_number || !/^[A-Za-z0-9_-]{43}$/.test(order.lookup_token)) throw new Error("订单回包无效");
      const stored = readSaved();
      const next = delivery.resolveAttempt(stored, attempt.request_id, order);
      if (next) save(next);
      else state = stored;
      resetDraft();
      if (state.pending) {
        restorePending();
        message(feedback, "还有一笔订单待确认。", "warning");
      }
      message(byId("poll-message"), "");
      renderTracking();
      byId("tracking").scrollIntoView({ block: "nearest" });
    } catch (error) {
      if (error.status === 422) {
        try {
          const stored = readSaved();
          const next = delivery.resolveAttempt(stored, attempt.request_id);
          if (next) {
            save(next);
            message(feedback, `${error.message} 修改后可重新提交。`, "error");
          } else {
            state = stored;
            restorePending();
            message(feedback, state.pending ? "还有一笔订单待确认。" : "", "warning");
          }
        } catch {
          message(feedback, "浏览器无法更新下单记录。请允许本地存储后重试。", "error");
        }
      } else if (error.status === 409) {
        message(feedback, `暂未确认。${error.message}，请联系店员核对。`, "error");
      } else {
        message(feedback, "暂未确认。可重试确认同一单，刷新页面后也会保留这次提交。", "warning");
      }
    } finally {
      sending = false;
      renderCart();
    }
  });

  function resetDraft() {
    cart.clear();
    note.value = "";
    transcript.value = "";
    showContact(null);
    byId("delivery-assist").open = false;
    message(byId("submit-message"), "");
    message(byId("delivery-status"), "");
  }

  if (state.pending) {
    restorePending();
    message(byId("submit-message"), "暂未确认。可重试确认同一单。", "warning");
  }
  byId("reload-menu").addEventListener("click", loadMenu);
  renderCart();
  renderTracking();
  loadMenu();
  pollStatus();
  if (!preview) setInterval(pollStatus, 3000);
}());
