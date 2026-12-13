import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, realpath, rmdir, unlink, writeFile } from "node:fs/promises";
import { createServer, request } from "node:http";
import { dirname, isAbsolute, join } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { assembleReleaseTrial } from "./build_release_trial.mjs";
import { RUNTIME_FILES, startPackagedReleaseTrial } from "./run_release_trial.mjs";

const binary = process.env.PETSTAR_TRIAL_NGINX;
const host = "storefront.test";
const origin = `https://${host}`;
const close = server => new Promise((ok, fail) => server.close(error => error ? fail(error) : ok()));
const listen = server => new Promise((ok, fail) => {
  server.once("error", fail);
  server.listen(0, "127.0.0.1", ok);
});

function nginxConfig(port, upstream, marker) {
  return `daemon off;
master_process off;
pid nginx.pid;
error_log stderr warn;
events { worker_connections 32; }
http {
    access_log off;
    client_body_temp_path client;
    proxy_temp_path proxy;
    fastcgi_temp_path fastcgi;
    uwsgi_temp_path uwsgi;
    scgi_temp_path scgi;
    client_max_body_size 4k;
    server {
        listen 127.0.0.1:${port} default_server;
        server_name _;
        return 421;
    }
    server {
        listen 127.0.0.1:${port};
        server_name ${host};
        add_header X-Petstar-Trial ${marker} always;
        location / {
            proxy_set_header Host $http_host;
            # Keep the browser's Origin. Do not substitute one or derive it from forwarding headers.
            proxy_pass http://127.0.0.1:${upstream};
        }
    }
}
`;
}

function send(port, path, { hostname = host, headers = {}, answer } = {}) {
  const body = answer === undefined ? undefined : JSON.stringify(answer);
  return new Promise((ok, fail) => {
    const req = request({ hostname: "127.0.0.1", port, path, agent: false, method: body ? "POST" : "GET",
      signal: AbortSignal.timeout(3000),
      headers: { Host: hostname, ...headers,
        ...(body ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) } : {}) }
    }, res => {
      const chunks = [];
      res.on("data", chunk => chunks.push(chunk));
      res.on("error", fail);
      res.on("end", () => ok({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }));
    });
    req.on("error", fail);
    req.end(body);
  });
}

async function ignoreMissing(operation, path) {
  try { await operation(path); } catch (err) { if (err.code !== "ENOENT") throw err; }
}

test("real isolated Nginx preserves Host and Origin without exposing private routes", {
  skip: !binary && "set PETSTAR_TRIAL_NGINX to an already-installed Linux Nginx binary",
  timeout: 18000
}, async () => {
  assert.equal(process.platform, "linux");
  assert.notEqual(process.getuid(), 0);
  assert.ok(isAbsolute(binary));
  const parent = await realpath(tmpdir());
  const root = await mkdtemp(join(parent, "petstar-nginx-it-"));
  let app, directory, child, exited, childResult, proxyPort;
  let log = "";
  try {
    const payload = Buffer.from(JSON.stringify({ version: 1, date: "2026-12-11", products: [{
      id: "SYNTHETIC_INTERNAL_ID", code: "1001", name: "Synthetic Nginx trial cat food", spec: "1 bag",
      category: "猫粮", brand: "Synthetic", inStock: true, price: 10, priceKind: "regular"
    }] }));
    ({ directory } = await assembleReleaseTrial(root, payload));
    app = await startPackagedReleaseTrial(directory);
    const address = app.server.address();
    assert.equal(address.address, "127.0.0.1");
    // Reserve an unused unprivileged port, then release it for our short-lived child.
    const reservation = createServer();
    await listen(reservation);
    proxyPort = reservation.address().port;
    await close(reservation);
    assert.ok(proxyPort > 1024);
    const marker = randomUUID();
    const config = join(root, "nginx.conf");
    await writeFile(config, nginxConfig(proxyPort, address.port, marker), { flag: "wx", mode: 0o600 });
    child = spawn(binary, ["-p", `${root}/`, "-c", config], { cwd: root, stdio: ["ignore", "ignore", "pipe"] });
    child.stderr.setEncoding("utf8").on("data", bytes => { log = (log + bytes).slice(-8192); });
    exited = new Promise(ok => {
      child.once("error", error => { childResult = { error: error.message }; ok(); });
      child.once("exit", (code, signal) => { childResult = { code, signal }; ok(); });
    });

    let ready;
    for (let attempt = 0; attempt < 30 && !childResult; attempt += 1) {
      try { ready = await send(proxyPort, "/"); }
      catch (error) { if (error.code !== "ECONNREFUSED") throw error; }
      if (ready) break;
      await delay(50);
    }
    assert.equal(ready?.headers["x-petstar-trial"], marker, JSON.stringify(childResult) + "\n" + log);
    assert.equal(ready.status, 200);
    assert.equal((await send(proxyPort, "/catalog")).status, 200);
    assert.equal((await send(proxyPort, "/survey")).status, 200);
    assert.equal((await send(proxyPort, "/", { hostname: "other.test", headers: { "X-Forwarded-Host": host } })).status, 421);

    const answer = { id: randomUUID(), pet: "cat", brand: "Synthetic", brandUnknown: false,
      awareness: ["gift"], channel: "jd", suggestion: `synthetic-body-${randomUUID()}` };
    const post = headers => send(proxyPort, "/api/survey", { headers, answer });
    assert.equal((await post({ Origin: "https://other.test", "X-Forwarded-Origin": origin })).status, 403);
    assert.equal((await post({ "X-Forwarded-Origin": origin })).status, 403);
    for (const status of [201, 200]) {
      const result = await post({ Origin: origin });
      assert.equal(result.status, status);
      assert.deepEqual(JSON.parse(result.body), { ok: true });
    }
    assert.equal(app.count(), 1);
    for (const path of ["/answers.sqlite", "/answers.sqlite-journal", "/backup.sqlite", "/owner-export.csv",
      "/release.json", "/api/survey/responses", "/api/survey/export"]) {
      const result = await send(proxyPort, path);
      assert.equal(result.status, 404, path);
      assert.ok(!result.body.includes(answer.suggestion));
    }
    assert.equal((await send(proxyPort, "/api/survey")).status, 405);
    assert.ok(!log.includes(answer.suggestion));
  } finally {
    if (child && !childResult) child.kill("SIGTERM");
    if (exited) await exited;
    if (app) await close(app.server);
    assert.equal(await realpath(root), root);
    if (directory) {
      assert.equal(dirname(directory), root);
      for (const file of [...RUNTIME_FILES, "catalog.html", "release.json"]) await ignoreMissing(unlink, join(directory, file));
      await rmdir(directory);
    }
    for (const name of ["nginx.conf", "nginx.pid"]) await ignoreMissing(unlink, join(root, name));
    for (const name of ["client", "proxy", "fastcgi", "uwsgi", "scgi"]) await ignoreMissing(rmdir, join(root, name));
    await rmdir(root);
  }
  await assert.rejects(send(proxyPort, "/"), { code: "ECONNREFUSED" });
});
