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

for (const [ordner, titel] of [
  ["impressum", "Impressum-Fixture"],
  ["agb", "AGB-Fixture"],
]) {
  fs.mkdirSync(path.join(WEB_DIST, ordner));
  fs.writeFileSync(path.join(WEB_DIST, ordner, "index.html"), `<!doctype html><title>${titel}</title>`);
}

let absolut;
let relativ;
let produktion;

before(async () => {
  [absolut, relativ, produktion] = await Promise.all([
    starteHermesAufTestdatenbank({ env: { WEB_DIST_DIR: WEB_DIST, DASHBOARD_PASSWORD: "test-geheim" } }),
    starteHermesAufTestdatenbank({ env: { WEB_DIST_DIR: path.relative(ROOT, WEB_DIST) } }),
    starteHermesAufTestdatenbank({ env: { WEB_DIST_DIR: WEB_DIST, PUBLIC_URL: "https://app.sundartha.com" } }),
  ]);
});

after(async () => {
  await Promise.all([absolut?.stop(), relativ?.stop(), produktion?.stop()]);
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

for (const [methode, pfad, ziel] of [
  ["GET", "/impressum", "https://sundartha.com/impressum/"],
  ["HEAD", "/impressum", "https://sundartha.com/impressum/"],
  ["GET", "/?utm_source=x", "https://sundartha.com/?utm_source=x"],
]) {
  test(`In der Produktion leitet ${methode} ${pfad} in einem Schritt dauerhaft auf ${ziel}, höchstens eine Stunde zwischengespeichert`, async () => {
    const res = await abrufMitFrist(`${produktion.localUrl}${pfad}`, { method: methode, redirect: "manual" });
    assert.deepEqual(
      { status: res.status, ziel: res.headers.get("location"), zwischenspeicher: res.headers.get("cache-control") },
      { status: 301, ziel, zwischenspeicher: "public, max-age=3600" },
    );
  });
}

test("In der Produktion bekommt ein Assistent, der ohne /mcp an / sendet, 404 statt einer Weiterleitung auf die Website", async () => {
  const res = await abrufMitFrist(`${produktion.localUrl}/`, {
    method: "POST",
    redirect: "manual",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
  });
  assert.deepEqual({ status: res.status, ziel: res.headers.get("location") }, { status: 404, ziel: null });
});

for (const [fall, server, pfad, inhalt] of [
  ["In der Produktion bleiben die AGB", () => produktion, "/agb/", /AGB-Fixture/],
  ["In der Produktion bleibt der Kundenbereich", () => produktion, "/app/", /App-Fixture/],
  ["Außerhalb der Produktion bleibt das Impressum", () => absolut, "/impressum/", /Impressum-Fixture/],
]) {
  test(`${fall} unter ${pfad} auf dem eigenen Server abrufbar`, async () => {
    const res = await abrufMitFrist(`${server().localUrl}${pfad}`, { redirect: "manual" });
    assert.equal(res.status, 200);
    assert.match(await res.text(), inhalt);
  });
}
