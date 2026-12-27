import { EventEmitter } from "node:events";
import { after, test } from "node:test";
import assert from "node:assert/strict";

import { BASE_ENV, OWNER_TEST_NUMBER } from "../helpers.js";
import { neuePglite } from "../pglite-helfer.js";
import { poolAufPglite, serverImportieren } from "../abrechnung/server-mit-testdatenbank.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { pgSpeicherUmgebung } from "./pg-start-umgebung.js";
import { pgliteAenderungen } from "./pglite-instanz.js";

const WARTEGRENZE_FEHLER = "timeout exceeded when trying to connect";
const UNBEKANNTE_CALL_ID = "call_gibt_es_nicht_2662";
const IMMER = Number.POSITIVE_INFINITY;
const KEINMAL = 0;
const EINMAL = 1;
const HTTP_OK = 200;
const HTTP_NICHT_ERREICHBAR = 503;
const ZEITGRENZE_MS = 120_000;
const RUHE_DURCHLAEUFE = 5;
const KURZE_HOECHSTDAUER_S = 8;
const VERWORFEN_LOG = "[voice/status] Statusereignis verworfen";
const FEHLGESCHLAGEN_LOG = "[voice/status] Wiederanbindung fehlgeschlagen";
const ANBINDEN_FEHLER_LOG = "[pg] attachActiveCall fehlgeschlagen";

Object.assign(process.env, BASE_ENV, {
  ...pgSpeicherUmgebung("postgres://wiederanbindung-2662.invalid/hermes"),
  SESSION_SECRET: "x",
});

const aenderungen = new EventEmitter();
const aenderungMelden = (quelle) => aenderungen.emit("aenderung", quelle);
pgliteAenderungen.on("aenderung", aenderungMelden);
after(() => pgliteAenderungen.off("aenderung", aenderungMelden));

const protokoll = [];
for (const stufe of ["warn", "error"]) {
  const original = console[stufe].bind(console);
  console[stufe] = (...teile) => {
    protokoll.push(teile.map(String).join(" "));
    aenderungMelden("protokoll");
    original(...teile);
  };
}

const abfragenNachId = new Map();
const pglite = await neuePglite();
const db = {
  query: (text, params) => {
    const id = params?.[0];
    abfragenNachId.set(id, (abfragenNachId.get(id) ?? 0) + 1);
    aenderungMelden("abfrage");
    return pglite.query(text, params);
  },
  exec: (sql) => pglite.exec(sql),
};
const pools = poolAufPglite(db);
const { BOOTSTRAP_TENANT_ID, legeNummernAn, makePgStore, warteBis } = await import("../pg-helpers.js");
const store = await import("../../src/store/eingang.js");
await store.oeffneSpeicher();
await pglite.transaction((tx) => legeNummernAn(tx, { numbers: [{ id: "num_2662", ...OWNER_TEST_NUMBER, tenantId: BOOTSTRAP_TENANT_ID, status: "active", providerNumberId: null }] }));
const [hauptPool] = pools;
const echteVerbindung = hauptPool.connect.bind(hauptPool);
const datenbank = { abweisungen: 0 };
hauptPool.connect = () => {
  if (datenbank.abweisungen <= 0) return echteVerbindung();
  datenbank.abweisungen -= 1;
  return Promise.reject(new Error(WARTEGRENZE_FEHLER));
};

const server = await serverImportieren();
after(() => {
  server.closeAllConnections();
  server.close();
});
const basis = `http://127.0.0.1:${server.address().port}`;

const andereInstanz = makePgStore({ withClient: (arbeit) => arbeit(db) });
await andereInstanz.init();

async function aktiverAnrufDerAnderenInstanz() {
  const anruf = andereInstanz.createCall({ direction: "outbound", from: "+49", to: "+49", tenantId: BOOTSTRAP_TENANT_ID, maxDurationS: KURZE_HOECHSTDAUER_S });
  await andereInstanz.persistCall(anruf.id);
  await andereInstanz.markAnswered(anruf.id);
  return anruf.id;
}

function poolWeistAb(anzahl) {
  datenbank.abweisungen = anzahl;
}

function post(pfad, felder) {
  return abrufMitFrist(`${basis}${pfad}`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(felder).toString(),
  });
}

const postStatus = (callId, status) => post(`/voice/status?callId=${callId}`, { CallStatus: status });

function neueZeilen() {
  const beginn = protokoll.length;
  return (muster) => protokoll.slice(beginn).filter((zeile) => zeile.includes(muster));
}

const warteBisZustand = (t, bedingung) => warteBis(t, { quellen: [aenderungen] }, bedingung);

const ZEILE_SQL = "SELECT status, ended_at FROM call WHERE id = $1";
const zeileVon = async (callId) => (await pglite.query(ZEILE_SQL, [callId])).rows[0] ?? null;

const ruhe = async () => {
  for (let i = 0; i < RUHE_DURCHLAEUFE; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

async function beendetDieNaechsteZustellung(callId) {
  assert.equal((await postStatus(callId, "completed")).status, HTTP_OK);
  const zeile = await zeileVon(callId);
  assert.equal(zeile.status, "completed", "mit der 200 ist das Ende gespeichert");
  assert.ok(zeile.ended_at, "endedAt gesetzt");
}

test("2662 Kriterium 1: Pool weist einmal ab -> 200 nur mit gespeichertem Ende, sonst 503, und die naechste Zustellung beendet den Anruf", { timeout: ZEITGRENZE_MS }, async () => {
  const callId = await aktiverAnrufDerAnderenInstanz();
  poolWeistAb(EINMAL);
  const { status } = await postStatus(callId, "completed");
  const beendet = (await zeileVon(callId)).status === "completed";
  assert.equal(status, beendet ? HTTP_OK : HTTP_NICHT_ERREICHBAR);
  await beendetDieNaechsteZustellung(callId);
});

test("2662 Kriterium 3: Pool weist immer ab -> 503, der Anruf laeuft weiter, und die naechste Zustellung beendet ihn", { timeout: ZEITGRENZE_MS }, async () => {
  const callId = await aktiverAnrufDerAnderenInstanz();
  poolWeistAb(IMMER);
  try {
    assert.equal((await postStatus(callId, "completed")).status, HTTP_NICHT_ERREICHBAR);
  } finally {
    poolWeistAb(KEINMAL);
  }
  assert.equal((await zeileVon(callId)).status, "active");
  assert.equal(store.anrufHierBewacht(callId), false, "der Anruf wurde nicht angebunden");
  await beendetDieNaechsteZustellung(callId);
});

test("2662 Kriterium 4: unbekannte callId bei gesundem Pool -> genau 1 Versuch, keine Wiederholung", { timeout: ZEITGRENZE_MS }, async (t) => {
  const zeilen = neueZeilen();
  const { rows } = await pglite.query("SELECT count(*)::int AS anzahl FROM tenant");
  const mandanten = rows[0].anzahl;
  const antwort = await postStatus(UNBEKANNTE_CALL_ID, "completed");
  assert.equal(antwort.status, HTTP_OK);
  await warteBisZustand(t, () => abfragenNachId.get(UNBEKANNTE_CALL_ID) >= mandanten + EINMAL);
  await ruhe();
  assert.equal(abfragenNachId.get(UNBEKANNTE_CALL_ID), mandanten + EINMAL, "eine Leseabfrage und je Mandant genau eine Abfrage, also ein Versuch");
  assert.equal(zeilen(FEHLGESCHLAGEN_LOG).length, KEINMAL);
  assert.equal(zeilen(VERWORFEN_LOG).length, KEINMAL);
});

test("2662 Statusereignis ohne callId bei abweisendem Pool -> kein Versuch, keine Wiederholung, kein Verwerfen", async () => {
  const zeilen = neueZeilen();
  poolWeistAb(IMMER);
  try {
    const antwort = await post("/voice/status", { CallStatus: "completed" });
    assert.equal(antwort.status, HTTP_OK);
    await ruhe();
  } finally {
    poolWeistAb(KEINMAL);
  }
  assert.equal(zeilen(ANBINDEN_FEHLER_LOG).length, KEINMAL);
  assert.equal(zeilen(FEHLGESCHLAGEN_LOG).length, KEINMAL);
  assert.equal(zeilen(VERWORFEN_LOG).length, KEINMAL);
});
