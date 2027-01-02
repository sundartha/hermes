import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { externalIp } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { createRateLimiter } from "../../src/utils/eingang.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { uhrAnhalten } from "../helpers/test-uhr.js";

const EXTERNAL_IP = externalIp();
const NUR_MIT_EXTERNER_IP = { skip: !EXTERNAL_IP && "keine externe Interface-IP" };
const LIMIT = 3;

let srv;
before(async () => {
  srv = await starteHermesAufTestdatenbank({ env: { RATE_LIMIT_PER_MIN: String(LIMIT) } });
  await uhrAnhalten(srv);
}, { timeout: 120_000 });
after(() => srv?.stop());

async function statusVon(anzahl, rufeAuf) {
  const status = [];
  for (let aufruf = 1; aufruf <= anzahl; aufruf += 1) status.push((await rufeAuf()).status);
  return status;
}

const rufeAufVon = (adresse) => abrufMitFrist(`${srv.localUrl}/healthz`, { headers: { "X-Forwarded-For": adresse } });

test("Der erste Aufruf über dem Limit bekommt 429 mit einer Fehlerkennung", NUR_MIT_EXTERNER_IP, async () => {
  const rufeAuf = () => abrufMitFrist(`${srv.externalUrl}/healthz`);
  assert.deepEqual(await statusVon(LIMIT, rufeAuf), [200, 200, 200]);
  const abgewiesen = await rufeAuf();
  assert.equal(abgewiesen.status, 429);
  assert.deepEqual(await abgewiesen.json(), { error: "too_many_requests" });
});

test("Aufrufe vom eigenen Rechner sind vom Limit ausgenommen", async () => {
  assert.deepEqual(await statusVon(LIMIT + 2, () => abrufMitFrist(`${srv.localUrl}/healthz`)), [200, 200, 200, 200, 200]);
});

test("Die Webhooks der Telefonanbieter unter /voice/ sind vom Limit ausgenommen", NUR_MIT_EXTERNER_IP, async () => {
  const webhook = () =>
    abrufMitFrist(`${srv.externalUrl}/voice/status?callId=missing`, { method: "POST", body: new URLSearchParams({ SpeechResult: "" }) });
  assert.deepEqual(await statusVon(LIMIT + 2, webhook), [200, 200, 200, 200, 200]);
});

test("Die Anmeldeauskunft unter /.well-known/ ist vom Limit ausgenommen, damit sich viele neue Kunden über dieselbe Adresse verbinden können", async () => {
  const anmeldeauskunft = () =>
    abrufMitFrist(`${srv.localUrl}/.well-known/oauth-protected-resource`, { headers: { "X-Forwarded-For": "203.0.113.53" } });
  assert.deepEqual(await statusVon(LIMIT + 2, anmeldeauskunft), [200, 200, 200, 200, 200]);
});

test("Hinter dem Proxy von Render zählt das Limit je Absender: Der vierte Aufruf bekommt 429, ein anderer Absender kommt weiter durch", async () => {
  assert.deepEqual(await statusVon(LIMIT + 1, () => rufeAufVon("203.0.113.50")), [200, 200, 200, 429]);
  assert.equal((await rufeAufVon("203.0.113.51")).status, 200);
});

test("Ein über dem Limit abgewiesenes Bild speichert Cloudflare nicht, sonst sähen alle Besucher den Fehler statt des Bildes", async () => {
  const rufeBildAuf = () => abrufMitFrist(`${srv.localUrl}/brand/hermes-icon.png`, { headers: { "X-Forwarded-For": "203.0.113.52" } });
  assert.deepEqual(await statusVon(LIMIT, rufeBildAuf), [200, 200, 200]);
  const abgewiesen = await rufeBildAuf();
  assert.equal(abgewiesen.status, 429);
  assert.equal(abgewiesen.headers.get("retry-after"), "60");
  assert.equal(abgewiesen.headers.get("cache-control"), "no-store");
});

test("Mit Limit 0 bekommt schon der erste Aufruf eines Absenders 429", () => {
  let status = "durchgelassen";
  const res = { set: () => res, json: () => res, status: (code) => ((status = code), res) };
  createRateLimiter(0)({ ip: "203.0.113.62" }, res, () => {});
  assert.equal(status, 429);
});
