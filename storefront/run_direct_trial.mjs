import { isIPv4 } from "node:net";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadVerifiedReleaseTrial } from "./run_release_trial.mjs";

export async function startPackagedDirectTrial(directory, origin, listenAddress, allowedAddress) {
  if (!isIPv4(listenAddress)) throw new Error("直连试验必须绑定本机私有 IPv4。");
  const [first, second] = listenAddress.split(".").map(Number);
  if (first !== 10 && !(first === 172 && second >= 16 && second <= 31) && !(first === 192 && second === 168)) {
    throw new Error("直连试验必须绑定本机私有 IPv4。");
  }

  const { catalogBytes, startSurveyPreview } = await loadVerifiedReleaseTrial(directory);
  const port = Number(new URL(origin).port);
  const preview = await startSurveyPreview(catalogBytes, port, { directTrial: { origin, listenAddress, allowedAddress } });
  // A legacy packaged core may ignore directTrial and start a loopback preview instead.
  const bound = preview.server.address();
  if (bound?.address !== listenAddress || bound.port !== port) {
    await new Promise(resolveClose => preview.server.close(resolveClose));
    throw new Error("发布试验包未按指定地址启动直连模式。");
  }
  return preview;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.length !== 4 || args.some(arg => !arg)) {
    process.stderr.write("用法：node storefront/run_direct_trial.mjs <发布包路径> <http://公开IPv4:临时端口> <本机私有IPv4> <批准的源IPv4>\n");
    process.exitCode = 1;
  } else {
    try {
      await startPackagedDirectTrial(...args);
      process.stdout.write("DIRECT_TRIAL_READY\n");
    } catch {
      // Don't echo URL input, filesystem paths or errors originating from the package.
      process.stderr.write("直连试验启动失败：请核对本机发布包、IPv4 参数和端口。\n");
      process.exitCode = 1;
    }
  }
}
