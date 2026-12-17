// Installed only in the isolated, short-lived guest preview.
exports.route = (policy, event, now) => {
  if (!Number.isSafeInteger(policy.start) || now < policy.start || now >= policy.start + 7200000 ||
      policy.access !== "members" || !Array.isArray(policy.members) || policy.members.length !== 1 ||
      !/^[a-f0-9]{64}$/.test(policy.members[0])) return null;
  if (["list","detail","quote"].includes(event?.action)) return "catalog";
  if (["submit","status"].includes(event?.action)) return "wish";
  return null;
};

exports.main = async (event,context) => {
  try {
    const policy = require("./customer.json");
    const route = exports.route(policy,event,Date.now());
    if (!route) return {denied:true};
    // Both handlers validate the real WeChat identity on each invocation.
    const handler = route === "catalog" ? require("./shelf_customer.cjs") : require("./shelf_wish_queue.cjs");
    return await handler.main(event,context);
  } catch { return {unavailable:true}; }
};
