const { getApiOrigin } = require("../../config.js");
const orders = require("../../services/orders.js");
const delivery = require("../../services/delivery.js");

const emptyContact = () => ({ name: "", phone: "", address: "" });

const statusText = {
  pending: "已提交，等待派送员接单",
  accepted: "派送员已接单",
  rejected: "派送员已拒单",
  completed: "订单已送达",
};

function money(cents) {
  return `¥${(cents / 100).toFixed(2)}`;
}

function checkOrder(order) {
  if (!order || !/^WM-\d+$/.test(order.order_number) || !Object.prototype.hasOwnProperty.call(statusText, order.status)
      || !Number.isSafeInteger(order.total_cents) || order.total_cents < 0) {
    throw new Error("订单回包格式不正确");
  }
}

Page({
  data: {
    menu: [],
    lines: [],
    total: "¥0.00",
    note: "",
    contact: emptyContact(),
    contactFocus: "",
    checkoutOpen: false,
    contactReady: false,
    canSubmitDirect: false,
    assistOpen: true,
    transcript: "",
    deliveryMessage: "",
    sending: false,
    pending: false,
    feedback: "",
    dockFeedback: "",
    menuMessage: "正在读取菜单…",
    menuRetry: false,
    tracking: null,
    progressError: "",
  },

  onLoad() {
    this.items = [];
    this.quantities = new Map();
    this.orderState = { pending: null, latest: null };
    try {
      this.origin = getApiOrigin();
    } catch (error) {
      this.setData({ menuMessage: error.message || "请更新微信后再试。" });
      return;
    }
    this.storageKey = `xiaozhao-orders-v1:${this.origin}`;
    try {
      this.orderState = this.readSaved();
    } catch {
      this.origin = null;
      this.setData({ menuMessage: "暂时无法读取设备上的下单记录，请重新打开小程序。" });
      return;
    }

    this.confirmedContact = this.orderState.lastContact;
    const pending = this.orderState.pending;
    if (pending) {
      this.fillPending(pending);
      this.setData({ feedback: "暂未确认。可重试确认同一单。" });
    } else this.fillPending(null);
    this.updateCart();
    this.updateTracking();
    this.loadMenu();
  },

  onShow() {
    if (!this.origin) return;
    this.refreshProgress();
    this.progressTimer = setInterval(() => this.refreshProgress(), 3000);
  },

  onHide() {
    clearInterval(this.progressTimer);
  },

  onUnload() {
    this.onHide();
    this.unloaded = true;
  },

  save(next) {
    wx.setStorageSync(this.storageKey, next);
    this.orderState = next;
  },

  readSaved() {
    return wx.getStorageSync(this.storageKey) || { pending: null, latest: null };
  },

  fillPending(pending) {
    this.quantities = new Map((pending?.items || []).map(line => [line.menu_id, line.quantity]));
    const contact = pending?.contact || this.orderState.lastContact || emptyContact();
    this.setData({ note: pending?.note || "" });
    this.setContact(contact);
  },

  setContact(contact) {
    const canSubmitDirect = delivery.isConfirmedContact(contact, this.confirmedContact);
    const contactReady = Boolean(delivery.validateContact(contact).contact);
    this.setData({ contact, contactReady, canSubmitDirect });
  },

  openCheckout() {
    this.setData({ checkoutOpen: true });
  },

  closeCheckout() {
    this.setData({ checkoutOpen: false, contactFocus: "" });
  },

  checkContact(options) {
    const checked = delivery.validateContact(this.data.contact, options);
    if (checked.contact) return checked.contact;
    this.setData({ checkoutOpen: true, feedback: checked.message, contactFocus: checked.key });
    return null;
  },

  confirmCheckout() {
    if (!this.data.checkoutOpen || this.data.sending || this.orderState.pending) return;
    const contact = this.checkContact();
    if (!contact) return;
    this.confirmedContact = contact;
    this.setContact(contact);
    this.setData({ feedback: "" });
    this.closeCheckout();
  },

  ignoreTouchMove() {},

  beginCheckout() {
    if (this.data.sending) return;
    if (!this.orderState.pending) {
      if (!this.data.lines.length) {
        this.setData({ dockFeedback: delivery.emptyCartMessage });
        return;
      }
      if (this.data.canSubmitDirect) return this.submitOrder();
      if (!this.checkContact({ addressFirst: true })) return;
    }
    this.openCheckout();
  },

  async loadMenu() {
    if (!this.origin || this.menuLoading) return;
    this.menuLoading = true;
    this.setData({ menuRetry: false, menuMessage: "正在读取菜单…" });
    try {
      const items = await orders.readMenu(this.origin);
      if (this.unloaded) return;
      if (!Array.isArray(items)) throw new Error("菜单回包格式不正确");
      this.items = items;
      this.setData({ menuMessage: items.length ? "" : "暂时没有可点的菜品。" });
      this.updateCart();
    } catch {
      if (!this.unloaded) this.setData({ menuRetry: true, menuMessage: "菜单暂时无法读取，请重试。" });
    } finally {
      this.menuLoading = false;
    }
  },

  changeQuantity(event) {
    if (this.data.sending || this.orderState.pending) return;
    const { id, delta } = event.currentTarget.dataset;
    const quantity = Math.max(0, Math.min(20, (this.quantities.get(id) || 0) + Number(delta)));
    this.quantities.set(id, quantity);
    this.updateCart();
  },

  updateCart() {
    const lines = [];
    let total = 0;
    const menu = this.items.map(item => {
      const quantity = this.quantities.get(item.id) || 0;
      if (quantity > 0) {
        const subtotal = item.price_cents * quantity;
        lines.push({ id: item.id, name: item.name, quantity, subtotal: money(subtotal) });
        total += subtotal;
      }
      return { ...item, quantity, price: money(item.price_cents) };
    });
    this.setData({
      menu, lines, total: money(total), pending: Boolean(this.orderState.pending),
      dockFeedback: lines.length ? "" : this.data.dockFeedback,
    });
  },

  changeNote(event) {
    this.setData({ note: event.detail.value });
  },

  changeContact(event) {
    const { field } = event.currentTarget.dataset;
    this.setContact({ ...this.data.contact, [field]: event.detail.value });
    if (this.data.contactFocus === field) this.setData({ feedback: "" });
    this.setData({ contactFocus: "" });
  },

  toggleDeliveryAssist() {
    this.setData({ assistOpen: !this.data.assistOpen });
  },

  changeTranscript(event) {
    this.setData({ transcript: event.detail.value });
  },

  organizeDelivery() {
    if (this.data.pending || this.data.sending) return;
    if (!this.data.transcript.trim()) {
      this.setData({ deliveryMessage: "请先输入收货信息原文。" });
      return;
    }
    const organized = delivery.fillDeliveryFields(this.data.contact, this.data.transcript);
    this.setContact(organized.contact);
    if (this.data.contactFocus) this.setData({ feedback: "", contactFocus: "" });
    this.setData({ deliveryMessage: organized.message });
  },

  updateTracking() {
    const latest = this.orderState.latest;
    if (!latest) return;
    this.setData({
      tracking: { number: latest.order_number, status: statusText[latest.status], amount: money(latest.total_cents) },
      progressError: "",
    });
  },

  async refreshProgress() {
    const latest = this.orderState.latest;
    if (this.polling || !latest || latest.status === "completed" || latest.status === "rejected") return;
    this.polling = true;
    try {
      const result = await orders.readOrder(this.origin, latest);
      checkOrder(result);
      if (!this.unloaded && latest === this.orderState.latest) {
        Object.assign(latest, result);
        this.updateTracking();
      }
    } catch {
      if (!this.unloaded && latest === this.orderState.latest) {
        this.setData({ progressError: "暂时无法刷新进度，稍后会重试。" });
      }
    } finally {
      this.polling = false;
    }
  },

  async submitOrder() {
    if (this.data.sending || !this.origin || (!this.orderState.pending && !this.data.lines.length)) return;
    let contact;
    if (!this.orderState.pending) {
      if (!this.data.canSubmitDirect) {
        this.openCheckout();
        return;
      }
      contact = this.checkContact();
      if (!contact) return;
    }
    this.setData({ sending: true, feedback: "正在确认订单…" });
    let attempt;
    try {
      if (!this.orderState.pending) {
        const items = this.data.lines.map(line => ({ menu_id: line.id, quantity: line.quantity }));
        const note = this.data.note;
        const request_id = await orders.randomRequestId();
        const stored = this.readSaved();
        if (stored.pending) {
          this.orderState = stored;
          if (!this.unloaded) {
            this.fillPending(stored.pending);
            this.setData({ checkoutOpen: true, feedback: "已有一笔待确认订单，请先确认同一单。" });
          }
          return;
        }
        this.save({ ...stored, pending: { request_id, items, note, contact } });
        if (!this.unloaded) this.updateCart();
      }

      attempt = this.orderState.pending;
      const result = await orders.createOrder(this.origin, attempt);
      checkOrder(result);
      if (!/^[A-Za-z0-9_-]{43}$/.test(result.lookup_token)) throw new Error("查询凭证不正确");
      const stored = this.readSaved();
      const next = delivery.resolveAttempt(stored, attempt.request_id, result);
      if (next) this.save(next);
      else this.orderState = stored;
      if (!this.unloaded) {
        this.confirmedContact = this.orderState.lastContact;
        this.fillPending(this.orderState.pending);
        this.setData({
          checkoutOpen: Boolean(this.orderState.pending),
          transcript: "", deliveryMessage: "", assistOpen: true, contactFocus: "",
          feedback: this.orderState.pending ? "还有一笔订单待确认。" : "",
        });
        this.updateTracking();
        wx.pageScrollTo({ scrollTop: 0, duration: 180 });
      }
    } catch (error) {
      let feedback = "暂未确认。请重试确认同一单，重新打开页面也会保留这次提交。";
      if (!attempt) {
        feedback = "无法保存下单凭证。请重新打开小程序后再试。";
      } else if (error.status === 422) {
        try {
          const stored = this.readSaved();
          const next = delivery.resolveAttempt(stored, attempt.request_id);
          if (next) {
            this.save(next);
            feedback = `${error.message} 修改后可重新提交。`;
          } else {
            this.orderState = stored;
            if (!this.unloaded) this.fillPending(stored.pending);
            feedback = stored.pending ? "还有一笔订单待确认。" : "";
          }
        } catch {
          feedback = "无法更新本地下单记录，请重新打开小程序后重试确认。";
        }
      } else if (error.status === 409) {
        feedback = `暂未确认。${error.message}，请联系店家核对。`;
      }
      if (!this.unloaded) this.setData({ checkoutOpen: Boolean(feedback), feedback });
    } finally {
      if (!this.unloaded) {
        this.setData({ sending: false });
        this.updateCart();
      }
    }
  },
});
