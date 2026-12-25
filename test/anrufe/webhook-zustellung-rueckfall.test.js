import assert from "node:assert/strict";
import { test } from "node:test";

import { POSTGRES_VARIABLE } from "../gemeinsam/echtes-postgres.js";
import { kriteriumLauf } from "../gemeinsam/kriterium-lauf.mjs";
import { warteBis } from "../pg-helpers.js";
import {
  antwortVon,
  mitInstanzenAufPostgres,
  signierteRueckfallZustellung,
} from "./zwei-instanzen-postgres.js";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const ABLAGE_TABELLE = "webhook_zustellung";
const KRITERIUM_NAME = "S4-K1";
const RUECKFALL_QUELLE = "dial_ende";
const EIGENE_VERARBEITUNG_LOG = /\[el-rueckfall\] \{"callId":"call_s4b"/;
const WIEDERHOLT_LOG = /\[webhook-idempotenz\] wiederholte_zustellung weg=el-rueckfall art=antwort_wiederholt/;
const LEER_ODER_AUFLEGEN = /^\s*(<\?xml[^>]*\?>\s*)?<Response(\s*\/>|>\s*(<Hangup\s*\/>\s*)?<\/Response>)\s*$/;

const rueckfall = (signer, { callId, callSid, quelle = RUECKFALL_QUELLE, zusatz = {} }) =>
  signierteRueckfallZustellung(signer, { callId, quelle, felder: { CallSid: callSid, ...zusatz } });

async function zeilenMitAntwort(sql) {
  const { rows } = await sql(`SELECT DISTINCT kennung FROM ${ABLAGE_TABELLE} WHERE koerper IS NOT NULL`);
  return rows;
}

const zeilenMitAntwortBis = (t, { sql, aenderungen }, genug) =>
  warteBis(t, { quellen: [aenderungen] }, async () => {
    const zeilen = await zeilenMitAntwort(sql);
    return genug(zeilen) && zeilen;
  });

const imLogVon = (t, instanz, muster) =>
  warteBis(t, { quellen: [instanz.ereignisse], kind: instanz.child, ausgabe: () => instanz.stdout }, () => muster.test(instanz.stdout));

test("S4-K1: derselbe Rückfall gleichzeitig an Instanz A und B ergibt zweimal dasselbe XML", async (t) => {
  await mitInstanzenAufPostgres(t, { anrufe: ["call_s4"] }, async ({ instanzen: [a, b], signer }) => {
    const zustellung = rueckfall(signer, { callId: "call_s4", callSid: "CArueck01", quelle: "frist" });
    const [vonA, vonB] = await Promise.all([antwortVon(a, zustellung), antwortVon(b, zustellung)]);
    for (const antwort of [vonA, vonB]) {
      assert.equal(antwort.status, HTTP_OK);
      assert.match(antwort.contentType, /^text\/xml/);
      assert.match(antwort.xml, LEER_ODER_AUFLEGEN);
    }
    assert.equal(vonB.xml, vonA.xml, "Byte für Byte dasselbe XML");
  });
});

test("S4-K2: Rückfall mit anderem Körper an B liefert nach A das XML von A, ohne Neuberechnung", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitInstanzenAufPostgres(t, { anrufe: ["call_s4b"], aenderungen: true }, async ({ instanzen: [a, b], sql, signer, aenderungen }) => {
    const vonA = await antwortVon(a, rueckfall(signer, { callId: "call_s4b", callSid: "CArueck02" }));
    assert.equal(vonA.status, HTTP_OK);
    assert.match(vonA.xml, LEER_ODER_AUFLEGEN);
    await zeilenMitAntwortBis(t, { sql, aenderungen }, (zeilen) => zeilen.length > 0);
    assert.ok((await zeilenMitAntwort(sql)).length > 0, "die Zeile trägt laut SQL eine Antwort");

    const wiederholung = rueckfall(signer, { callId: "call_s4b", callSid: "CArueck02", zusatz: { Wiederholt: "1" } });
    const vonB = await antwortVon(b, wiederholung);
    assert.equal(vonB.status, HTTP_OK);
    assert.equal(vonB.xml, vonA.xml, "Byte für Byte das XML von A");
    await imLogVon(t, b, WIEDERHOLT_LOG);
    assert.doesNotMatch(b.stdout, EIGENE_VERARBEITUNG_LOG, "B hat den Rückfall nicht selbst verarbeitet");
  });
});

test("S4-K2b: Rückfall mit gültiger Signatur, aber fremdem CallSid bekommt nicht das XML von A, mit demselben CallSid schon", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitInstanzenAufPostgres(
    t,
    { anzahl: 3, anrufe: ["call_s4b"], aenderungen: true },
    async ({ instanzen: [a, b, c], sql, signer, aenderungen }) => {
      const vonA = await antwortVon(a, rueckfall(signer, { callId: "call_s4b", callSid: "CArueck02" }));
      await zeilenMitAntwortBis(t, { sql, aenderungen }, (zeilen) => zeilen.length > 0);

      const gleicherCallSid = rueckfall(signer, { callId: "call_s4b", callSid: "CArueck02", zusatz: { Wiederholt: "1" } });
      const positivkontrolle = await antwortVon(c, gleicherCallSid);
      assert.equal(positivkontrolle.xml, vonA.xml, "Positivkontrolle: gleicher CallSid liefert das XML von A");
      assert.equal((await zeilenMitAntwort(sql)).length, 1, "mit demselben CallSid bleibt es bei einer Zeile");

      const vonB = await antwortVon(b, rueckfall(signer, { callId: "call_s4b", callSid: "CArueck99" }));
      assert.equal(vonB.status, HTTP_OK);
      assert.match(vonB.xml, LEER_ODER_AUFLEGEN);
      await imLogVon(t, b, EIGENE_VERARBEITUNG_LOG);
      assert.doesNotMatch(b.stdout, WIEDERHOLT_LOG, "B hat keine Antwort aus der Ablage von A ausgeliefert");
      const zeilen = await zeilenMitAntwortBis(t, { sql, aenderungen }, (gelesen) => gelesen.length === 1);
      assert.equal(zeilen.length, 1, "fremder CallSid legt keine Antwort unter der Kennung von A ab");
    },
  );
});

test("S4-K12: unter CI und ohne Postgres-Adresse schlägt der Rückfall-Abnahmetest fehl, statt zu überspringen", () => {
  const umgebung = { ...process.env, CI: "true" };
  delete umgebung[POSTGRES_VARIABLE];
  delete umgebung.NODE_TEST_CONTEXT;
  const lauf = kriteriumLauf("test/anrufe/webhook-zustellung-rueckfall.test.js", `${KRITERIUM_NAME}:`, umgebung);
  assert.notEqual(lauf.status, 0, `der Lauf darf nicht grün sein:\n${lauf.stdout}`);
  assert.match(lauf.stdout + lauf.stderr, new RegExp(`${POSTGRES_VARIABLE} fehlt unter CI|braucht ${POSTGRES_VARIABLE}`));
});
