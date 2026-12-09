(function () {
  const speechDigits = {
    零: "0", 〇: "0", 一: "1", 幺: "1", 二: "2", 两: "2", 三: "3", 四: "4",
    五: "5", 六: "6", 七: "7", 八: "8", 九: "9",
  };
  const fields = { name: "收货人姓名", phone: "联系电话", address: "详细地址" };
  const emptyCartMessage = "请先选购商品再下单。";
  const sample = "我叫林小满，电话是一三八零零零零一二三四，送到杭州市西湖区示例路18号2幢502室";

  function normalizePhone(text) {
    const phone = text.normalize("NFKC").replace(/[\s().-]/g, "");
    return /^\+?[0-9]{7,15}$/.test(phone) ? phone : "";
  }

  function validateContact(values, { addressFirst = false } = {}) {
    const contact = { name: values.name.trim(), phone: normalizePhone(values.phone), address: values.address.trim() };
    if (addressFirst && !contact.address) return { key: "address", message: `请填写${fields.address}。` };
    for (const [key, limit] of [["name", 40], ["address", 200]]) {
      if (!contact[key]) return { key, message: `请填写${fields[key]}。` };
      if (Array.from(contact[key]).length > limit) return { key, message: `${fields[key]}最多填写 ${limit} 个字。` };
    }
    if (!contact.phone || values.phone.length > 40) return { key: "phone", message: "请填写有效的联系电话。" };
    return { contact };
  }

  function isConfirmedContact(values, confirmed) {
    if (!confirmed) return false;
    const { contact } = validateContact(values);
    return Boolean(contact && Object.keys(fields).every(key => contact[key] === confirmed[key]));
  }

  function tidy(text) {
    return text.replace(/^[\s:,;。！!、]+|[\s:,;。！!、]+$/g, "");
  }

  function phoneticDigits(text) {
    return text.replace(/[零〇一幺二两三四五六七八九]/g, char => speechDigits[char]);
  }

  function readLabeledPhone(text) {
    const match = phoneticDigits(text).match(/^\+?\s*\(?[0-9](?:[\s().-]*[0-9])*/);
    return match ? normalizePhone(match[0]) : "";
  }

  function findMobile(text) {
    const digits = phoneticDigits(text);
    const pattern = /(^|[^0-9])((?:\+?86[ \t-]*)?1[3-9](?:[ \t-]*[0-9]){9})(?![0-9])/g;
    const match = pattern.exec(digits);
    if (!match || pattern.exec(digits)) return null;
    const start = match.index + match[1].length;
    return { start, end: start + match[2].length, phone: normalizePhone(match[2]) };
  }

  function parseDeliveryText(value) {
    const text = value.normalize("NFKC");
    const contact = { name: "", phone: "", address: "" };
    const label = /(收货人姓名|收件人姓名|收货人|收件人|联系人|姓名|我叫)|(联系电话|电话号码|手机号码|联系方式|手机号|电话|手机)(?=\s*[:是+\d零〇一幺二两三四五六七八九])|(收货地址|配送地址|详细地址|送货地址|地址|送到|送至|住在)\s*/g;
    const segments = [];
    let match;
    while ((match = label.exec(text)) !== null) {
      segments.push({ key: match[1] ? "name" : match[2] ? "phone" : "address", start: match.index, end: label.lastIndex });
    }
    const ambiguous = new Set();
    for (const [index, segment] of segments.entries()) {
      const fragment = tidy(text.slice(segment.end, segments[index + 1]?.start)).replace(/^是\s*/, "");
      const field = segment.key;
      const parsed = field === "phone" ? readLabeledPhone(fragment) : fragment;
      const limit = field === "address" ? 200 : 40;
      if (!parsed || parsed.length > limit) continue;
      if (contact[field] && contact[field] !== parsed) ambiguous.add(field);
      contact[field] = parsed;
    }

    const unlabelled = text.slice(0, segments[0]?.start);
    const mobile = findMobile(unlabelled);
    const fragments = (mobile ? [unlabelled.slice(0, mobile.start), unlabelled.slice(mobile.end)] : [unlabelled])
      .flatMap(part => part.split(/[,;\n]+/)).map(tidy).filter(Boolean);
    const addresses = fragments.filter(part => part.length >= 4 && /市|区|县|镇|街道|路|号|巷|小区|幢|单元/.test(part));
    const names = fragments.filter(part => !addresses.includes(part) &&
      /^(?:[\u3400-\u9fff·]{2,6}|[A-Za-z][A-Za-z .'-]{1,39})$/.test(part));
    contact.name ||= names.length === 1 ? names[0] : "";
    contact.phone ||= mobile?.phone || "";
    contact.address ||= addresses.length === 1 ? addresses[0] : "";
    for (const key of ambiguous) contact[key] = "";
    return contact;
  }

  function fillDeliveryFields(current, transcript) {
    const parsed = parseDeliveryText(transcript);
    const updated = { ...current };
    const missing = [];
    for (const key of Object.keys(fields)) {
      if (parsed[key]) updated[key] = parsed[key];
      else missing.push(fields[key]);
    }
    return {
      contact: updated,
      message: missing.length === 0 ? "已填入三项，请核对。" : `请手动核对或补填${missing.join("、")}。`,
    };
  }

  function resolveAttempt(stored, requestId, latest) {
    if (!stored.pending || stored.pending.request_id !== requestId) return null;
    const next = { ...stored, pending: null, latest: latest || stored.latest };
    if (latest) next.lastContact = stored.pending.contact;
    return next;
  }

  const api = { fields, sample, emptyCartMessage, validateContact, isConfirmedContact, fillDeliveryFields, resolveAttempt };
  if (typeof module === "object" && module.exports) module.exports = api;
  else globalThis.DeliveryForm = api;
}());
