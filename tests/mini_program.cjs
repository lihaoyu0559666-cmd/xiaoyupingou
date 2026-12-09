const assert = require("node:assert/strict");
const { randomBytes } = require("node:crypto");
const { setTimeout: delay } = require("node:timers/promises");
const delivery = require("../wechat/miniprogram/services/delivery.js");

const [service, staffAuth] = process.argv.slice(2);
const simulator = "http://127.0.0.1:8000";
const storage = new Map();
const submissions = [];
let environment = "develop";
let platform = "devtools";
let lostResponse = null;
let pageDefinition;

global.Page = definition => { pageDefinition = definition; };
global.wx = {
  getAccountInfoSync: () => ({ miniProgram: { envVersion: environment } }),
  getDeviceInfo: () => ({ platform }),
  getStorageSync: key => structuredClone(storage.get(key)),
  setStorageSync: (key, state) => storage.set(key, structuredClone(state)),
  getRandomValues: options => options.success({ randomValues: Uint8Array.from(randomBytes(options.length)).buffer }),
  pageScrollTo() {},
  async request(options) {
    try {
      const url = new URL(options.url);
      assert.equal(url.origin, simulator);
      const response = await fetch(service + url.pathname, {
        method: options.method,
        headers: options.header,
        body: options.data && JSON.stringify(options.data),
      });
      const data = await response.json();
      if (options.method === "POST") {
        submissions.push({ payload: options.data, result: data, status: response.status });
        if (!lostResponse) {
          assert.equal(response.status, 201);
          lostResponse = data;
          options.fail({ errMsg: "request:fail simulated response loss after commit" });
          return;
        }
      }
      options.success({ data, statusCode: response.status });
    } catch (error) {
      options.fail(error);
    }
  },
};

async function loadPage() {
  const page = {
    ...pageDefinition,
    data: structuredClone(pageDefinition.data),
    setData(patch) { Object.assign(this.data, patch); },
  };
  page.onLoad();
  const deadline = Date.now() + 3000;
  while (page.menuLoading && Date.now() < deadline) await delay(20);
  assert.equal(page.data.menuMessage, "");
  return page;
}

async function verify() {
  const { getApiOrigin } = require("../wechat/miniprogram/config.js");
  for (const version of ["trial", "release"]) {
    environment = version;
    assert.throws(getApiOrigin, /HTTPS/);
  }
  environment = "develop";
  platform = "ios";
  assert.throws(getApiOrigin, /HTTPS/);
  platform = "devtools";

  require("../wechat/miniprogram/pages/order/index.js");
  const emptyCart = await loadPage();
  emptyCart.openCheckout();
  emptyCart.changeTranscript({ detail: { value: delivery.sample } });
  emptyCart.organizeDelivery();
  emptyCart.confirmCheckout();
  assert.equal(emptyCart.data.checkoutOpen, false);
  assert.equal(emptyCart.data.canSubmitDirect, true);
  await emptyCart.beginCheckout();
  assert.match(emptyCart.data.dockFeedback, /请先选购商品再下单/);
  await emptyCart.submitOrder();
  assert.equal(submissions.length, 0);
  emptyCart.onUnload();
  let page = await loadPage();
  assert.equal(page.data.assistOpen, true);
  page.beginCheckout();
  assert.equal(page.data.checkoutOpen, false);
  assert.match(page.data.dockFeedback, /请先选购商品再下单/);
  page.openCheckout();
  page.confirmCheckout();
  assert.equal(page.data.checkoutOpen, true);
  await page.submitOrder();
  assert.equal(submissions.length, 0);
  page.closeCheckout();
  const item = page.data.menu[0];
  page.changeQuantity({ currentTarget: { dataset: { id: item.id, delta: 1 } } });
  page.changeQuantity({ currentTarget: { dataset: { id: item.id, delta: 1 } } });
  assert.equal(page.data.dockFeedback, "");
  page.changeNote({ detail: { value: "小程序验证，少辣" } });
  await page.beginCheckout();
  assert.equal(page.data.checkoutOpen, true);
  assert.match(page.data.feedback, /请填写详细地址/);
  assert.equal(submissions.length, 0);
  page.confirmCheckout();
  assert.equal(submissions.length, 0);
  assert.equal(page.data.checkoutOpen, true);
  assert.match(page.data.feedback, /姓名/);
  page.changeTranscript({ detail: { value: delivery.sample } });
  page.organizeDelivery();
  assert.deepEqual(page.data.contact, {
    name: "林小满", phone: "13800001234", address: "杭州市西湖区示例路18号2幢502室",
  });
  page.confirmCheckout();
  assert.equal(page.data.checkoutOpen, false);
  assert.equal(submissions.length, 0);
  await page.beginCheckout();
  assert.equal(page.data.pending, true);
  assert.match(page.data.feedback, /暂未确认/);
  assert.match(submissions[0].payload.request_id, /^[0-9a-f]{64}$/);

  page.onUnload();
  page = await loadPage();
  assert.equal(page.data.pending, true);
  assert.equal(page.data.note, "小程序验证，少辣");
  assert.deepEqual(page.data.contact, submissions[0].payload.contact);
  assert.equal(submissions.length, 1);
  await page.submitOrder();
  assert.deepEqual(submissions[0].payload, submissions[1].payload);
  assert.equal(submissions[1].status, 200);
  assert.equal(submissions[1].result.lookup_token, lostResponse.lookup_token);
  assert.equal(page.data.tracking.number, lostResponse.order_number);
  assert.equal(page.data.tracking.status, "已提交，等待派送员接单");
  assert.equal(page.data.tracking.amount, `¥${(item.price_cents * 2 / 100).toFixed(2)}`);
  assert.equal(page.data.checkoutOpen, false);
  assert.equal(page.data.canSubmitDirect, true);
  assert.equal(page.data.assistOpen, true);

  const headers = { Authorization: staffAuth, "Content-Type": "application/json" };
  const staffOrders = await (await fetch(service + "/api/staff/orders", { headers })).json();
  assert.equal(staffOrders.length, 1);
  assert.deepEqual(staffOrders[0].contact, submissions[0].payload.contact);
  const url = service + `/api/staff/orders/${staffOrders[0].id}/status`;
  for (const [status, label] of [["accepted", "派送员已接单"], ["completed", "订单已送达"]]) {
    const response = await fetch(url, { method: "POST", headers, body: JSON.stringify({ status }) });
    assert.equal(response.status, 200);
    await page.refreshProgress();
    assert.equal(page.data.tracking.status, label);
  }
  page.onUnload();
  page = await loadPage();
  assert.deepEqual(page.data.contact, submissions[0].payload.contact);
  page.changeQuantity({ currentTarget: { dataset: { id: item.id, delta: 1 } } });
  page.openCheckout();
  page.changeContact({ currentTarget: { dataset: { field: "address" } }, detail: { value: "" } });
  page.closeCheckout();
  await page.beginCheckout();
  assert.equal(page.data.checkoutOpen, true);
  page.confirmCheckout();
  assert.match(page.data.feedback, /地址/);
  assert.equal(submissions.length, 2);
  page.changeContact({ currentTarget: { dataset: { field: "address" } }, detail: { value: "示例路20号" } });
  page.closeCheckout();
  await page.beginCheckout();
  assert.equal(page.data.checkoutOpen, true);
  page.confirmCheckout();
  assert.equal(page.data.checkoutOpen, false);
  assert.equal(submissions.length, 2);
  await page.beginCheckout();
  assert.equal(submissions[2].payload.contact.address, "示例路20号");
  page.onUnload();
  await verifyOutOfOrderResponses();
  console.log("Mini Program logic: new order, lost response, reopening, idempotent retry, accepted and delivered.");
}

async function verifyOutOfOrderResponses() {
  storage.clear();
  const requests = [];
  const realRequest = wx.request;
  wx.request = options => {
    if (options.method === "POST") requests.push(options);
    else return realRequest(options);
  };
  try {
    const select = page => {
      page.changeQuantity({ currentTarget: { dataset: { id: page.data.menu[0].id, delta: 1 } } });
      page.changeTranscript({ detail: { value: delivery.sample } });
      page.organizeDelivery();
    };
    const first = await loadPage();
    select(first);
    first.openCheckout();
    first.confirmCheckout();
    const delayed = first.submitOrder();
    await Promise.resolve();
    first.onUnload();
    const second = await loadPage();
    const retry = second.submitOrder();
    assert.equal(requests[0].data.request_id, requests[1].data.request_id);
    requests[1].success({ statusCode: 200, data: lostResponse });
    await retry;

    select(second);
    second.openCheckout();
    second.confirmCheckout();
    const newer = second.submitOrder();
    await Promise.resolve();
    requests[0].success({ statusCode: 201, data: lostResponse });
    await delayed;
    requests[2].fail({ errMsg: "request:fail newer response lost" });
    await newer;
    const reopened = await loadPage();
    assert.equal(reopened.orderState.pending.request_id, requests[2].data.request_id);
    assert.equal(reopened.data.pending, true);
    reopened.onUnload();
  } finally {
    wx.request = realRequest;
  }
}

verify().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
