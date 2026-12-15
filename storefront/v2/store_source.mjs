// Build-time choice only. Query strings never select a host or enable real writes.
export function storeSource(source, origin) {
  if (!/^https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(origin))
    throw Error("请指定已确认的 HTTPS 商城域名");
  const code = source.replace('const storeMode = false;', 'const storeMode = true;')
    .replace('"http://127.0.0.1:11696"',JSON.stringify(origin))
    .replace('"http://127.0.0.1:11697/api/wishes"', 'origin + "/api/wishes"')
    .replace(/function selectSource\(query\) \{[^]*?\n\}/,
      'function selectSource() { return { ...local, store:true, phone:true, submitWish }; }');
  if (/127\.0\.0\.1|http:\/\/|query\?\.local/.test(code) ||
      !code.includes("const storeMode = true;") || !code.includes('origin + "/api/wishes"'))
    throw Error("手机接口模板变化");
  return code;
}
