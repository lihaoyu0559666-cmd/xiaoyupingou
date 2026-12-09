(function () {
  const { api, json, message, money, node } = globalThis.TakeoutUI;
  const delivery = globalThis.DeliveryForm;

  const storageKey = "xiaozhao-customer-v1";
  const byId = id => document.getElementById(id);
  const basket = byId("basket");
  const sheet = byId("checkout-sheet");
  const mobile = matchMedia("(max-width: 740px)");
  const mobileSubmit = byId("mobile-submit");
  const checkoutHint = byId("checkout-hint");
  const submitButton = byId("submit");
  const confirmButton = byId("confirm-details");
  const feedback = byId("submit-message");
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
  let demo;
  let state = emptyState();
  try {
    if (!preview) state = readSaved();
  } catch {
    // The submit handler reports storage failures before sending an order.
  }
  let confirmedContact = state.lastContact;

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

  function openDetails() {
    if (mobile.matches && !sheet.open) sheet.showModal();
  }

  function placeBasket() {
    byId("mobile-basket").hidden = !mobile.matches;
    if (!mobile.matches && sheet.open) sheet.close();
    (mobile.matches ? sheet : byId("desktop-basket")).append(basket);
    renderCart();
  }

  function canSkipDetails() {
    return delivery.isConfirmedContact(readContact(), confirmedContact);
  }

  function checkContact({ addressFirst = false, moveFocus = true } = {}) {
    const checked = delivery.validateContact(readContact(), { addressFirst });
    if (checked.contact) return checked.contact;
    openDetails();
    const input = contactFields[checked.key];
    input.setAttribute("aria-invalid", "true");
    message(feedback, checked.message, "error");
    if (moveFocus) input.focus();
    return null;
  }

  function confirmDetails() {
    if (confirmButton.disabled || (mobile.matches && !sheet.open)) return;
    const contact = checkContact();
    if (!contact) return;
    confirmedContact = contact;
    showContact(contact);
    if (sheet.open) {
      message(feedback, "");
      sheet.close();
      mobileSubmit.focus();
    } else {
      message(feedback, "收货信息已确认。", "confirmed");
    }
    updateCheckoutActions();
  }

  mobile.addEventListener("change", placeBasket);
  byId("open-details").addEventListener("click", openDetails);
  byId("close-details").addEventListener("click", () => sheet.close());
  confirmButton.addEventListener("click", confirmDetails);
  mobileSubmit.addEventListener("click", () => {
    if (state.pending) {
      openDetails();
    } else if (!hasCartItems()) {
      message(checkoutHint, delivery.emptyCartMessage, "warning");
    } else if (!canSkipDetails()) {
      openDetails();
      checkContact({ addressFirst: true, moveFocus: false });
    } else {
      basket.requestSubmit();
    }
  });

  function restorePending() {
    cart.clear();
    for (const { menu_id, quantity } of state.pending?.items || []) cart.set(menu_id, quantity);
    note.value = state.pending?.note || "";
    showContact(state.pending?.contact);
  }

  for (const input of Object.values(contactFields)) {
    input.addEventListener("input", () => {
      if (input.getAttribute("aria-invalid") === "true") message(feedback, "");
      input.removeAttribute("aria-invalid");
      updateCheckoutActions();
    });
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
    if (basket.querySelector('[aria-invalid="true"]')) message(feedback, "");
    showContact(organized.contact);
    updateCheckoutActions();
    message(byId("delivery-status"), organized.message);
  });

  if (preview) {
    byId("page-mode").textContent = "静态演示";
    byId("page-description").textContent = "请使用示例收货信息。下单后切换到派送演示，即可看见接单消息。";
    byId("connected-order-link").hidden = standalonePreview;
    byId("submit").textContent = "发送演示订单";
    byId("sample").hidden = false;
    byId("sample").addEventListener("click", () => {
      transcript.value = delivery.sample;
      message(byId("delivery-status"), "示例已填入原文，点击整理并填入。");
    });
  }

  function makeStepper(item) {
    const stepper = node("div", undefined, "stepper");
    const minus = node("button", "−");
    const plus = node("button", "+");
    minus.type = plus.type = "button";
    minus.setAttribute("aria-label", `减少${item.name}`);
    plus.setAttribute("aria-label", `增加${item.name}`);
    const quantity = node("output", "0");
    quantity.setAttribute("aria-label", `${item.name}数量`);
    stepper.append(minus, quantity, plus);
    minus.addEventListener("click", () => changeQuantity(item.id, -1));
    plus.addEventListener("click", () => changeQuantity(item.id, 1));
    return { stepper, minus, plus, quantity };
  }

  function addMenuRow(item) {
    const row = node("li", undefined, "menu-row");
    const info = node("div");
    info.append(node("h3", item.name), node("p", item.description, "muted"));
    const menuControl = makeStepper(item);
    row.append(info, node("span", money(item.price_cents), "menu-price"), menuControl.stepper);
    byId("menu").append(row);

    const basketControl = makeStepper(item);
    const line = node("li");
    const price = node("span");
    const details = node("div", undefined, "basket-item");
    details.append(node("strong", item.name), price);
    line.append(details, basketControl.stepper);
    byId("basket-lines").append(line);
    menuRows.push({ item, controls: [menuControl, basketControl], line, price });
  }

  function changeQuantity(id, delta) {
    cart.set(id, (cart.get(id) || 0) + delta);
    renderCart();
  }

  function hasCartItems() {
    return menuRows.some(({ item }) => cart.get(item.id) > 0);
  }

  function updateCheckoutActions() {
    const confirmed = canSkipDetails();
    const hasItems = hasCartItems();
    if (!confirmed && feedback.dataset.kind === "confirmed") message(feedback, "");
    if (hasItems) {
      message(checkoutHint, "");
      if (feedback.dataset.kind === "empty-cart") message(feedback, "");
    }
    mobileSubmit.classList.toggle("awaiting-input", !state.pending && (!hasItems || !delivery.validateContact(readContact()).contact));
    mobileSubmit.textContent = sending ? "正在确认…" : state.pending ? "确认待处理订单"
      : hasItems && confirmed ? (preview ? "发送演示订单" : "提交测试订单") : "去下单";
  }

  function renderCart() {
    let total = 0;
    const hasItems = hasCartItems();
    const locked = Boolean(state.pending);
    for (const { item, controls, line, price } of menuRows) {
      const count = cart.get(item.id) || 0;
      for (const { quantity, minus, plus } of controls) {
        quantity.value = count;
        minus.disabled = locked || count === 0;
        plus.disabled = locked || count === 20;
      }
      line.hidden = count === 0;
      const subtotal = item.price_cents * count;
      price.textContent = money(subtotal);
      total += subtotal;
    }
    const empty = byId("basket-empty");
    empty.hidden = hasItems;
    empty.textContent = locked ? "已保留这次提交。" : "请先选择菜品。";
    byId("total").textContent = money(total);
    byId("mobile-total").textContent = money(total);
    mobileSubmit.disabled = sending;
    updateCheckoutActions();
    note.readOnly = locked;
    submitButton.hidden = locked;
    submitButton.disabled = sending;
    submitButton.classList.toggle("awaiting-input", !hasItems);
    confirmButton.hidden = locked;
    confirmButton.disabled = sending || locked;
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

  basket.addEventListener("submit", async event => {
    event.preventDefault();
    if (sending) return;
    if (!state.pending) {
      const items = [...cart].filter(([, quantity]) => quantity > 0).map(([menu_id, quantity]) => ({ menu_id, quantity }));
      if (items.length === 0) {
        if (mobile.matches && sheet.open) confirmDetails();
        else message(mobile.matches ? checkoutHint : feedback, delivery.emptyCartMessage, mobile.matches ? "warning" : "empty-cart");
        return;
      }
      if (mobile.matches && sheet.open) {
        confirmDetails();
        return;
      }
      if (mobile.matches && !canSkipDetails()) {
        openDetails();
        return;
      }
      const contact = checkContact();
      if (!contact) return;
      if (preview) {
        const selected = previewMenu.filter(item => cart.get(item.id) > 0);
        const total = selected.reduce((sum, item) => sum + item.price_cents * cart.get(item.id), 0);
        state.latest = demo.create(selected.map(item => ({ name: item.name, quantity: cart.get(item.id) })), total);
        state.lastContact = contact;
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
          openDetails();
          message(feedback, "此浏览器已有一笔待确认订单，请先确认同一单。", "warning");
          return;
        }
        const request_id = Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, "0")).join("");
        save({ ...stored, pending: { request_id, items, note: note.value, contact } });
      } catch {
        openDetails();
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
        openDetails();
        message(feedback, "还有一笔订单待确认。", "warning");
      }
      message(byId("poll-message"), "");
      renderTracking();
      byId("tracking").scrollIntoView({ block: "nearest" });
    } catch (error) {
      openDetails();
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
    confirmedContact = state.lastContact;
    showContact(confirmedContact);
    if (sheet.open) sheet.close();
    byId("delivery-assist").open = true;
    message(feedback, "");
    message(byId("delivery-status"), "");
  }

  if (state.pending) {
    restorePending();
    message(feedback, "暂未确认。可重试确认同一单。", "warning");
  } else showContact(state.lastContact);
  if (preview) {
    demo = globalThis.TakeoutDemo.start(orders => {
      const current = orders.find(order => order.order_number === state.latest?.order_number);
      if (current) {
        state.latest = current;
        renderTracking();
      }
    });
  }
  placeBasket();
  byId("reload-menu").addEventListener("click", loadMenu);
  renderTracking();
  loadMenu();
  pollStatus();
  if (!preview) setInterval(pollStatus, 3000);
}());
