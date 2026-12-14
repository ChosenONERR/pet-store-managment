// A reminder for accidental contact details, not a guarantee of anonymity.
function containsContact(value) {
  const compact = value.normalize("NFKC").replace(/[\s\u200b-\u200d\ufeff]/g, "");
  const digits = compact.replace(/[-().]/g, "");
  return /(?:^|[^\d])(?:\+?86)?1[3-9]\d{9}(?!\d)/.test(digits)
    || /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i.test(compact)
    || /(?:微信号?|微讯|加微|加我|vx|wx|qq|weixin)[:：=是为]?@?[a-z0-9_-]{5,}/i.test(compact);
}

function normalizeWish(value) {
  const wish = typeof value === "string" ? value.trim() : "";
  return wish.length <= 200 && /[^\s\u200b-\u200d\ufeff]/.test(wish) && !containsContact(wish) ? wish : "";
}

module.exports = { containsContact, normalizeWish };
