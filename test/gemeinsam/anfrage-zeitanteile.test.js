import assert from "node:assert/strict";
import http from "node:http";
import { after, beforeEach, test } from "node:test";

import { addiereZeitanteil, mitZeitanteilen } from "../../src/utils/anfrage-zeitanteile.ts";
import { stoereDatenbank } from "./datenbank-stoerung.js";

const HTTP_OK = 200;
const HTTP_FEHLER = 500;

let antwortStatus = HTTP_OK;

const telnyxStub = http.createServer((req, res) => {
  req.resume();
  res.writeHead(antwortStatus, { "content-type": "application/json" });
  res.end(JSON.stringify(antwortStatus === HTTP_OK ? { data: [] } : { errors: [{ code: "20000", title: "kaputt" }] }));
});
await new Promise((bereit) => telnyxStub.listen(0, "127.0.0.1", bereit));
process.env.TELNYX_API_BASE = `http://127.0.0.1:${telnyxStub.address().port}`;
process.env.TELNYX_API_KEY = "KEYtest-zeitanteile";

const { BOOTSTRAP_TENANT_ID, makePgTestStore } = await import("../pg-helpers.js");
const { numberProvisioning } = await import("../../src/telephony/registry.ts");

const { db, store } = await makePgTestStore();
const { id: callId } = store.createCall({ direction: "outbound", from: "+4930555000443", to: "+4915112340043", goal: "Termin", tenantId: BOOTSTRAP_TENANT_ID, provider: "telnyx" });
await store.persistCall(callId);

const rufeAnbieter = () => numberProvisioning("telnyx").searchNumbers({ countryCode: "US" });
const speichere = () => store.recordFailureReason(callId, "kein-anschluss");

async function anteileVon(arbeit) {
  const anteile = {};
  await mitZeitanteilen(anteile, arbeit);
  return anteile;
}

function nurGefuellt(anteile, feld) {
  assert.deepEqual(Object.keys(anteile), [feld]);
  assert.ok(anteile[feld] > 0, `${feld} ist ${anteile[feld]}, erwartet mehr als 0 ms`);
}

beforeEach(() => {
  antwortStatus = HTTP_OK;
});

after(() => new Promise((fertig) => telnyxStub.close(fertig)));

test("Ein Aufruf beim Anbieter zählt als Anbieterzeit, nicht als Datenbankzeit", async () => {
  nurGefuellt(await anteileVon(rufeAnbieter), "anbieterMs");
});

test("Speichern zählt als Datenbankzeit, nicht als Anbieterzeit", async () => {
  nurGefuellt(await anteileVon(speichere), "datenbankMs");
});

test("Ein gescheiterter Aufruf beim Anbieter zählt mit", async () => {
  antwortStatus = HTTP_FEHLER;
  nurGefuellt(await anteileVon(() => assert.rejects(rufeAnbieter())), "anbieterMs");
});

test("Gescheitertes Speichern zählt mit", async (t) => {
  await stoereDatenbank(t, (text, werte) => db.query(text, werte), { tabelle: "call", bei: "UPDATE" });
  nurGefuellt(await anteileVon(() => assert.rejects(speichere())), "datenbankMs");
});

test("Laufen zwei Anfragen gleichzeitig, zählt jede nur ihre eigenen Aufrufe", async () => {
  const gespeichert = Promise.withResolvers();
  const anbieterGefragt = Promise.withResolvers();
  const [fragtAnbieter, speichert] = await Promise.all([
    anteileVon(async () => {
      await gespeichert.promise;
      await rufeAnbieter();
      anbieterGefragt.resolve();
    }),
    anteileVon(async () => {
      await speichere();
      gespeichert.resolve();
      await anbieterGefragt.promise;
    }),
  ]);
  nurGefuellt(fragtAnbieter, "anbieterMs");
  nurGefuellt(speichert, "datenbankMs");
});

test("Aufrufe außerhalb einer Anfrage gelingen und zählen bei keiner späteren mit", async () => {
  await rufeAnbieter();
  await speichere();
  assert.deepEqual(await anteileVon(async () => {}), {});
});

for (const { fall, dauern, erwartet } of [
  { fall: "Mehrere Aufrufe werden zusammengezählt", dauern: [120, 0.5, 80], erwartet: { anbieterMs: 200.5 } },
  { fall: "Ein Aufruf mit 0 ms ist ein Aufruf", dauern: [0], erwartet: { anbieterMs: 0 } },
])
  test(fall, () => {
    const anteile = {};
    mitZeitanteilen(anteile, () => dauern.forEach((dauer) => addiereZeitanteil("anbieterMs", dauer)));
    assert.deepEqual(anteile, erwartet);
  });
