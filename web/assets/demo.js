(function () {
  const { money, node, message } = globalThis.TakeoutUI;
  const storageKey = "xiaoyupingou-demo-orders-v1";
  const labels = { pending: "待接单", accepted: "已接单", rejected: "已拒单", completed: "已送达" };
  const actions = {
    pending: [["accepted", "接单"], ["rejected", "拒单"]],
    accepted: [["completed", "标记送达"]],
  };

  function start(onOrders) {
    const byId = id => document.getElementById(id);
    const desk = byId("demo-desk");
    const alert = byId("demo-desk-alert");
    const list = byId("demo-desk-orders");
    const count = byId("demo-pending-count");
    let orders = [];

    function read() {
      try {
        const saved = JSON.parse(localStorage.getItem(storageKey));
        if (Array.isArray(saved)) orders = saved;
      } catch {
        // A private browsing configuration may limit the demo to this tab.
      }
      return orders;
    }

    function render() {
      const pending = orders.filter(order => order.status === "pending").length;
      count.textContent = pending;
      count.hidden = pending === 0;
      message(alert, pending ? `收到 ${pending} 笔待接单的演示订单` : "", "warning");
      list.replaceChildren(...(orders.length ? orders.map(ticket) : [node("p", "等待顾客提交演示订单。", "empty-panel")]));
      onOrders(orders);
    }

    function save(next) {
      orders = next;
      try {
        localStorage.setItem(storageKey, JSON.stringify(next));
      } catch {
        // The two roles are still usable in this tab.
      }
      render();
    }

    function ticket(order) {
      const card = node("article", undefined, "staff-order");
      card.dataset.state = order.status;
      const header = node("div", undefined, "staff-order-header");
      header.append(node("h2", order.order_number), node("span", labels[order.status], "status-label"));
      const lines = node("ul", undefined, "basket-lines");
      for (const line of order.lines) lines.append(node("li", `${line.name} × ${line.quantity}`));
      const footer = node("div", undefined, "staff-order-footer");
      footer.append(node("strong", money(order.total_cents)));
      const controls = node("div", undefined, "actions");
      for (const [status, label] of actions[order.status] || []) {
        const button = node("button", label, status === "rejected" ? "reject" : "primary");
        button.type = "button";
        button.addEventListener("click", () => {
          const current = read();
          const target = current.find(item => item.order_number === order.order_number);
          if (actions[target?.status]?.some(([allowed]) => allowed === status)) {
            save(current.map(item => item === target ? { ...item, status } : item));
          } else {
            render();
          }
        });
        controls.append(button);
      }
      footer.append(controls);
      card.append(header, lines, footer);
      return card;
    }

    function switchRole() {
      const staff = location.hash === "#staff";
      desk.hidden = !staff;
      byId("customer-view").hidden = staff;
      byId("demo-staff-role").setAttribute("aria-current", staff ? "page" : "false");
      byId("demo-customer-role").setAttribute("aria-current", staff ? "false" : "page");
      byId("page-mode").textContent = staff ? "派送演示" : "顾客演示";
    }

    byId("demo-roles").hidden = false;
    switchRole();
    read();
    render();
    window.addEventListener("hashchange", switchRole);
    window.addEventListener("storage", event => {
      if (event.key === storageKey || event.key === null) {
        orders = [];
        read();
        render();
      }
    });

    return {
      create(lines, total_cents) {
        const bytes = crypto.getRandomValues(new Uint8Array(6));
        const code = Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("").toUpperCase();
        const order = { order_number: `DEMO-${code}`, total_cents, status: "pending", lines };
        save([order, ...read()].slice(0, 24));
        return order;
      },
    };
  }

  globalThis.TakeoutDemo = { start };
}());
