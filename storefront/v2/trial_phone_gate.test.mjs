import { test } from "node:test";
import assert from "node:assert/strict";
import { permitted } from "./trial_phone_gate.mjs";

test("手机入口只认实际对端、指定 Host、标记及只读商品路径", () => {
  const peer = "192.0.2.5", id = "p-" + "1".repeat(39);
  const req = { socket: { remoteAddress: peer }, headers: {
    host: "159.75.159.236:18481", "x-storefront-trial": "mini", "x-forwarded-for": peer
  }, headersDistinct: { host: ["159.75.159.236:18481"] }, method: "GET", url: "/api/catalog" };
  for (const url of ["/api/catalog?q=KW4025","/api/product/" + id, "/media/thumb/" + id,
    "/media/gallery/" + id + "/0", "/assets/sign.webp"]) assert(permitted({ ...req, url }, peer));
  for (const url of ["/", "/catalog", "/api/survey", "/api/product/../survey", "/SHA256SUMS",
    "/media/thumb/" + id + "?q", "//api/catalog", "/api/catalog#fragment"])
    assert(!permitted({ ...req, url }, peer));
  assert(!permitted(req, "192.0.2.9"));
  assert(!permitted({ ...req, method: "POST" }, peer));
  for (const change of [{ host: "localhost" }, { origin: "https://example.invalid" }, { "x-storefront-trial": "" }])
    assert(!permitted({ ...req, headers: { ...req.headers, ...change } }, peer));
});
