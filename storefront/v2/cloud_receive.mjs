// One request per process. Only stdin/stdout, no exposed HTTP write endpoint.
import { createInterface } from "node:readline";
import { openTrial } from "./cloud_store.mjs";

const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
const input = lines[Symbol.asyncIterator]();
async function read(limit) {
  const { done, value } = await input.next();
  if (done || !value || value.length > limit) throw Error("传输中断");
  return value;
}
try {
  const store = await openTrial(process.argv[2]);
  const { doc, key } = JSON.parse(await read(8388800));
  const result = await store.receive(doc, key, async hash => {
    process.stdout.write(JSON.stringify({ need: hash }) + "\n");
    return Buffer.from(await read(1398104), "base64");
  });
  process.stdout.write(JSON.stringify({ result }) + "\n");
} catch {
  process.exitCode = 1;
  process.stderr.write("本次接收未确认，请检查本机演练版本。\n");
} finally {
  lines.close();
  process.stdin.destroy();
}
