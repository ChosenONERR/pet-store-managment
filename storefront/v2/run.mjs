import { execFile } from "node:child_process";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { loadCatalog, loadShop, loadSyncCandidate } from "./data.mjs";
import { startStorefrontV2 } from "./preview.mjs";

// This entry point is deliberately separate from both server release trial runners.
export async function runPreview([basePath, reviewPath, sourcePath, pythonExecutable, port = "18482"] = []) {
  if (!basePath || !reviewPath || !sourcePath || !pythonExecutable || !/^\d{1,5}$/u.test(port)
      || Number(port) > 65535) {
    throw new Error("用法：node storefront/v2/run.mjs <基础 JSON> <审批 JSON> <同批 XLSX> <Python 可执行文件> [本机端口]");
  }
  const catalog = await loadCatalog({ basePath, reviewPath, sourcePath, pythonExecutable });
  return startStorefrontV2(catalog, { port: Number(port) });
}

async function startLocalReview() {
  const catalog = await loadShop();
  try {
    return await startStorefrontV2(catalog, { port: 11694 });
  } catch (error) {
    // Do not stop an existing listener or assume it serves this preview.
    if (error.code !== "EADDRINUSE") throw error;
    console.log("原端口正忙，本次使用临时端口，购物车与原窗口分开。");
    return startStorefrontV2(catalog, { port: 0 });
  }
}

function openWindowsBrowser(url) {
  // The URL is created by the loopback listener and contains only its address and port.
  execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `Start-Process -FilePath '${url}/'`],
    { windowsHide: true }, error => {
      if (error) console.error(`未能自动打开浏览器。请复制到地址栏：${url}/`);
    });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const args = process.argv.slice(2);
    const open = args.length === 1 && args[0] === "--open-local";
    if (open && process.platform !== "win32") throw new Error("请使用当前系统的手动回环预览命令。");
    if (["--save-sync", "--restore-sync", "--preview-saved"].includes(args[0])) {
      const { saveSync, restoreSync } = await import("./sync_versions.mjs");
      if (args[0] !== "--save-sync" && args.length !== 1) throw new Error("恢复时不接受额外参数。");
      const { catalog, pictured, saved, skipped, reports } = args[0] === "--save-sync"
        ? await saveSync(args.slice(1)) : await restoreSync();
      console.log(JSON.stringify({ day: catalog.date, displayed: catalog.list().total, pictured, saved, skipped,
        galleries: reports.at(-1).galleries, variants: catalog.variantSummary }));
      if (skipped?.length) console.warn("最新记录未通过检查，已回退至 " + catalog.date);
      if (args[0] === "--preview-saved") {
        const { url } = await startStorefrontV2(catalog);
        console.log("本机留存版本预览：" + url);
      }
    } else if (args[0] === "--check-sync" || args[0] === "--preview-sync") {
      const { catalog, reports } = await loadSyncCandidate(args.slice(1));
      console.log(JSON.stringify({ reports, displayed: catalog.list().total, variants: catalog.variantSummary,
        regular: catalog.regularPrices.length, unknown: catalog.unknownPrices.length }));
      if (args[0] === "--preview-sync") {
        const { url } = await startStorefrontV2(catalog);
        console.log(`商城同步候选 · 独立本机预览：${url}`);
      }
    } else {
      const { url, server, ownerSummary } = await (open ? startLocalReview() : runPreview(args));
      console.log(`宠速星商城 · 本机预览：${url}`);
      if (process.stdin.isTTY) {
        console.log("输入 1 并回车查看本次试填统计（不含文字明细）。");
        const input = createInterface({ input: process.stdin });
        input.on("line", line => {
          if (line.trim() !== "1") return;
          const s = ownerSummary();
          console.log("试填 " + s.total + " 份 · 快速求购 " + (s.sources.quick ?? 0)
            + " 份 · 商品心愿 " + s.wishes + " 条 · 品牌建议 " + s.brands + " 条");
          console.log("宠物", s.pets, "常购", s.goods, "偏好", s.priority);
        });
        server.once("close", () => input.close());
      }
    }
    if (open) {
      console.log("预览期间请保留此窗口，关闭窗口即可停止本次预览。");
      openWindowsBrowser(url);
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
