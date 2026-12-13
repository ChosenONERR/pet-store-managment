// A fixed, offline preview artifact for the owner's desktop. Never copy the raw input files.
import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { loadCatalog } from "./data.mjs";

const bytes = Buffer.from((await loadCatalog()).localSample());
const target = new URL("../../outputs/customer_storefront_preview/shop_cart_20261212/shop_preview.json", import.meta.url);
await writeFile(target, bytes, { flag: "wx" });
console.log("本机预览样本字节数及文件指纹：", bytes.length, createHash("sha256").update(bytes).digest("hex"));
