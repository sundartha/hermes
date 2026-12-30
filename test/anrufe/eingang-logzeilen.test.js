import { after, before, test } from "node:test";
import assert from "node:assert/strict";

import { e164Endung } from "../../src/begriffe/inbound-path-decision.ts";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { TELNYX_TEST_SIGNATURE_HEADERS, postTelnyxIncoming, seedState } from "../helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";
import { vorspannSeedNummer } from "../gemeinsam/vorspann-fahrzeug.js";
import { MEHRERE_MANDANTEN_ENV } from "../helpers/kunde-ohne-restminuten.js";

const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const GRENZE = { timeout: 120_000 };
const ZEILEN_TRENNER = "\n";
const ANTWORTZEILE = "[voice-antwort]";
const WIEDERHOLUNG = "wiederholte_zustellung";
const ABGELEHNTER_BODY = "[voice] body_abgelehnt";

const kunde = (id, nummer) => Object.freeze({ id: `t_logzeilen_${id}`, nummer, callSid: `CA-logzeilen-${id}` });
const KUNDE_OHNE_RESTMINUTEN = kunde("ohne_restminuten", "+4915255550001");
const KUNDE_WIEDERHOLT = kunde("wiederholt", "+4915255550002");
const KUNDE_RUECKFALL = kunde("rueckfall", "+4915255550003");
const KUNDE_OHNE_ROUTE = kunde("ohne_route", "+4915255550004");
const KUNDE_DAUER = kunde("dauer", "+4915255550005");
const KUNDE_NEUSTART = kunde("neustart", "+4915255550006");
const KUNDEN_MIT_RESTMINUTEN = [KUNDE_WIEDERHOLT, KUNDE_RUECKFALL, KUNDE_OHNE_ROUTE, KUNDE_DAUER, KUNDE_NEUSTART];
const KUNDEN = [KUNDE_OHNE_RESTMINUTEN, ...KUNDEN_MIT_RESTMINUTEN];

const saat = () =>
  seedState({
    tenants: KUNDEN.map((eintrag) => ({
      id: eintrag.id,
      status: "active",
      idpSubject: `sub-${eintrag.id}`,
      ownerName: "Kunde Logzeilen",
      kycLevel: "card",
      ...(KUNDEN_MIT_RESTMINUTEN.includes(eintrag) ? kontingentSaat() : {}),
    })),
    numbers: KUNDEN.map(({ id, nummer }) => vorspannSeedNummer({ tenantId: id, nummer })),
  });

const umgebung = {};

before(async () => {
  umgebung.srv = await starteHermesAufTestdatenbank({ seed: saat(), env: { ...MEHRERE_MANDANTEN_ENV, LOG_REQUEST_ID: "true" } });
  await umgebung.srv.sql("UPDATE tenant SET abo_zustand = 'aktiv' WHERE id = ANY($1)", [KUNDEN.map(({ id }) => id)]);
}, GRENZE);

after(() => umgebung.srv?.stop(), GRENZE);

const sende = (pfad, { body, headers = {} }) =>
  abrufMitFrist(`${umgebung.srv.localUrl}${pfad}`, { method: "POST", headers: { ...TELNYX_TEST_SIGNATURE_HEADERS, ...headers }, body });
const sendeFormular = (pfad, felder) => sende(pfad, { body: new URLSearchParams(felder) });
const rufeAn = ({ nummer, callSid }) => postTelnyxIncoming(umgebung.srv, { to: nummer, callSid });

const mit = (zeilen, marke) => zeilen.filter((zeile) => zeile.includes(marke));
const zeilenDer = (antwort) => mit(umgebung.srv.stdout.split(ZEILEN_TRENNER), `rid=${antwort.headers.get("x-request-id")} `);

async function genauEine(t, { antwort, danach, marke, muster }) {
  await umgebung.srv.warteBis(t, () => mit(zeilenDer(danach), marke).length > 0);
  const zeilen = zeilenDer(antwort);
  const treffer = mit(zeilen, marke);
  assert.equal(treffer.length, 1, `genau eine Zeile "${marke}" zu dieser Anfrage:\n${zeilen.join(ZEILEN_TRENNER)}`);
  assert.match(treffer[0], muster);
  return treffer[0];
}

const keineVolleNummer = ({ nummer }) => assert.ok(!umgebung.srv.stdout.includes(nummer), "keine volle Nummer im Log");

async function anrufBeenden(t, { id, callSid }, callId) {
  assert.equal((await sendeFormular(`/voice/status?callId=${callId}`, { CallSid: callSid, CallStatus: "completed" })).status, HTTP_OK);
  await umgebung.srv.warteBis(t, async () => {
    const { rows } = await umgebung.srv.sql("SELECT 1 FROM leitungsplatz WHERE tenant_id = $1", [id]);
    return rows.length === 0;
  });
}

async function angenommenerAnruf(t, angerufener) {
  const antwort = await rufeAn(angerufener);
  const texml = await antwort.text();
  const { rows } = await umgebung.srv.sql("SELECT id FROM call WHERE tenant_id = $1", [angerufener.id]);
  for (const { id } of rows) t.after((haken) => anrufBeenden(haken, angerufener, id), GRENZE);
  assert.equal(antwort.status, HTTP_OK);
  assert.match(texml, /<Dial\b/, `Vorbedingung: der Anruf wird angenommen: ${texml}`);
  assert.equal(rows.length, 1, "Vorbedingung: genau ein Anruf angelegt");
  return { antwort, callId: rows[0].id };
}

async function pruefeWiederholung(t, { weg, erste, zweite, dritte }) {
  const muster = new RegExp(String.raw`\[webhook-idempotenz\] wiederholte_zustellung weg=${weg} art=antwort_wiederholt`);
  await genauEine(t, { antwort: zweite, danach: dritte, marke: WIEDERHOLUNG, muster });
  assert.deepEqual(mit(zeilenDer(erste), WIEDERHOLUNG), [], "die erste Zustellung ist keine Wiederholung");
}

test("Kunde ohne Restminuten: eine Logzeile mit Grund und Endung der Nummer, nie die volle Nummer", GRENZE, async (t) => {
  const antwort = await rufeAn(KUNDE_OHNE_RESTMINUTEN);
  assert.match(antwort.headers.get("content-type"), /^text\/xml/);
  assert.match(await antwort.text(), /<Hangup\/>/);
  const danach = await rufeAn({ ...KUNDE_OHNE_RESTMINUTEN, callSid: `${KUNDE_OHNE_RESTMINUTEN.callSid}-danach` });
  const abweisung = await genauEine(t, { antwort, danach, marke: "[inbound]", muster: /\[inbound\] kostendecke to=/ });
  assert.ok(abweisung.endsWith(`to=${e164Endung(KUNDE_OHNE_RESTMINUTEN.nummer)}`), abweisung);
  keineVolleNummer(KUNDE_OHNE_RESTMINUTEN);
});

test("Wiederholte Zustellung desselben Anrufs: Logzeile mit Weg und Art", GRENZE, async (t) => {
  const { antwort: erste } = await angenommenerAnruf(t, KUNDE_WIEDERHOLT);
  await pruefeWiederholung(t, { weg: "incoming", erste, zweite: await rufeAn(KUNDE_WIEDERHOLT), dritte: await rufeAn(KUNDE_WIEDERHOLT) });
});

test("Unlesbarer Body an /voice/incoming: Antwort 400 und Logzeile mit Status und Typ", GRENZE, async (t) => {
  const kaputt = () => sende("/voice/incoming", { headers: { "Content-Type": "application/json" }, body: "{kaputt" });
  const antwort = await kaputt();
  assert.equal(antwort.status, HTTP_BAD_REQUEST);
  await genauEine(t, { antwort, danach: await kaputt(), marke: ABGELEHNTER_BODY, muster: /status=400 typ=entity\.parse\.failed/ });
});

test("Body mit kaputter Kompression an /voice/incoming: Antwort 400, Logzeile mit Typ unbekannt", GRENZE, async (t) => {
  const headers = { "Content-Type": "application/x-www-form-urlencoded", "Content-Encoding": "gzip" };
  const kaputt = () => sende("/voice/incoming", { headers, body: "kein gzip" });
  const antwort = await kaputt();
  assert.equal(antwort.status, HTTP_BAD_REQUEST);
  await genauEine(t, { antwort, danach: await kaputt(), marke: ABGELEHNTER_BODY, muster: /status=400 typ=unbekannt/ });
});

test("Wiederholter Rueckfall und wiederholtes SIP-Bein: Logzeile mit dem Weg des Webhooks", GRENZE, async (t) => {
  const { callId } = await angenommenerAnruf(t, KUNDE_RUECKFALL);
  const rueckfall = () => sendeFormular(`/voice/el-rueckfall?callId=${callId}&quelle=dial_ende`, { Quelle: "rueckfall" });
  const bein = () => sendeFormular(`/voice/el-bein?callId=${callId}`, { CallStatus: "ringing" });
  await pruefeWiederholung(t, { weg: "el-rueckfall", erste: await rueckfall(), zweite: await rueckfall(), dritte: await rueckfall() });
  await pruefeWiederholung(t, { weg: "el-bein", erste: await bein(), zweite: await bein(), dritte: await bein() });
});

test("Anfrage an einen Voice-Pfad ohne Route: die Antwortzeile nennt ohne-route, der Server laeuft weiter", GRENZE, async (t) => {
  const ohneRoute = () => sendeFormular("/voice/gibt-es-nicht", { Quelle: "ohne-route" });
  const antwort = await ohneRoute();
  assert.ok(antwort.status >= HTTP_BAD_REQUEST);
  await genauEine(t, { antwort, danach: await ohneRoute(), marke: ANTWORTZEILE, muster: /weg=ohne-route ms=\d+ status=\d+ ende=beendet/ });
  await angenommenerAnruf(t, KUNDE_OHNE_ROUTE);
});

test("Jede Antwort der Voice-Webhooks, angenommen oder abgewiesen: eine Logzeile mit Dauer, Status und Ende", GRENZE, async (t) => {
  const abgewiesen = await rufeAn({ ...KUNDE_OHNE_RESTMINUTEN, callSid: `${KUNDE_DAUER.callSid}-abgewiesen` });
  const { antwort: angenommen, callId } = await angenommenerAnruf(t, KUNDE_DAUER);
  const rueckfall = () => sendeFormular(`/voice/el-rueckfall?callId=${callId}&quelle=dial_ende`, { Quelle: "dauer" });
  const gescheitert = await rueckfall();
  const danach = await rueckfall();
  const eingang = /weg=\/voice\/incoming ms=\d+ status=200 ende=beendet/;
  await genauEine(t, { antwort: abgewiesen, danach, marke: ANTWORTZEILE, muster: eingang });
  await genauEine(t, { antwort: angenommen, danach, marke: ANTWORTZEILE, muster: eingang });
  await genauEine(t, { antwort: gescheitert, danach, marke: ANTWORTZEILE, muster: /weg=\/voice\/el-rueckfall ms=\d+ status=200 ende=beendet/ });
  keineVolleNummer(KUNDE_DAUER);
});

test("Wiederholung nach Neustart: Logzeile mit Art keepalive", GRENZE, async (t) => {
  await angenommenerAnruf(t, KUNDE_NEUSTART);
  umgebung.srv = await umgebung.srv.neustart();
  const antwort = await rufeAn(KUNDE_NEUSTART);
  await genauEine(t, { antwort, danach: await rufeAn(KUNDE_NEUSTART), marke: WIEDERHOLUNG, muster: /\[webhook-idempotenz\] wiederholte_zustellung weg=incoming art=keepalive/ });
});
