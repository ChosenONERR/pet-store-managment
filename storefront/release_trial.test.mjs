import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { assembleReleaseTrial } from "./build_release_trial.mjs";
import { buildPublicPage, buildReviewedPreview } from "./public_release_rehearsal.mjs";
import { startPackagedReleaseTrial } from "./run_release_trial.mjs";

const origin = "https://storefront.test";
const authority = "storefront.test";
const productionOrigin = "https://storefront.example.com"; // Config input only; never contacted.
const publicName = "Synthetic trial cat food";
const privateMarker = "RELEASE_TRIAL_RAW_MARKER";
const privateSku = "999880000101";
const hiddenName = "RELEASE_TRIAL_HIDDEN_TIER";
const privateFiles = ["answers.sqlite", "answers.sqlite-journal", "backup.sqlite", "owner-export.csv", "raw-catalog.json"];
const routes = new Map([
  ["/", "home.html"], ["/catalog", "catalog.html"], ["/survey", "survey.html"],
  ["/survey.css", "survey.css"], ["/tokens.css", "tokens.css"], ["/survey.js", "survey.js"],
]);
// An explicit allowlist independent of the manifest under test.
const packageFiles = ["release.json", "run_release_trial.mjs", "survey_preview.mjs", ...routes.values()].sort();

function catalogFixture(name = publicName) {
  const item = { id: privateSku, code: "2040", name, spec: "1袋", brand: "Synthetic",
    category: "猫粮", shelf: 9, inStock: true, price: 12.5, priceKind: "snapshot",
    inventory: 73451, priceNote: privateMarker };
  const snapshot = { version: 1, date: "2026-12-10", stats: { merchant: privateMarker }, products: [
    item,
    { ...item, id: "999880000102", name: hiddenName, singleAlternativeId: privateSku },
  ] };
  return { snapshot, baseBytes: Buffer.from(JSON.stringify(snapshot)) };
}

function reviewedFixture(snapshot, baseBytes) {
  // Minimal synthetic WebP-shaped bytes for the existing review validator, not a real product image.
  const photo = `data:image/webp;base64,${Buffer.from("RIFF\x0c\x00\x00\x00WEBPVP8 test", "latin1").toString("base64")}`;
  return { ...snapshot, photoReviewSource: createHash("sha256").update(baseBytes).digest("hex"),
    products: [{ ...snapshot.products[0], photo, gallery: [photo] }, snapshot.products[1]] };
}

async function temporaryRoot(tt) {
  const parent = await realpath(tmpdir());
  const root = await mkdtemp(join(parent, "petstar-release-it-"));
  tt.after(async () => {
    assert.equal(dirname(root), parent);
    assert.match(basename(root), /^petstar-release-it-/u);
    assert.equal(await realpath(root), root);
    await rm(root, { recursive: true });
  });
  return root;
}

async function buildIn(root, baseBytes, options) {
  const { directory } = await assembleReleaseTrial(root, baseBytes, options);
  const absolute = resolve(directory);
  assert.equal(dirname(absolute), root);
  assert.match(basename(absolute), /^release_trial-.+/u);
  assert.equal(await realpath(absolute), absolute);
  return absolute;
}

async function readPackage(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const names = entries.map(entry => entry.name).sort();
  assert.deepEqual(names, packageFiles);
  assert.ok(entries.every(entry => entry.isFile()), "package entries must be regular files");
  return Object.fromEntries(await Promise.all(names.map(async name => [name, await readFile(join(directory, name))])));
}

function assertNoMarkers(bytes, markers, description) {
  for (const marker of markers) assert.ok(!bytes.includes(marker), `${description} leaked ${marker}`);
}

function loopbackRequest(port, path, { method = "GET", headers = {}, body } = {}) {
  return new Promise((resolveResponse, reject) => {
    const req = request({ hostname: "127.0.0.1", port, path, method, agent: false,
      headers: { Host: authority, ...(body === undefined ? {} : { "Content-Length": Buffer.byteLength(body) }), ...headers },
      signal: AbortSignal.timeout(3000) }, res => {
      const chunks = [];
      res.on("data", chunk => chunks.push(chunk));
      res.on("error", reject);
      res.on("end", () => resolveResponse({ status: res.statusCode, body: Buffer.concat(chunks) }));
    });
    req.on("error", reject);
    req.end(body);
  });
}

const closeServer = server => new Promise((ok, fail) => server.close(error => error ? fail(error) : ok()));

async function withRelease(directory, use, start = startPackagedReleaseTrial) {
  const { server, url } = await start(directory, 0);
  try {
    const address = server.address();
    assert.equal(address.address, "127.0.0.1");
    assert.equal(new URL(url).port, String(address.port));
    return await use((path, options) => loopbackRequest(address.port, path, options));
  } finally {
    await closeServer(server);
  }
}

async function expectStartRejected(directory, label) {
  await assert.rejects(async () => {
    const { server } = await startPackagedReleaseTrial(directory, 0);
    await closeServer(server);
  }, label);
}

test("new packages contain only the fixed runtime files and public or reviewed catalog projection", { timeout: 15000 }, async tt => {
  const root = await temporaryRoot(tt);
  const { snapshot, baseBytes } = catalogFixture();
  for (const name of privateFiles) {
    await writeFile(join(root, name), name === "raw-catalog.json" ? baseBytes : privateMarker, { flag: "wx" });
  }
  const plain = await buildIn(root, baseBytes);
  const review = reviewedFixture(snapshot, baseBytes);
  const reviewed = await buildIn(root, baseBytes, { reviewSnapshots: [review], origin });
  assert.notEqual(plain, reviewed);

  for (const [directory, expectedPage] of [
    [plain, await buildPublicPage(snapshot)],
    [reviewed, await buildReviewedPreview(baseBytes, review)],
  ]) {
    const files = await readPackage(directory);
    const manifest = JSON.parse(files["release.json"]);
    assert.equal(manifest.origin, origin);
    assert.deepEqual(manifest.files, Object.fromEntries(packageFiles.filter(name => name !== "release.json")
      .map(name => [name, createHash("sha256").update(files[name]).digest("hex")])));
    assert.deepEqual(files["catalog.html"], expectedPage.bytes);
    assert.ok(files["catalog.html"].includes(publicName));
    for (const [name, bytes] of Object.entries(files)) {
      assertNoMarkers(bytes, [privateMarker, privateSku, hiddenName], name);
    }
  }
  assert.deepEqual(await readFile(join(root, "raw-catalog.json")), baseBytes);
});

test("loopback release serves fixed routes and trusts original Host and browser Origin only", { timeout: 15000 }, async tt => {
  const root = await temporaryRoot(tt);
  const directory = await buildIn(root, catalogFixture().baseBytes);
  const packagedRunner = await import(pathToFileURL(join(directory, "run_release_trial.mjs")).href);
  const answer = { id: randomUUID(), pet: "cat", brand: "Synthetic", brandUnknown: false,
    awareness: ["gift"], channel: "jd", suggestion: `private-trial-answer-${randomUUID()}` };
  const forwarded = { Forwarded: `for=127.0.0.1;proto=https;host=${authority}`,
    "X-Forwarded-Host": authority, "X-Forwarded-Proto": "https", "X-Forwarded-Origin": origin };
  const markers = [privateMarker, privateSku, answer.id, answer.suggestion];

  await withRelease(directory, async send => {
    for (const [path, filename] of routes) {
      const res = await send(path);
      assert.equal(res.status, 200, path);
      assert.deepEqual(res.body, await readFile(join(directory, filename)), path);
      assertNoMarkers(res.body, markers, path);
    }
    const post = headers => send("/api/survey", { method: "POST", body: JSON.stringify(answer),
      headers: { "Content-Type": "application/json", ...headers } });
    for (const headers of [
      { Host: "wrong.test" },
      { Host: "wrong.test", ...forwarded },
    ]) {
      assert.equal((await send("/catalog", { headers })).status, 403, "wrong Host must block GET");
      assert.equal((await post({ ...headers, Origin: origin })).status, 403, "wrong Host must block POST");
    }
    for (const headers of [
      {}, { Origin: "https://wrong.test" }, forwarded,
      { ...forwarded, Origin: "https://wrong.test" }, { ...forwarded, Origin: `http://${authority}` },
    ]) {
      assert.equal((await post(headers)).status, 403, `unexpected Origin accepted: ${headers.Origin ?? "(missing)"}`);
    }
    for (const status of [201, 200]) {
      const res = await post({ Origin: origin });
      assert.equal(res.status, status);
      assert.deepEqual(JSON.parse(res.body.toString("utf8")), { ok: true });
    }

    const privateRoutes = ["/admin", "/unknown", "/api/survey/responses", "/api/survey/export",
      "/survey_owner_report.mjs", ...privateFiles.map(name => `/${name}`),
      ...packageFiles.filter(name => ![...routes.values()].includes(name)).map(name => `/${name}`)];
    for (const path of privateRoutes) {
      for (const method of ["GET", "HEAD"]) {
        const res = await send(path, { method });
        assert.equal(res.status, 404, `${method} ${path}`);
        assertNoMarkers(res.body, [...markers, publicName], path);
      }
    }
    const apiRead = await send("/api/survey");
    assert.equal(apiRead.status, 405);
    assertNoMarkers(apiRead.body, markers, "/api/survey");
  }, packagedRunner.startPackagedReleaseTrial);
});

test("a damaged packaged file blocks startup and leaves the previous package byte-for-byte usable", { timeout: 15000 }, async tt => {
  const root = await temporaryRoot(tt);
  const old = await buildIn(root, catalogFixture().baseBytes);
  const oldFiles = await readPackage(old);
  const candidateBytes = catalogFixture("Synthetic replacement cat food").baseBytes;

  for (const name of packageFiles.filter(name => name !== "release.json")) {
    await tt.test(name, async () => {
      const candidate = await buildIn(root, candidateBytes);
      assert.notEqual(candidate, old);
      await withRelease(candidate, async send => assert.equal((await send("/catalog")).status, 200));
      const path = join(candidate, name);
      const bytes = await readFile(path);
      // A same-size whitespace change distinguishes a content hash from a size check.
      const at = bytes.at(-1) === 0x0a ? bytes.length - 1 : bytes.lastIndexOf(0x20);
      assert.ok(at >= 0, `${name} has no whitespace to mutate`);
      bytes[at] = 0x09;
      await writeFile(path, bytes);
      await expectStartRejected(candidate, `changed bytes of ${name} must prevent startup`);
    });
  }
  await withRelease(old, async send => {
    const res = await send("/catalog");
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, oldFiles["catalog.html"]);
  });
  assert.deepEqual(await readPackage(old), oldFiles);
});

test("a production-shaped origin is refused at build time and in the packaged manifest", { timeout: 15000 }, async tt => {
  const root = await temporaryRoot(tt);
  const { baseBytes } = catalogFixture();
  const old = await buildIn(root, baseBytes);
  const oldFiles = await readPackage(old);
  const before = (await readdir(root)).sort();
  await assert.rejects(async () => assembleReleaseTrial(root, baseBytes, { origin: productionOrigin }));
  assert.deepEqual((await readdir(root)).sort(), before, "reject before publishing a candidate");

  const candidate = await buildIn(root, baseBytes);
  assert.notEqual(candidate, old);
  const manifestPath = join(candidate, "release.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  assert.equal(manifest.origin, origin);
  await writeFile(manifestPath, JSON.stringify({ ...manifest, origin: productionOrigin }));
  await expectStartRejected(candidate, "a valid JSON manifest with a production origin must not start");
  assert.deepEqual(await readPackage(old), oldFiles);
});
