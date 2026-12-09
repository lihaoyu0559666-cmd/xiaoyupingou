(function () {
  const money = cents => `¥${(cents / 100).toFixed(2)}`;

  function node(tag, text, className) {
    const element = document.createElement(tag);
    if (text !== undefined) element.textContent = text;
    if (className) element.className = className;
    return element;
  }

  function message(element, text, kind = "") {
    if (element.textContent !== text) element.textContent = text;
    element.hidden = !text;
    element.dataset.kind = kind;
  }

  class ApiError extends Error {
    constructor(status, detail) {
      super(typeof detail === "string" ? detail : "请求未通过，请检查填写内容。");
      this.status = status;
    }
  }

  async function api(path, options = {}) {
    const response = await fetch(path, { signal: AbortSignal.timeout(7000), ...options });
    if (!response.ok) {
      const body = await response.json().catch(() => null);
      throw new ApiError(response.status, body?.detail);
    }
    return response.json();
  }

  const json = body => ({
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

  globalThis.TakeoutUI = { money, node, message, api, json };
}());
