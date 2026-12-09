function request(origin, path, options = {}) {
  return new Promise((resolve, reject) => {
    wx.request({
      url: origin + path,
      method: "GET",
      dataType: "json",
      timeout: 7000,
      ...options,
      success(response) {
        if (response.statusCode >= 200 && response.statusCode < 300) {
          resolve(response.data);
          return;
        }
        const detail = response.data && response.data.detail;
        const error = new Error(typeof detail === "string" ? detail : "请求未通过，请检查填写内容。");
        error.status = response.statusCode;
        reject(error);
      },
      fail: reject,
    });
  });
}

function readMenu(origin) {
  return request(origin, "/api/menu");
}

function createOrder(origin, data) {
  return request(origin, "/api/orders", {
    method: "POST",
    data,
    header: { "content-type": "application/json" },
  });
}

function readOrder(origin, order) {
  return request(origin, `/api/orders/${encodeURIComponent(order.order_number)}`, {
    header: { Authorization: `Bearer ${order.lookup_token}` },
  });
}

function randomRequestId() {
  return new Promise((resolve, reject) => {
    wx.getRandomValues({
      length: 32,
      success({ randomValues }) {
        const bytes = new Uint8Array(randomValues);
        if (bytes.length !== 32) {
          reject(new Error("随机凭证生成失败"));
          return;
        }
        const hex = Array.from(bytes, byte => ("0" + byte.toString(16)).slice(-2)).join("");
        resolve(hex);
      },
      fail: reject,
    });
  });
}

module.exports = { readMenu, createOrder, readOrder, randomRequestId };
