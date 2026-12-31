import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { externalIp, ROOT } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import anfrageMitFrist from "../gemeinsam/anfrage-mit-frist.mjs";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const EXTERNAL_IP = externalIp();

const WEB_DIST = fs.mkdtempSync(path.join(os.tmpdir(), "hermes-webdist-"));
fs.writeFileSync(
  path.join(WEB_DIST, "index.html"),
  "<!doctype html><title>Marketing-Fixture</title>",
);
fs.mkdirSync(path.join(WEB_DIST, "app"));
fs.writeFileSync(
  path.join(WEB_DIST, "app", "index.html"),
  "<!doctype html><title>App-Fixture</title>",
);

let absolut;
let relativ;

before(async () => {
  [absolut, relativ] = await Promise.all([
    starteHermesAufTestdatenbank({ env: { WEB_DIST_DIR: WEB_DIST, DASHBOARD_PASSWORD: "test-geheim" } }),
    starteHermesAufTestdatenbank({ env: { WEB_DIST_DIR: path.relative(ROOT, WEB_DIST) } }),
  ]);
});

after(async () => {
  await Promise.all([absolut?.stop(), relativ?.stop()]);
  fs.rmSync(WEB_DIST, { recursive: true, force: true });
});

function rawGet(url) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = anfrageMitFrist(
      { hostname: u.hostname, port: u.port, path: u.pathname + u.search, method: "GET" },
      (res) => {
        res.resume();
        resolve({ status: res.statusCode, location: res.headers.location });
      },
    );
    req.on("error", reject);
    req.end();
  });
}

test(
  "WEB_DIST_DIR: Marketing OHNE Auth erreichbar, /api/state bleibt 403 (internalOnly)",
  { skip: !EXTERNAL_IP && "keine externe Interface-IP" },
  async () => {
    const marketing = await abrufMitFrist(`${absolut.externalUrl}/`);
    assert.equal(marketing.status, 200, "Marketing-Landing ohne Auth erreichbar");
    assert.match(await marketing.text(), /Marketing-Fixture/);
    const api = await abrufMitFrist(`${absolut.externalUrl}/api/state`);
    assert.equal(api.status, 403, "API-Route weiter hinter internalOnly");
  },
);

for (const [alt, ziel] of [
  ["/tenant.html", "/app"],
  ["/tenant.html?sub=ok", "/app?sub=ok"],
  ["/tenant.html?card=ok", "/app?card=ok"],
]) {
  test(`WEB_DIST_DIR: Der alte Pfad ${alt} leitet nach ${ziel} weiter`, async () => {
    assert.deepEqual(await rawGet(`${absolut.localUrl}${alt}`), { status: 302, location: ziel });
  });
}

for (const [fall, server, pfad] of [
  ["/app", () => absolut, "/app"],
  ["der Deep-Link /app/dashboard", () => absolut, "/app/dashboard"],
  ["bei relativem WEB_DIST_DIR der Deep-Link /app/foo", () => relativ, "/app/foo"],
]) {
  test(`WEB_DIST_DIR: Die App-Shell liefert ${fall}`, async () => {
    const res = await abrufMitFrist(`${server().localUrl}${pfad}`);
    assert.equal(res.status, 200);
    assert.match(await res.text(), /App-Fixture/);
  });
}
