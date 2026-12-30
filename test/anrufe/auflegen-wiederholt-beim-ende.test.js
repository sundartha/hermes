import { after, before, test } from "node:test";
import assert from "node:assert/strict";

import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { OWNER_TEST_FIRST_NAME, makeTelnyxSigner, nowSeconds, seedCall, seedState } from "../helpers.js";
import { legeAnrufeAn, starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { elInboundInitSpawnEnv, isoVor } from "../_iel-inbound-harness.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { ELEVENLABS_AUFLEGEN_SCHLUESSEL, TELNYX_AUFLEGEN_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { warteAuf } from "../gemeinsam/instanz-ausgabe.js";
import { starteAttrappe } from "./attrappen-server.js";
import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";

const ZEITGRENZE_MS = 120_000;
const GRENZE = { timeout: ZEITGRENZE_MS };
const HTTP_OK = 200;
const HTTP_NICHT_GEFUNDEN = 404;
const HTTP_NICHT_VERARBEITBAR = 422;
const HTTP_SERVER_FEHLER = 500;
const AUDIO_BYTES = 200_000;
const WAHL_PFAD = "/v2/calls";
const TEXML_ANRUF = "/Calls/";
const GESPRAECH_PFAD = "/v1/convai/conversations/";
const TAKT_MS = 40;
const ERNEUT_MS = 300;
const WARTEZEIT_MS = 60_000;
const SCHEITERT = Object.freeze({ status: HTTP_SERVER_FEHLER, code: "10007" });
const SCHON_BEENDET = Object.freeze({ status: HTTP_NICHT_VERARBEITBAR, code: "90018" });
const ERST_SCHEITERN_DANN_SCHON_BEENDET = Object.freeze([SCHEITERT, SCHON_BEENDET]);
const ENDGRUND_MINUTEN_AUFGEBRAUCHT = "budget-exhausted";
const TEXML_ANGENOMMEN = Object.freeze({ status: HTTP_OK });
const TEXML_SCHEITERT = Object.freeze({ status: HTTP_SERVER_FEHLER, code: "10007" });
const TEXML_UNBEKANNT = Object.freeze({ status: HTTP_NICHT_GEFUNDEN });
const TEXML_ABGELEHNT = Object.freeze({ status: HTTP_NICHT_VERARBEITBAR, code: "10032" });
const STUFE_WARNUNG = "[stufe:warnung]";
const LOGSTUFEN = [
  "const warnung = console.warn.bind(console);",
  `console.warn = (...teile) => warnung(${JSON.stringify(STUFE_WARNUNG)}, ...teile);`,
].join("\n");

const KUNDE_OHNE_MINUTEN = "t_9010_ohne_minuten";
const LAEUFT_SEIT_S = 90;
const HOECHSTDAUER_S = 60;
const HOECHSTDAUER_ERREICHT_IN_S = 2;
const LANGE_HOECHSTDAUER_S = 1_800;

const ABBRUCH = seedCall({
  id: "call_9010_abbruch",
  provider: "telnyx",
  costProfile: KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI,
  status: "active",
  callControlId: "cc_9010_abbruch",
  elCallControlId: "cc_9010_abbruch_el",
  maxDurationS: LANGE_HOECHSTDAUER_S,
});

const eingehendNurTexml = (name, maxDurationS = LANGE_HOECHSTDAUER_S) =>
  seedCall({
    id: `call_9010_eingehend_${name}`,
    provider: "telnyx",
    direction: "inbound",
    status: "active",
    twilioSid: `CA_9010_eingehend_${name}`,
    maxDurationS,
  });

const EINGEHEND_ABBRUCH = eingehendNurTexml("abbruch");
const EINGEHEND_STATUS_MELDET_ENDE = eingehendNurTexml("status_meldet_ende");
const EINGEHEND_UNBEKANNT = eingehendNurTexml("unbekannt");
const EINGEHEND_ABGELEHNT = eingehendNurTexml("abgelehnt");
const EINGEHEND_HOECHSTDAUER = eingehendNurTexml("hoechstdauer", HOECHSTDAUER_S);

const MIT_LEITUNG_UND_SID = seedCall({
  id: "call_9010_leitung_und_sid",
  provider: "telnyx",
  status: "active",
  callControlId: "cc_9010_leitung_und_sid",
  twilioSid: "CA_9010_leitung_und_sid",
  maxDurationS: LANGE_HOECHSTDAUER_S,
});

const OHNE_KENNUNG = seedCall({
  id: "call_9010_ohne_kennung",
  provider: "telnyx",
  status: "active",
  maxDurationS: LANGE_HOECHSTDAUER_S,
});

const umgebung = {};
const telnyx = { anfragen: [], auflegen: [], texml: [], gewaehlt: [], antworten: new Map(), texmlAntworten: new Map(), gewaehlteScheiternZuerst: false };

const leseRumpf = async (anfrage) => {
  const teile = [];
  for await (const teil of anfrage) teile.push(teil);
  return Buffer.concat(teile).toString();
};

const json = (antwort, status, rumpf) => {
  antwort.writeHead(status, { "content-type": "application/json" });
  antwort.end(JSON.stringify(rumpf));
};

const leitungAus = (pfad) => decodeURIComponent(pfad.split("/")[3]);

function antwortenFuer(leitung) {
  if (!telnyx.antworten.has(leitung) && telnyx.gewaehlteScheiternZuerst && telnyx.gewaehlt.includes(leitung))
    telnyx.antworten.set(leitung, [...ERST_SCHEITERN_DANN_SCHON_BEENDET]);
  return telnyx.antworten.get(leitung);
}

async function beantworteAuflegen(antwort, pfad) {
  const leitung = leitungAus(pfad);
  telnyx.auflegen.push(leitung);
  umgebung.attrappe.ereignisse.emit("aenderung", "auflegen");
  const folge = antwortenFuer(leitung) ?? [];
  const naechste = folge.length > 1 ? folge.shift() : folge[0];
  await naechste?.erstNach;
  if (!naechste) return json(antwort, HTTP_OK, { data: { result: "ok" } });
  return json(antwort, naechste.status, { errors: [{ code: naechste.code, title: "Fehler" }] });
}

const naechsteAntwort = (folge = []) => (folge.length > 1 ? folge.shift() : folge[0]);

async function beantworteTexml(antwort, pfad) {
  telnyx.texml.push(pfad);
  const [ohneAbfrage] = pfad.split("?");
  const sid = decodeURIComponent(ohneAbfrage.slice(ohneAbfrage.indexOf(TEXML_ANRUF) + TEXML_ANRUF.length));
  const naechste = naechsteAntwort(telnyx.texmlAntworten.get(sid)) ?? TEXML_ANGENOMMEN;
  if (naechste.status === HTTP_OK) return json(antwort, HTTP_OK, { sid, status: "completed" });
  return json(antwort, naechste.status, { errors: naechste.code ? [{ code: naechste.code, title: "Fehler" }] : [{ title: "Resource not found" }] });
}

function beantworteWahl(antwort, rumpf) {
  const leitung = `cc_${JSON.parse(rumpf).command_id}`;
  telnyx.gewaehlt.push(leitung);
  return json(antwort, HTTP_OK, { data: { call_control_id: leitung } });
}

async function beantworte(anfrage, antwort) {
  const rumpf = await leseRumpf(anfrage);
  telnyx.anfragen.push(anfrage.url);
  if (anfrage.url.startsWith("/v1/text-to-speech/")) {
    antwort.writeHead(HTTP_OK, { "content-type": "audio/mpeg" });
    return antwort.end(Buffer.alloc(AUDIO_BYTES, 1));
  }
  if (anfrage.url === WAHL_PFAD) return beantworteWahl(antwort, rumpf);
  if (anfrage.url.endsWith("/actions/hangup")) return beantworteAuflegen(antwort, anfrage.url);
  if (anfrage.url.startsWith(GESPRAECH_PFAD)) return json(antwort, HTTP_NICHT_GEFUNDEN, { detail: { status: "conversation_not_found" } });
  const texml = anfrage.url.includes(TEXML_ANRUF);
  if (texml && anfrage.method === "GET") return json(antwort, HTTP_OK, { status: "in-progress" });
  if (texml) return beantworteTexml(antwort, anfrage.url);
  return json(antwort, HTTP_OK, { data: { result: "ok" } });
}

before(async () => {
  umgebung.attrappe = await starteAttrappe(beantworte);
  umgebung.signer = makeTelnyxSigner();
  const env = {
    ...elInboundInitSpawnEnv("agent_9010_ende"),
    ELEVENLABS_OUTBOUND_ENABLED: "true",
    ELEVENLABS_OUTBOUND_UEBER_TELNYX: "true",
    ELEVENLABS_OUTBOUND_VORSPANN: "true",
    TELNYX_CALL_CONTROL_APP_ID: "cc_app_9010_ende",
    ELEVENLABS_API_KEY: ELEVENLABS_AUFLEGEN_SCHLUESSEL,
    ELEVENLABS_API_BASE: umgebung.attrappe.url,
    ELEVENLABS_AGENT_PHONE_NUMBER_ID: "phnum_9010_ende",
    ELEVENLABS_RESULT_POLL_MS: "60000",
    TELNYX_API_BASE: umgebung.attrappe.url,
    TELNYX_API_KEY: TELNYX_AUFLEGEN_SCHLUESSEL,
    TELNYX_CONNECTION_ID: "conn_9010_ende",
    TELNYX_ACCOUNT_SID: "acct_9010_ende",
    SKIP_TWILIO_SIGNATURE_CHECK: "false",
    TELNYX_PUBLIC_KEY: umgebung.signer.publicKeyBase64,
    PUBLIC_URL: "https://agent.test",
    FRISTEN_TAKT_MS: String(TAKT_MS),
    NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(LOGSTUFEN)}`,
  };
  const seed = seedState({
    tenants: [
      { id: BOOTSTRAP_TENANT_ID, status: "active", ownerName: "Jonas Beispiel", firstName: OWNER_TEST_FIRST_NAME },
      { id: KUNDE_OHNE_MINUTEN, status: "active", idpSubject: "sub-9010-ohne-minuten", ownerName: "Kunde ohne Minuten", kycLevel: "card", stripePlanSlug: "starter" },
    ],
  });
  const starte = (erneutMs) => starteHermesAufTestdatenbank({ env: { ...env, AUFLEGEN_ERNEUT_MS: String(erneutMs) }, seed });
  await Promise.all([
    starte(ERNEUT_MS).then((srv) => {
      umgebung.srv = srv;
    }),
    starte(WARTEZEIT_MS).then((srv) => {
      umgebung.ohneTakte = srv;
    }),
  ]);
  await umgebung.ohneTakte.hintergrund.anhalten();
}, GRENZE);

after(async () => {
  await Promise.all([umgebung.srv?.stop(), umgebung.ohneTakte?.stop()]);
  await umgebung.attrappe?.close();
});

const auflegeBefehle = (leitung) => telnyx.auflegen.filter((eintrag) => eintrag === leitung).length;
const texmlBefehle = (sid) => telnyx.texml.filter((pfad) => pfad.includes(`${TEXML_ANRUF}${sid}`)).length;

const fristenTakt = () => umgebung.ohneTakte.hintergrund.starte("fristen");

const WARTEZEIT_VERGEHT_SQL = `UPDATE leitung_auflegen SET faellig_um = faellig_um - $2::int * interval '1 millisecond',
  lease_bis = lease_bis - $2::int * interval '1 millisecond' WHERE call_id = $1`;

async function taktNachDerWartezeit(callId) {
  await umgebung.ohneTakte.sql(WARTEZEIT_VERGEHT_SQL, [callId, WARTEZEIT_MS]);
  await fristenTakt();
}

async function wiederholtErstNachDerWartezeit(callId, befehle) {
  assert.equal(befehle(), 1, "beim Beenden geht ein Befehl hinaus");
  await fristenTakt();
  assert.equal(befehle(), 1, "solange die Wartezeit laeuft, folgt kein zweiter Befehl");
  await taktNachDerWartezeit(callId);
  assert.equal(befehle(), 2, "nach der Wartezeit folgt ohne Ereignis von aussen genau ein zweiter Befehl");
}

async function nachDerWartezeitUnveraendert(callId, befehle, meldung) {
  const bisher = befehle();
  await taktNachDerWartezeit(callId);
  assert.equal(befehle(), bisher, meldung);
}

async function befehleBis(t, { gezaehlt, anzahl, was }) {
  await warteAuf(
    () => `${anzahl} ${was}, bisher ${gezaehlt()}`,
    (signal) => umgebung.srv.warteBis({ signal }, () => gezaehlt() >= anzahl, [umgebung.attrappe.ereignisse]),
    t.signal,
  );
  return gezaehlt();
}

const auflegeBefehleBis = (t, leitung, anzahl) => befehleBis(t, { gezaehlt: () => auflegeBefehle(leitung), anzahl, was: `Auflegebefehle fuer ${leitung}` });

const legeLaufendenAnruf = (call, abgehobenUm = isoVor(LAEUFT_SEIT_S)) =>
  legeAnrufeAn({ query: umgebung.ohneTakte.sql }, [{ ...call, startedAt: abgehobenUm, answeredAt: abgehobenUm }]);

const HOECHSTDAUER_VERGEHT_SQL = "UPDATE anruf_frist SET faellig_um = faellig_um - $2::int * interval '1 second' WHERE call_id = $1 AND art = 'hoechstdauer'";

async function erreichtDieHoechstdauer(call) {
  await legeLaufendenAnruf(call, isoVor(0));
  await fristenTakt();
  assert.equal((await anrufende(call.id, umgebung.ohneTakte)).status, "active", "vor der Hoechstdauer laeuft der Anruf weiter");
  await umgebung.ohneTakte.sql(HOECHSTDAUER_VERGEHT_SQL, [call.id, call.maxDurationS]);
}

const ausgehendVerbundenMit = ({ id, tenantId, hoechstdauerS, leitung }) =>
  seedCall({ id, tenantId, provider: "telnyx", costProfile: KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI, status: "active", callControlId: leitung, maxDurationS: hoechstdauerS });

const ENDE_SQL = `SELECT c.status, c.failure_reason, c.ended_at, c.billed_at,
    (SELECT COALESCE(sum(quantity), 0)::int FROM usage_event u WHERE u.call_id = c.id) AS gebuchte_minuten
  FROM call c WHERE c.id = $1`;

async function anrufende(callId, srv = umgebung.srv) {
  const {
    rows: [zeile],
  } = await srv.sql(ENDE_SQL, [callId]);
  return { status: zeile.status, grund: zeile.failure_reason, ende: zeile.ended_at && new Date(zeile.ended_at).toISOString(), abgerechnet: zeile.billed_at && new Date(zeile.billed_at).toISOString(), minuten: zeile.gebuchte_minuten };
}

async function endetUndLegtErneutAuf(t, { callId, leitung }) {
  const srv = umgebung.ohneTakte;
  const befehle = () => auflegeBefehle(leitung);
  const { promise: ersterBefehlBeantwortet, resolve: gibErstenBefehlFrei } = Promise.withResolvers();
  telnyx.antworten.set(leitung, [{ ...SCHEITERT, erstNach: ersterBefehlBeantwortet }, SCHON_BEENDET]);
  const takt = fristenTakt();
  try {
    await srv.warteBis(t, () => befehle() >= 1, [umgebung.attrappe.ereignisse]);
    const waehrendDesErstenBefehls = await anrufende(callId, srv);
    assert.notEqual(waehrendDesErstenBefehls.status, "active", "der Anruf steht auf beendet, solange der erste Auflegebefehl noch unbeantwortet ist");
    assert.notEqual(waehrendDesErstenBefehls.ende, null, "das Ende ist geschrieben, bevor Telnyx den ersten Auflegebefehl beantwortet");
  } finally {
    gibErstenBefehlFrei();
  }
  await takt;
  await srv.hintergrund.abwarten();
  const beendet = await anrufende(callId, srv);
  assert.notEqual(beendet.abgerechnet, null, "der beendete Anruf ist abgerechnet");

  await wiederholtErstNachDerWartezeit(callId, befehle);
  await nachDerWartezeitUnveraendert(callId, befehle, "nach 90018 auf den zweiten Befehl folgt kein dritter");
  assert.deepEqual(await anrufende(callId, srv), beendet, "Ende, Status und gebuchte Minuten bleiben, wie sie beim Beenden geschrieben wurden; die Versuche danach kosten den Kunden nichts");
  return beendet;
}

test("9010 H2 K1: endet ein Gespraech wegen aufgebrauchter Minuten und scheitert das erste Auflegen mit 500, steht der Anruf sofort auf beendet, und die Leitung wird ohne Ereignis von aussen erneut aufgelegt", GRENZE, async (t) => {
  const callId = "call_9010_minuten";
  const leitung = "cc_9010_minuten";
  await legeLaufendenAnruf(ausgehendVerbundenMit({ id: callId, tenantId: KUNDE_OHNE_MINUTEN, hoechstdauerS: LANGE_HOECHSTDAUER_S, leitung }));

  const beendet = await endetUndLegtErneutAuf(t, { callId, leitung });
  assert.equal(beendet.grund, ENDGRUND_MINUTEN_AUFGEBRAUCHT, "der Anruf endet, weil die Minuten aufgebraucht sind");
});

test("9010 H2 K1: endet ein Gespraech wegen der Hoechstdauer und scheitert das erste Auflegen mit 500, steht der Anruf sofort auf beendet, und die Leitung wird ohne Ereignis von aussen erneut aufgelegt", GRENZE, async (t) => {
  const callId = "call_9010_hoechstdauer";
  const leitung = "cc_9010_hoechstdauer";
  await erreichtDieHoechstdauer(ausgehendVerbundenMit({ id: callId, tenantId: BOOTSTRAP_TENANT_ID, hoechstdauerS: HOECHSTDAUER_S, leitung }));

  const beendet = await endetUndLegtErneutAuf(t, { callId, leitung });
  assert.notEqual(beendet.grund, ENDGRUND_MINUTEN_AUFGEBRAUCHT, "der Anruf des Betreibers endet an der Hoechstdauer, nicht an den Minuten");
});

test("9010 H2 K2: bricht cancel_call einen laufenden Anruf ab und scheitert das erste Auflegen beider Leitungen, antwortet die Route sofort, und fuer beide Leitungen folgt ein zweiter Befehl", GRENZE, async () => {
  const leitungen = [ABBRUCH.callControlId, ABBRUCH.elCallControlId];
  for (const leitung of leitungen) telnyx.antworten.set(leitung, [SCHEITERT, SCHON_BEENDET]);
  await legeLaufendenAnruf(ABBRUCH);

  assert.deepEqual(await brichAbOhneTakte(ABBRUCH), { status: "cancelled" });
  assert.deepEqual(leitungen.map(auflegeBefehle), [1, 1], "beim Abbruch geht je Leitung ein Befehl hinaus");

  await fristenTakt();
  assert.deepEqual(leitungen.map(auflegeBefehle), [1, 1], "solange die Wartezeit laeuft, folgt fuer keine Leitung ein zweiter Befehl");
  await taktNachDerWartezeit(ABBRUCH.id);
  assert.deepEqual(leitungen.map(auflegeBefehle), [2, 2], "nach der Wartezeit folgt je Leitung, zum Angerufenen und zu ElevenLabs, genau ein zweiter Befehl");
});

const hermesSql = (...abfrage) => umgebung.srv.sql(...abfrage);

async function anrufStarten(to) {
  await umgebung.srv.sql("DELETE FROM leitungsplatz");
  return abrufMitFrist(
    `${umgebung.srv.localUrl}/api/calls`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ to, objective: "Termin am Donnerstag vereinbaren", opening_sentence: "Es geht um Folgendes: Termin am Donnerstag vereinbaren." }),
    },
  );
}

test("9010 H2 K3: scheitert der Anrufstart, nachdem die Leitung schon gewaehlt war, und scheitert das Auflegen mit 500, wird die Leitung ohne Ereignis von aussen erneut aufgelegt", GRENZE, async (t) => {
  const vorher = telnyx.gewaehlt.length;
  const stoerung = await stoereDatenbank(t, hermesSql, { tabelle: "call", bei: "UPDATE", wenn: "NEW.call_control_id IS DISTINCT FROM OLD.call_control_id" });
  telnyx.gewaehlteScheiternZuerst = true;
  await anrufStarten("+4915112389020");
  await stoerung.beheben();
  const [leitung] = telnyx.gewaehlt.slice(vorher);
  assert.ok(leitung, "Vorbedingung: die Leitung zum Angerufenen wurde gewaehlt");
  assert.ok((await auflegeBefehleBis(t, leitung, 1)) >= 1, "Vorbedingung: Hermes legt die gewaehlte Leitung nach dem Startfehler auf");

  assert.equal(await auflegeBefehleBis(t, leitung, 2), 2, "nach dem gescheiterten ersten Auflegebefehl geht ohne Ereignis von aussen ein zweiter hinaus");
});

async function brichAb(call, srv = umgebung.srv) {
  const antwort = await abrufMitFrist(`${srv.localUrl}/api/calls/${call.id}/cancel`, { method: "POST" });
  assert.equal(antwort.status, HTTP_OK);
  const ergebnis = await antwort.json();
  assert.equal(ergebnis.status, "cancelled");
  return ergebnis;
}

async function brichAbOhneTakte(call) {
  const ergebnis = await brichAb(call, umgebung.ohneTakte);
  await umgebung.ohneTakte.hintergrund.abwarten();
  assert.equal((await anrufende(call.id, umgebung.ohneTakte)).status, "cancelled");
  return ergebnis;
}

test("9010 H2: hat ein Anruf eine Leitung der Anrufsteuerung und eine TeXML-Sid, wird nur die Leitung aufgelegt, nie ueber die TeXML-Schnittstelle", GRENZE, async () => {
  telnyx.antworten.set(MIT_LEITUNG_UND_SID.callControlId, [SCHON_BEENDET]);
  await legeLaufendenAnruf(MIT_LEITUNG_UND_SID);
  await brichAbOhneTakte(MIT_LEITUNG_UND_SID);

  assert.equal(auflegeBefehle(MIT_LEITUNG_UND_SID.callControlId), 1, "beim Abbruch geht ein Befehl an die Leitung hinaus");
  await nachDerWartezeitUnveraendert(MIT_LEITUNG_UND_SID.id, () => auflegeBefehle(MIT_LEITUNG_UND_SID.callControlId), "nach 90018 folgt kein weiterer Auflegebefehl");
  assert.equal(texmlBefehle(MIT_LEITUNG_UND_SID.twilioSid), 0, "die TeXML-Sid wird nicht benutzt, wenn es eine Leitung gibt");
});

test("9010 H2: hat ein Anruf weder Leitung noch Sid, geht beim Abbruch kein Befehl an Telnyx", GRENZE, async () => {
  await legeLaufendenAnruf(OHNE_KENNUNG);
  const vorher = telnyx.anfragen.length;
  await brichAbOhneTakte(OHNE_KENNUNG);

  await taktNachDerWartezeit(OHNE_KENNUNG.id);
  assert.deepEqual(telnyx.anfragen.slice(vorher).filter((pfad) => pfad.endsWith("/actions/hangup") || pfad.includes(TEXML_ANRUF)), [], "ohne Kennung gibt es nichts aufzulegen");
});

const logZeilen = () => umgebung.ohneTakte.stdout.split("\n");
const warnungenMit = (...teile) => logZeilen().filter((zeile) => zeile.includes(STUFE_WARNUNG) && teile.every((teil) => zeile.includes(teil)));

function meldeEndstatus(call) {
  const rumpf = new URLSearchParams({ CallSid: call.twilioSid, CallStatus: "completed" }).toString();
  const zeit = String(nowSeconds());
  return abrufMitFrist(`${umgebung.ohneTakte.localUrl}/voice/status?callId=${call.id}`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", "telnyx-timestamp": zeit, "telnyx-signature-ed25519": umgebung.signer.sign(zeit, rumpf) },
    body: rumpf,
  });
}

test("9010 H3 K1: wird ein eingehender Anruf mit nur einer TeXML-Sid per cancel_call beendet und scheitert das erste endCall mit 500, antwortet die Route sofort, und ohne Ereignis von aussen geht ein zweites endCall hinaus", GRENZE, async () => {
  const sid = EINGEHEND_ABBRUCH.twilioSid;
  telnyx.texmlAntworten.set(sid, [TEXML_SCHEITERT, TEXML_UNBEKANNT]);
  await legeLaufendenAnruf(EINGEHEND_ABBRUCH);

  await brichAbOhneTakte(EINGEHEND_ABBRUCH);

  await wiederholtErstNachDerWartezeit(EINGEHEND_ABBRUCH.id, () => texmlBefehle(sid));
  await nachDerWartezeitUnveraendert(EINGEHEND_ABBRUCH.id, () => texmlBefehle(sid), "nach 404 auf das zweite endCall folgt kein drittes");
  assert.equal(auflegeBefehle(sid), 0, "die TeXML-Sid geht nie als Leitung an die Anrufsteuerung");
});

test("9010 H3 K1: endet ein eingehender Anruf mit nur einer TeXML-Sid an der Hoechstdauer und scheitert das erste endCall mit 500, steht er sofort auf beendet, und ohne Ereignis von aussen geht ein zweites endCall hinaus", GRENZE, async () => {
  const { id, twilioSid: sid } = EINGEHEND_HOECHSTDAUER;
  telnyx.texmlAntworten.set(sid, [TEXML_SCHEITERT, TEXML_UNBEKANNT]);
  await erreichtDieHoechstdauer(EINGEHEND_HOECHSTDAUER);
  await fristenTakt();
  assert.notEqual((await anrufende(id, umgebung.ohneTakte)).status, "active", "der Anruf steht nach dem ersten endCall auf beendet");

  await wiederholtErstNachDerWartezeit(id, () => texmlBefehle(sid));
  await nachDerWartezeitUnveraendert(id, () => texmlBefehle(sid), "nach 404 auf das zweite endCall folgt kein drittes");
});

test("9010 H3 K2: nimmt Telnyx das endCall an, wird es wiederholt, bis /voice/status das Ende fuer diese CallSid meldet; danach folgt kein weiteres", GRENZE, async () => {
  const sid = EINGEHEND_STATUS_MELDET_ENDE.twilioSid;
  telnyx.texmlAntworten.set(sid, [TEXML_ANGENOMMEN]);
  await legeLaufendenAnruf(EINGEHEND_STATUS_MELDET_ENDE);

  await brichAbOhneTakte(EINGEHEND_STATUS_MELDET_ENDE);
  await wiederholtErstNachDerWartezeit(EINGEHEND_STATUS_MELDET_ENDE.id, () => texmlBefehle(sid));

  const antwort = await meldeEndstatus(EINGEHEND_STATUS_MELDET_ENDE);
  assert.equal(antwort.status, HTTP_OK);
  await umgebung.ohneTakte.hintergrund.abwarten();
  await nachDerWartezeitUnveraendert(EINGEHEND_STATUS_MELDET_ENDE.id, () => texmlBefehle(sid), "nach dem Endstatus ueber /voice/status geht fuer diese CallSid kein endCall mehr hinaus");
});

test("9010 H3 K2: antwortet Telnyx auf das endCall mit 404, folgt kein weiteres, und eine Warnung mit der CallSid steht im Protokoll", GRENZE, async (t) => {
  const sid = EINGEHEND_UNBEKANNT.twilioSid;
  telnyx.texmlAntworten.set(sid, [TEXML_UNBEKANNT]);
  await legeLaufendenAnruf(EINGEHEND_UNBEKANNT);

  await brichAbOhneTakte(EINGEHEND_UNBEKANNT);
  assert.equal(texmlBefehle(sid), 1, "beim Abbruch geht ein endCall hinaus");
  await warteAuf(() => `eine Warnung mit der CallSid ${sid}, die Telnyx nicht kennt`, (signal) => umgebung.ohneTakte.warteBis({ signal }, () => warnungenMit(sid).length >= 1), t.signal);
  await nachDerWartezeitUnveraendert(EINGEHEND_UNBEKANNT.id, () => texmlBefehle(sid), "nach 404 folgt kein weiteres endCall");
});

test("9010 H3 K3: antwortet Telnyx auf das endCall mit 422, wird es ohne Ereignis von aussen wiederholt", GRENZE, async () => {
  const sid = EINGEHEND_ABGELEHNT.twilioSid;
  telnyx.texmlAntworten.set(sid, [TEXML_ABGELEHNT, TEXML_UNBEKANNT]);
  await legeLaufendenAnruf(EINGEHEND_ABGELEHNT);

  await brichAbOhneTakte(EINGEHEND_ABGELEHNT);

  await wiederholtErstNachDerWartezeit(EINGEHEND_ABGELEHNT.id, () => texmlBefehle(sid));
  await nachDerWartezeitUnveraendert(EINGEHEND_ABGELEHNT.id, () => texmlBefehle(sid), "nach 404 auf das zweite endCall folgt kein drittes");
});

const EINGEHEND_LAUFEND_SQL = `INSERT INTO call (id, tenant_id, stream_token, direction, status, provider, cost_profile,
    started_at, answered_at, max_duration_s, twilio_sid)
  VALUES ($1, $2, $3, 'inbound', 'active', 'telnyx', $4, $5, $5, $6, $7)`;

const ERNEUT_NACH_NEUSTART_SPAETESTENS_MS = 20_000;
const AUSGEHEND_VERBUNDEN_SQL = `INSERT INTO call (id, tenant_id, stream_token, direction, status, provider, cost_profile,
    started_at, answered_at, max_duration_s, call_control_id, el_call_control_id)
  VALUES ($1, $2, $3, 'outbound', 'active', 'telnyx', $4, $5, $5, $6, $7, $8)`;

const ausgehendVerbunden = (id, { seitSekunden, hoechstdauerS }) =>
  umgebung.srv.sql(AUSGEHEND_VERBUNDEN_SQL, [id, BOOTSTRAP_TENANT_ID, `token-${id}`, KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI, isoVor(seitSekunden), hoechstdauerS, `cc_${id}`, `cc_${id}_el`]);

const NIE_ABGEHOBEN_SEIT_S = 600;
const AUSGEHEND_KLINGELT_SQL = `INSERT INTO call (id, tenant_id, stream_token, direction, status, provider, cost_profile,
    started_at, call_control_id, el_call_control_id)
  VALUES ($1, $2, $3, 'outbound', 'active', 'telnyx', $4, $5, $6, $7)`;

const ausgehendNieAbgehoben = (id) =>
  umgebung.srv.sql(AUSGEHEND_KLINGELT_SQL, [id, BOOTSTRAP_TENANT_ID, `token-${id}`, KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI, isoVor(NIE_ABGEHOBEN_SEIT_S), `cc_${id}`, `cc_${id}_el`]);

const BEIDE_LEITUNGEN = Object.freeze({
  leitungen: (id) => [`cc_${id}`, `cc_${id}_el`],
  befehle: auflegeBefehle,
  scheitert: (leitung) => telnyx.antworten.set(leitung, [SCHEITERT]),
  bestaetigt: (leitung) => telnyx.antworten.set(leitung, [SCHON_BEENDET]),
});
const NUR_TEXML = Object.freeze({
  leitungen: (id) => [`CA_${id}`],
  befehle: texmlBefehle,
  scheitert: (sid) => telnyx.texmlAntworten.set(sid, [TEXML_SCHEITERT]),
  bestaetigt: (sid) => telnyx.texmlAntworten.set(sid, [TEXML_UNBEKANNT]),
});

const ZWEIMAL_NICHT_GEFUNDEN_SQL = "UPDATE call SET elevenlabs_conversation_id = $2, permanent_fehler_serie = 2 WHERE id = $1";
const ABFRAGE_SOFORT_FAELLIG_SQL = "INSERT INTO anruf_frist (call_id, art, tenant_id, faellig_um) VALUES ($1, 'abfrage', $2, now())";

async function vorDerDrittenErfolglosenAbfrage(id) {
  await ausgehendVerbunden(id, { seitSekunden: LAEUFT_SEIT_S, hoechstdauerS: LANGE_HOECHSTDAUER_S });
  await umgebung.srv.sql(ZWEIMAL_NICHT_GEFUNDEN_SQL, [id, `conv_${id}`]);
  await umgebung.srv.sql(ABFRAGE_SOFORT_FAELLIG_SQL, [id, BOOTSTRAP_TENANT_ID]);
}

const ENDE_OHNE_AUFLEGEN = [
  {
    fall: "cancel_call eines verbundenen Gespraechs, Leitungen zum Angerufenen und zu ElevenLabs",
    id: "call_9012_abbruch",
    weg: BEIDE_LEITUNGEN,
    anlegen: (id) => ausgehendVerbunden(id, { seitSekunden: LAEUFT_SEIT_S, hoechstdauerS: LANGE_HOECHSTDAUER_S }),
    beenden: (id) => brichAb({ id }),
  },
  {
    fall: "cancel_call eines eingehenden Anrufs mit nur einer CallSid, Auflegen ueber TeXML",
    id: "call_9012_eingehend",
    weg: NUR_TEXML,
    anlegen: (id) => umgebung.srv.sql(EINGEHEND_LAUFEND_SQL, [id, BOOTSTRAP_TENANT_ID, `token-${id}`, KOSTENPROFIL.TELNYX_INBOUND_BUDGET, isoVor(LAEUFT_SEIT_S), LANGE_HOECHSTDAUER_S, `CA_${id}`]),
    beenden: (id) => brichAb({ id }),
  },
  {
    fall: "Hoechstdauer erreicht, Leitungen zum Angerufenen und zu ElevenLabs",
    id: "call_9012_hoechstdauer",
    weg: BEIDE_LEITUNGEN,
    anlegen: (id) => ausgehendVerbunden(id, { seitSekunden: HOECHSTDAUER_S - HOECHSTDAUER_ERREICHT_IN_S, hoechstdauerS: HOECHSTDAUER_S }),
    beenden: () => undefined,
  },
  {
    fall: "ElevenLabs findet das laufende Gespraech dreimal in Folge nicht, Leitungen zum Angerufenen und zu ElevenLabs",
    id: "call_9329_gespraech_unbekannt",
    weg: BEIDE_LEITUNGEN,
    anlegen: vorDerDrittenErfolglosenAbfrage,
    beenden: () => undefined,
  },
  {
    fall: "niemand hebt ab, bis die Klingelzeit vorbei ist, Leitungen zum Angerufenen und zu ElevenLabs",
    id: "call_10066_nie_abgehoben",
    weg: BEIDE_LEITUNGEN,
    anlegen: ausgehendNieAbgehoben,
    beenden: () => undefined,
  },
];

for (const { fall, id, weg, anlegen, beenden } of ENDE_OHNE_AUFLEGEN) {
  test(`9012 (${fall}): ist das Ende gespeichert, das Auflegen danach aber weder gelungen noch vermerkt, legt Hermes nach einem Neustart jede Leitung des Anrufs auf`, GRENZE, async (t) => {
    const leitungen = weg.leitungen(id);
    leitungen.forEach(weg.scheitert);
    const stoerungen = await Promise.all(leitungen.map((leitung) => stoereDatenbank(t, hermesSql, { tabelle: "leitung_auflegen", bei: "INSERT", wenn: `NEW.leitung = '${leitung}' AND NEW.versuche = 1` })));
    await anlegen(id);
    await beenden(id);
    await umgebung.srv.warteBis(t, () => leitungen.every((leitung) => weg.befehle(leitung) >= 1), [umgebung.attrappe.ereignisse]);
    await umgebung.srv.hintergrund.abwarten();
    assert.notEqual((await anrufende(id)).status, "active", "Vorbedingung: das Ende des Anrufs ist gespeichert");
    for (const { treffer } of stoerungen) assert.ok((await treffer()) >= 1, "Vorbedingung: der Schritt nach dem Ende konnte den Auflegewunsch nicht speichern");

    umgebung.srv = await umgebung.srv.neustart();
    const vorher = new Map(leitungen.map((leitung) => [leitung, weg.befehle(leitung)]));
    const erneutAufgelegt = () => leitungen.filter((leitung) => weg.befehle(leitung) > vorher.get(leitung));
    const frist = AbortSignal.timeout(ERNEUT_NACH_NEUSTART_SPAETESTENS_MS);
    await umgebung.srv.warteBis({ signal: frist }, () => erneutAufgelegt().length === leitungen.length, [umgebung.attrappe.ereignisse]).catch((fehler) => {
      if (!frist.aborted) throw fehler;
    });
    leitungen.forEach(weg.bestaetigt);
    assert.deepEqual(erneutAufgelegt(), leitungen, "nach dem Neustart bekommt Telnyx fuer jede noch offene Leitung des beendeten Anrufs einen weiteren Auflegebefehl");
  });
}
