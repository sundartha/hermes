import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const HTTP_NOT_FOUND = 404;
const EDGE_KEEPS_BROWSER_ASKS = "public, max-age=0, s-maxage=31536000";

const WEB_DIST = fs.mkdtempSync(path.join(os.tmpdir(), "hermes-webdist-p9a-"));
fs.writeFileSync(
  path.join(WEB_DIST, "index.html"),
  "<!doctype html><title>Marketing-Fixture</title>",
);
fs.mkdirSync(path.join(WEB_DIST, "app"));
fs.writeFileSync(
  path.join(WEB_DIST, "app", "index.html"),
  "<!doctype html><title>App-Fixture</title>",
);
fs.mkdirSync(path.join(WEB_DIST, "_astro"));
fs.writeFileSync(path.join(WEB_DIST, "_astro", "chunk.AbC12345.js"), "console.log('chunk');");
fs.mkdirSync(path.join(WEB_DIST, "_astrophysik"));
fs.writeFileSync(path.join(WEB_DIST, "_astrophysik", "hinweis.js"), "console.log('kein chunk');");
fs.mkdirSync(path.join(WEB_DIST, "assets"));
fs.writeFileSync(path.join(WEB_DIST, "assets", "hero.js"), "console.log('hero');");
fs.writeFileSync(path.join(WEB_DIST, "assets", "fluegel.png"), "PNG");
fs.writeFileSync(path.join(WEB_DIST, "favicon.svg"), "<svg xmlns='http://www.w3.org/2000/svg'/>");
const FONTS = ["/assets/fonts/space-grotesk.woff2", "/assets/gestaltung/schriften/inter.woff2"];
for (const font of FONTS) {
  fs.mkdirSync(path.join(WEB_DIST, path.dirname(font)), { recursive: true });
  fs.writeFileSync(path.join(WEB_DIST, font), "wOF2");
}

let srv;
before(async () => {
  srv = await starteHermesAufTestdatenbank({ env: { WEB_DIST_DIR: WEB_DIST } });
});
after(async () => {
  await srv?.stop();
  fs.rmSync(WEB_DIST, { recursive: true, force: true });
});

test("AUTH-P9A-1 - /_astro/<hash>.js traegt immutable + max-age fuer ein Jahr", async () => {
  const res = await abrufMitFrist(`${srv.localUrl}/_astro/chunk.AbC12345.js`);
  assert.equal(res.status, HTTP_OK);
  assert.equal(res.headers.get("cache-control"), "public, max-age=31536000, immutable");
});

test("AUTH-P9A-2 - HTML traegt no-cache (App-Shell und Marketing-Index)", async () => {
  const app = await abrufMitFrist(`${srv.localUrl}/app/`);
  assert.equal(app.status, HTTP_OK);
  assert.equal(app.headers.get("cache-control"), "no-cache");

  const marketing = await abrufMitFrist(`${srv.localUrl}/`);
  assert.equal(marketing.status, HTTP_OK);
  assert.equal(marketing.headers.get("cache-control"), "no-cache");
});

for (const [kind, address] of [
  ["Ein Bild", "/assets/fluegel.png"],
  ["Eine Schrift", "/assets/fonts/space-grotesk.woff2"],
  ["Das Seitensymbol", "/favicon.svg"],
  ["Ein Skript ohne Hash im Namen", "/assets/hero.js"],
  ["Das Hermes-Symbol aus dem Ordner public/", "/brand/hermes-icon.png"],
]) {
  test(`${kind} bleibt bis zum nächsten Ausrollen bei Cloudflare, der Browser fragt jedes Mal nach (${address})`, async () => {
    const res = await abrufMitFrist(`${srv.localUrl}${address}`);
    assert.equal(res.status, HTTP_OK);
    assert.equal(res.headers.get("cache-control"), EDGE_KEEPS_BROWSER_ASKS);
  });
}

for (const [address, header, value] of [
  ["/assets/fluegel.png", "If-Match", '"x"'],
  ["/assets/fluegel.png", "Range", "bytes=999999-"],
  ["/brand/hermes-icon.png", "If-Match", '"x"'],
  ["/brand/hermes-icon.png", "Range", "bytes=999999-"],
  ["/_astro/chunk.AbC12345.js", "If-Match", '"x"'],
  ["/_astro/chunk.AbC12345.js", "Range", "bytes=999999-"],
]) {
  test(`Scheitert der Abruf einer vorhandenen Datei, speichert Cloudflare den Fehler nicht für alle (${address} mit ${header}: ${value})`, async () => {
    const res = await abrufMitFrist(`${srv.localUrl}${address}`, { headers: { [header]: value } });
    assert.ok(res.status >= HTTP_BAD_REQUEST, `erwartet: Status ab 400, bekommen: ${res.status}`);
    assert.equal(res.headers.get("cache-control"), "no-store");
  });
}

test("Eine unbekannte Adresse unter /app/ zeigt die App, und Cloudflare hält diese Seite nicht fest", async () => {
  const res = await abrufMitFrist(`${srv.localUrl}/app/unbekannt`);
  assert.equal(res.status, HTTP_OK);
  assert.equal(res.headers.get("cache-control"), "public, max-age=0");
});

test("AUTH-P9A-4 - exakter Praefix: /_astrophysik/... bekommt NICHT immutable", async () => {
  const res = await abrufMitFrist(`${srv.localUrl}/_astrophysik/hinweis.js`);
  assert.equal(res.status, HTTP_OK);
  const cc = res.headers.get("cache-control");
  assert.doesNotMatch(cc, /immutable/, "Praefix wird exakt gematcht, nicht 'enthaelt _astro'");
});

test("AUTH-P9A-5 - /api/plans traegt weiterhin no-store (middleware.js unberuehrt)", async () => {
  const res = await abrufMitFrist(`${srv.localUrl}/api/plans`);
  assert.equal(res.status, HTTP_OK);
  assert.equal(res.headers.get("cache-control"), "no-store");
});

const assertNotFoundIsNeverStored = (res, request) => {
  assert.equal(res.status, HTTP_NOT_FOUND, request);
  assert.equal(res.headers.get("cache-control"), "no-store", `${request}: ohne no-store speichert Cloudflare die 404 und zeigt sie minutenlang allen Besuchern`);
};

test("Fehlt beim Ausrollen eine Programmdatei der Website, speichert Cloudflare die 404 nicht", async () => {
  const res = await abrufMitFrist(`${srv.localUrl}/_astro/fehlt.js`);
  assertNotFoundIsNeverStored(res, "GET /_astro/fehlt.js");
});

test("Auch wer nur die Kopfzeilen einer fehlenden Programmdatei abfragt (HEAD), bekommt eine 404, die niemand speichert", async () => {
  const res = await abrufMitFrist(`${srv.localUrl}/_astro/fehlt.js`, { method: "HEAD" });
  assertNotFoundIsNeverStored(res, "HEAD /_astro/fehlt.js");
});

test("Die 404 auf eine unbekannte Adresse speichert Cloudflare nicht", async () => {
  const res = await abrufMitFrist(`${srv.localUrl}/gibtsnicht`);
  assertNotFoundIsNeverStored(res, "GET /gibtsnicht");
});

test("Auch eine 404, die eine eigene Route schickt (unbekannte Sprachausgabe), speichert Cloudflare nicht", async () => {
  const res = await abrufMitFrist(`${srv.localUrl}/voice/tts/fehlt`);
  assertNotFoundIsNeverStored(res, "GET /voice/tts/fehlt");
  assert.equal(await res.text(), "");
});

test("Eine unbekannte Adresse antwortet mit 404 und nennt die Adresse als HTML-Text", async () => {
  const res = await abrufMitFrist(`${srv.localUrl}/gibtsnicht`);
  assert.equal(res.status, HTTP_NOT_FOUND);
  assert.equal(res.headers.get("content-type"), "text/html; charset=utf-8");
  assert.match(await res.text(), /Cannot GET \/gibtsnicht/);
});

const fromStripe = (address) => abrufMitFrist(`${srv.localUrl}${address}`, { headers: { Origin: "https://js.stripe.com" } });

test("Das Zahlungsfeld von Stripe darf unsere Schriften (.woff2) von seiner fremden Adresse laden", async () => {
  for (const font of FONTS) {
    const res = await fromStripe(font);
    assert.equal(res.status, HTTP_OK);
    assert.equal(res.headers.get("access-control-allow-origin"), "*", `${font} ist für fremde Adressen gesperrt, das Zahlungsfeld zeigt dann eine andere Schrift`);
  }
});

test("Seiten, Skripte und Schnittstellen darf eine fremde Adresse nicht lesen", async () => {
  for (const address of ["/", "/app/", "/app/unbekannt", "/_astro/chunk.AbC12345.js", "/assets/hero.js", "/api/plans"]) {
    const res = await fromStripe(address);
    assert.equal(res.status, HTTP_OK, address);
    assert.equal(res.headers.get("access-control-allow-origin"), null, `${address} ist für fremde Adressen freigegeben`);
  }
});
