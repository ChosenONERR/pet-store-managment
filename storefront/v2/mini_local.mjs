import { pathToFileURL } from "node:url";
import { restoreSync } from "./sync_versions.mjs";
import { startStorefrontV2 } from "./preview.mjs";

export async function startMiniLocal(port = 11696) {
  const { catalog, pictured, skipped } = await restoreSync();
  const preview = await serveMiniCatalog(catalog, port);
  return { ...preview, day: catalog.date, total: catalog.list().total, pictured, skipped };
}

export function serveMiniCatalog(catalog, port = 0) {
  return startStorefrontV2({
    list: query => ({ ...catalog.list(query), batch: catalog.date }),
    detail: id => catalog.detail(id),
    media: (kind, id, index) => catalog.media(kind, id, index)
  }, { port });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { day, total, pictured, skipped, url } = await startMiniLocal();
    if (skipped.length) console.warn("最近版本未通过回读，已回退。");
    console.log(day + " 留存版 · 有图 " + pictured + "/" + total + " · " + url);
    console.log("微信开发者工具导入 storefront/miniprogram，启动参数 local=1。关闭窗口后停止。");
  } catch (error) {
    console.error(error.code === "EADDRINUSE" ? "11696 端口被占用，未启动。请先核对已有服务。"
      : "无法回读留存目录和共享图集，请使用原用户权限检查本机商品版本。");
    process.exitCode = 1;
  }
}
