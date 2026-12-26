import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { after, before, test } from "node:test";

import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { isoVor } from "../_iel-inbound-harness.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";
import { beinLegtAuf, gespraechVerbinden, meldeEreignis, starteSchaltbarenAnbieter, vorspannSeedNummer } from "../gemeinsam/vorspann-fahrzeug.js";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";
import { seedState } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { endeSchreibenScheitert } from "./datenbank-stoerung.js";
import { calleeVon, elVon } from "./el-bein-attrappe.js";
import { fehler, TEXML_UNBEKANNT, texmlBeendet, texmlStatus } from "./leitung-nachfrage-attrappe.js";

const GRENZE = { timeout: 120_000 };
const HTTP_OK = 200;
const HTTP_ABGELEHNT = 400;
const HTTP_ZU_VIELE = 429;
const HTTP_NICHT_VERARBEITBAR = 422;
const HTTP_SERVER_FEHLER = 500;
const AUDIO_BYTES = 200_000;
const TTS_PFAD = "/v1/text-to-speech/";
const WAHL_PFAD = "/v2/calls";
const AUFLEGEN_ENDUNG = "/actions/hangup";
const TEXML_PFAD = /^\/v2\/texml\/Accounts\/[^/]+\/Calls\/([^/?]+)$/;
const AUFTRAG = "Tisch fuer zwei reservieren (Platz bis Anrufende)";
const TAKT_MS = 50;
const ERNEUT_MS = 300;
const STILLE_MS = 3 * TAKT_MS + ERNEUT_MS;
const WARTETAKT_MS = 1_000;
const FREI_SPAETESTENS_MS = 15_000;
const KUNDEN_ANZAHL = 24;
const GENUG_ELEVENLABS_PLAETZE = "80";
const LANGE_HOECHSTDAUER_S = 1_800;
const VIELE_MINUTEN = 1_000_000;

const ANGENOMMEN = Object.freeze({ status: HTTP_OK });
const SCHEITERT = Object.freeze({ status: HTTP_SERVER_FEHLER, code: "10007" });
const SCHON_BEENDET = Object.freeze({ status: HTTP_NICHT_VERARBEITBAR, code: "90018" });

const kundeVon = (index) => `t_pba_${index}`;
const nummerVon = (index) => `+1202555${String(3000 + index).padStart(4, "0")}`;
const KUNDEN = Array.from({ length: KUNDEN_ANZAHL }, (_, index) => kundeVon(index));

const telnyx = { ereignisse: new EventEmitter(), befehle: [], gewaehlt: [], antworten: new Map(), abgelehnteZiele: new Set(), unklareZiele: new Set(), haltWahl: null, texml: new Map() };

const json = (antwort, status, rumpf) => {
  antwort.writeHead(status, { "content-type": "application/json" });
  antwort.end(JSON.stringify(rumpf));
};

async function leseRumpf(anfrage) {
  const teile = [];
  for await (const teil of anfrage) teile.push(teil);
  return Buffer.concat(teile).toString();
}

function beantworteAuflegen(antwort, pfad) {
  const leitung = decodeURIComponent(pfad.split("/")[3]);
  telnyx.befehle.push(leitung);
  const { status, code } = telnyx.antworten.get(leitung) ?? ANGENOMMEN;
  return json(antwort, status, code ? { errors: [{ code, title: "Fehler" }] } : { data: { result: "ok" } });
}

async function beantworteWahl(antwort, rumpf) {
  const { command_id: befehl, to } = JSON.parse(rumpf);
  const callId = befehl.replace(/^vorspann-/, "").replace(/-el$/, "");
  telnyx.gewaehlt.push({ callId, to });
  telnyx.ereignisse.emit("aenderung", "wahl");
  if (telnyx.abgelehnteZiele.has(to)) return json(antwort, HTTP_ABGELEHNT, { errors: [{ code: "10000", title: "abgelehnt" }] });
  if (telnyx.unklareZiele.has(to)) return json(antwort, HTTP_SERVER_FEHLER, {});
  if (telnyx.haltWahl?.to === to) await telnyx.haltWahl.freigegeben;
  return json(antwort, HTTP_OK, { data: { call_control_id: befehl.endsWith("-el") ? elVon(callId) : calleeVon(callId), result: "ok" } });
}

const TEXML_LAEUFT = texmlStatus("in-progress");

function beantworteTexml(antwort, { sid, methode }) {
  const { aufAuflegen = TEXML_LAEUFT, standNachAuflegen = TEXML_LAEUFT } = telnyx.texml.get(sid) ?? {};
  if (methode === "POST") telnyx.befehle.push(sid);
  const standAbfrage = telnyx.befehle.includes(sid) ? standNachAuflegen : TEXML_LAEUFT;
  const { status, rumpf } = methode === "POST" ? aufAuflegen : standAbfrage;
  antwort.writeHead(status, { "content-type": "application/json" });
  return antwort.end(rumpf);
}

async function beantworte(anfrage, antwort) {
  const rumpf = await leseRumpf(anfrage);
  antwort.on("finish", () => telnyx.ereignisse.emit("aenderung", "antwort"));
  if (anfrage.url.startsWith(TTS_PFAD)) {
    antwort.writeHead(HTTP_OK, { "content-type": "audio/mpeg" });
    return antwort.end(Buffer.alloc(AUDIO_BYTES, 1));
  }
  if (anfrage.url === WAHL_PFAD) return beantworteWahl(antwort, rumpf);
  if (anfrage.url.endsWith(AUFLEGEN_ENDUNG)) return beantworteAuflegen(antwort, anfrage.url);
  const texml = TEXML_PFAD.exec(anfrage.url);
  if (texml) return beantworteTexml(antwort, { sid: decodeURIComponent(texml[1]), methode: anfrage.method });
  return json(antwort, HTTP_OK, { data: { result: "ok" } });
}

const seed = () =>
  seedState({
    tenants: KUNDEN.map((id) => ({ id, status: "active", kycLevel: "card", ownerName: "Eve Example", country: "US", ...kontingentSaat() })),
    numbers: KUNDEN.map((tenantId, index) => vorspannSeedNummer({ tenantId, nummer: nummerVon(index) })),
    profiles: Object.fromEntries(KUNDEN.map((id) => [id, { maxCallsPerHour: 100 }])),
  });

const KUNDEN_AKTIV = { text: "UPDATE tenant SET abo_zustand = 'aktiv' WHERE id = ANY($1)", werte: [KUNDEN] };

const starteHermes = (plaetze = {}) =>
  starteHermesAufPglite({
    env: { ...umgebung.anbieter.env, FRISTEN_TAKT_MS: String(TAKT_MS), AUFLEGEN_ERNEUT_MS: String(ERNEUT_MS), ...plaetze },
    seed: seed(),
    vorStart: [KUNDEN_AKTIV],
  });

const umgebung = {};

before(async () => {
  umgebung.anbieter = await starteSchaltbarenAnbieter(beantworte, "pba", KUNDEN);
  umgebung.srv = await starteHermes({ ELEVENLABS_PLAETZE: GENUG_ELEVENLABS_PLAETZE });
}, GRENZE);

after(async () => {
  await umgebung.srv?.stop();
  await umgebung.anbieter?.close();
});

function verstrichen(ms) {
  const signal = AbortSignal.timeout(ms);
  return new Promise((weiter) => signal.addEventListener("abort", weiter, { once: true }));
}

let kundenZaehler = 0;
const neuerKunde = () => kundeVon((kundenZaehler += 1) - 1);

let zielZaehler = 0;
const neuesZiel = () => `+1202555${String(5000 + (zielZaehler += 1)).padStart(4, "0")}`;

async function rufeAn(kunde, { to = neuesZiel(), srv = umgebung.srv } = {}) {
  const antwort = await abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Internal-Tenant": kunde },
    body: JSON.stringify({ to, objective: AUFTRAG, opening_sentence: satzAusAuftrag(AUFTRAG) }),
  });
  return { ...(await antwort.json()), status: antwort.status };
}

async function gewaehlterAnruf(kunde, srv = umgebung.srv) {
  const antwort = await rufeAn(kunde, { srv });
  assert.equal(antwort.status, HTTP_OK, `Vorbedingung: der Anruf von ${kunde} wird angenommen: ${JSON.stringify(antwort)}`);
  return antwort.callId;
}

async function verbundenesGespraech(t, kunde, srv = umgebung.srv) {
  const callId = await gewaehlterAnruf(kunde, srv);
  await gespraechVerbinden(srv, callId, t.signal);
  return callId;
}

async function brichAb(kunde, callId, srv = umgebung.srv) {
  const antwort = await abrufMitFrist(`${srv.localUrl}/api/calls/${callId}/cancel`, { method: "POST", headers: { "X-Internal-Tenant": kunde } });
  assert.equal(antwort.status, HTTP_OK);
  assert.equal((await antwort.json()).status, "cancelled");
}

const meldetEndeDesAngerufenen = (callId) => beinLegtAuf(umgebung.srv, callId);
const meldetEndeVonElevenLabs = (callId) => beinLegtAuf(umgebung.srv, callId, { vomElBein: true });
async function meldetEndeBeiderLeitungen(callId) {
  await meldetEndeDesAngerufenen(callId);
  await meldetEndeVonElevenLabs(callId);
}

const ersteZeile = async (srv, frage, werte) => {
  const { rows } = await srv.sql(frage, werte);
  return rows[0];
};
const LAUFEND_SQL = "SELECT status FROM call WHERE id = $1";
const statusVon = async (callId) => (await ersteZeile(umgebung.srv, LAUFEND_SQL, [callId])).status;
const beendetBis = (t, callId) => umgebung.srv.warteBis(t, async () => (await statusVon(callId)) !== "active", [telnyx.ereignisse]);
const auflegenVersucht = (t, leitungen) => umgebung.srv.warteBis(t, () => leitungen.every((leitung) => telnyx.befehle.includes(leitung)), [telnyx.ereignisse]);

async function wirdAbgelehnt(kunde, warum) {
  await verstrichen(STILLE_MS);
  const antwort = await rufeAn(kunde);
  assert.deepEqual([antwort.status, antwort.reason], [HTTP_ZU_VIELE, "gleichzeitig_limit"], warum);
}

async function wirdAngenommen(kunde, warum) {
  const frist = AbortSignal.timeout(FREI_SPAETESTENS_MS);
  let antwort = await rufeAn(kunde);
  while (antwort.status === HTTP_ZU_VIELE && !frist.aborted) {
    await verstrichen(ERNEUT_MS);
    antwort = await rufeAn(kunde);
  }
  assert.equal(antwort.status, HTTP_OK, `${warum}; Antwort: ${JSON.stringify(antwort)}`);
}

const DREIZEHN_MINUTEN_VERGEHEN_SQL = "UPDATE leitungsplatz SET ablauf_um = ablauf_um - interval '13 minutes'";
const dreizehnMinutenVergehen = (srv = umgebung.srv) => srv.sql(DREIZEHN_MINUTEN_VERGEHEN_SQL);

test("9012: fuehrt ein Kunde zwei Gespraeche, die laenger als 12 Minuten dauern, wird sein dritter Anruf mit 429 gleichzeitig_limit abgelehnt", GRENZE, async (t) => {
  const kunde = neuerKunde();
  await verbundenesGespraech(t, kunde);
  await verbundenesGespraech(t, kunde);
  await dreizehnMinutenVergehen();
  await wirdAbgelehnt(kunde, "nach 13 Minuten laufen beide Gespraeche noch, ein drittes gibt es nicht");
});

const sidVon = (nummer) => `CApba${nummer}`;

async function nimmEingehendAn(srv, { index, nummer }) {
  const antwort = await abrufMitFrist(`${srv.localUrl}/voice/incoming`, {
    method: "POST",
    body: new URLSearchParams({ CallSid: sidVon(nummer), From: `+1202555${String(7000 + nummer)}`, To: nummerVon(index) }),
  });
  assert.equal(antwort.status, HTTP_OK);
}

const BELEGTE_LEITUNGEN = [
  { fall: "vier lange ausgehende Gespraeche mehrerer Kunden", ausgehend: 4, eingehend: 0 },
  { fall: "drei lange ausgehende und drei lange eingehende Gespraeche", ausgehend: 3, eingehend: 3 },
];
const EINGEHENDE_PLAETZE_SQL = "SELECT count(DISTINCT call_id)::int AS anzahl FROM leitungsplatz WHERE richtung = 'eingehend' AND anbieter = 'elevenlabs'";
const GEWAEHLT_SQL = "SELECT status, call_control_id FROM call WHERE id = $1";

for (const { fall, ausgehend, eingehend } of BELEGTE_LEITUNGEN) {
  test(`9012: fuellen ${fall} alle Leitungen, wird der naechste ausgehende Anruf auch nach 13 Minuten angenommen, aber nicht gewaehlt`, GRENZE, async (t) => {
    const srv = await starteHermes();
    try {
      for (let index = 0; index < ausgehend; index += 1) await verbundenesGespraech(t, kundeVon(index), srv);
      for (let nummer = 0; nummer < eingehend; nummer += 1) await nimmEingehendAn(srv, { index: nummer, nummer });
      await srv.warteBis(t, async () => (await ersteZeile(srv, EINGEHENDE_PLAETZE_SQL)).anzahl === eingehend);
      await dreizehnMinutenVergehen(srv);

      const wartend = await rufeAn(kundeVon(ausgehend), { srv });
      assert.deepEqual([wartend.status, wartend.ok], [HTTP_OK, true], "der Anruf wird angenommen und wartet auf eine Leitung");
      await verstrichen(2 * WARTETAKT_MS + STILLE_MS);
      const { rows } = await srv.sql(GEWAEHLT_SQL, [wartend.callId]);
      assert.deepEqual(rows, [{ status: "active", call_control_id: null }], "solange die Gespraeche laufen, ist keine Leitung frei");
    } finally {
      await srv.stop();
    }
  });
}

const EINE_LEITUNG = { ELEVENLABS_PLAETZE: "1", ELEVENLABS_PLAETZE_RESERVE: "0" };
const EINGEHENDER_ANRUF_SQL = "SELECT id FROM call WHERE twilio_sid = $1";
const AUFLEGEN_ABGELEHNT = fehler(HTTP_NICHT_VERARBEITBAR, "10032");
const BEENDET = texmlBeendet("completed", isoVor(0));

async function mitBeendetemEingehenden(t, { aufAuflegen, standNachAuflegen }, pruefe) {
  const [anrufer, wartender] = KUNDEN;
  const sid = sidVon(0);
  telnyx.befehle = telnyx.befehle.filter((leitung) => leitung !== sid);
  telnyx.texml.set(sid, { aufAuflegen, standNachAuflegen });
  const srv = await starteHermes(EINE_LEITUNG);
  try {
    await nimmEingehendAn(srv, { index: 0, nummer: 0 });
    await srv.warteBis(t, async () => (await ersteZeile(srv, EINGEHENDE_PLAETZE_SQL)).anzahl === 1);
    const to = neuesZiel();
    assert.equal((await rufeAn(wartender, { to, srv })).status, HTTP_OK, "Vorbedingung: der ausgehende Anruf wird angenommen");
    const gewaehlt = () => telnyx.gewaehlt.some((wahl) => wahl.to === to);
    await verstrichen(WARTETAKT_MS + STILLE_MS);
    assert.equal(gewaehlt(), false, "Vorbedingung: der eingehende Anruf belegt die einzige Leitung, der ausgehende wartet");

    await brichAb(anrufer, (await ersteZeile(srv, EINGEHENDER_ANRUF_SQL, [sid])).id, srv);
    const befehle = () => telnyx.befehle.filter((leitung) => leitung === sid).length;
    const wirdGewaehlt = async (warum) => {
      const frist = AbortSignal.timeout(FREI_SPAETESTENS_MS);
      await srv.warteBis({ signal: frist }, gewaehlt, [telnyx.ereignisse]).catch((grund) => {
        if (!frist.aborted) throw grund;
      });
      assert.equal(gewaehlt(), true, warum);
    };
    await pruefe({ sid, gewaehlt, befehle, wirdGewaehlt });
  } finally {
    await srv.stop();
  }
}

const TELNYX_KENNT_DAS_ENDE = [
  { fall: "lehnt Telnyx jedes Auflegen mit 422 ab und nennt den Anruf bei der Abfrage completed", aufAuflegen: AUFLEGEN_ABGELEHNT, standNachAuflegen: BEENDET },
  { fall: "nimmt Telnyx jedes Auflegen mit 200 an und nennt den Anruf bei der Abfrage completed", aufAuflegen: TEXML_LAEUFT, standNachAuflegen: BEENDET },
  { fall: "nennt Telnyx den Anruf bei der Abfrage completed, aber ohne Endezeit", aufAuflegen: TEXML_LAEUFT, standNachAuflegen: texmlStatus("completed") },
];

for (const { fall, ...antworten } of TELNYX_KENNT_DAS_ENDE)
  test(`9012 eingehend: bleibt nach cancel_call der Endstatus an /voice/status aus, ${fall}, wird die Leitung frei und der wartende Anruf gewaehlt`, GRENZE, (t) =>
    mitBeendetemEingehenden(t, antworten, async ({ befehle, wirdGewaehlt }) => {
      await wirdGewaehlt("der eingehende Anruf ist laut Telnyx beendet, er darf die Leitung nicht weiter belegen");
      const bisher = befehle();
      await verstrichen(2 * STILLE_MS);
      assert.equal(befehle(), bisher, "fuer eine Leitung, die Telnyx als beendet meldet, geht kein Auflegebefehl mehr hinaus");
    }));

const TELNYX_BESTAETIGT_NICHTS = [
  { fall: "meldet Telnyx den Anruf nach dem angenommenen Auflegen weiter als in-progress", standNachAuflegen: TEXML_LAEUFT },
  { fall: "scheitert nach dem angenommenen Auflegen auch die Abfrage des Anrufs mit 500", standNachAuflegen: fehler(HTTP_SERVER_FEHLER) },
  { fall: "kennt Telnyx den Anruf nach dem angenommenen Auflegen bei der Abfrage nicht (404)", standNachAuflegen: TEXML_UNBEKANNT },
];

for (const { fall, standNachAuflegen } of TELNYX_BESTAETIGT_NICHTS)
  test(`9012 eingehend: ${fall}, bleibt die Leitung nach cancel_call belegt und wird erneut aufgelegt; erst mit completed wird der wartende Anruf gewaehlt`, GRENZE, (t) =>
    mitBeendetemEingehenden(t, { aufAuflegen: TEXML_LAEUFT, standNachAuflegen }, async ({ sid, gewaehlt, befehle, wirdGewaehlt }) => {
      await verstrichen(2 * WARTETAKT_MS + STILLE_MS);
      assert.equal(gewaehlt(), false, "Telnyx hat das Ende nicht bestaetigt, die Leitung besteht vielleicht noch");
      assert.ok(befehle() >= 2, `das Auflegen wird wiederholt, bisher ${befehle()} Befehle`);

      telnyx.texml.set(sid, { aufAuflegen: TEXML_LAEUFT, standNachAuflegen: BEENDET });
      await wirdGewaehlt("jetzt meldet Telnyx den Anruf als beendet");
    }));

const VERBRAUCH = { anlegen: "INSERT INTO usage_event (id, tenant_id, kind, quantity, cost_cents, occurred_at, stripe_meter_sent) VALUES ($1, $2, 'voice_minute', $3, 0, $4, true)", entfernen: "DELETE FROM usage_event WHERE id = $1" };
const verbrauchVon = (kunde) => `ue_pba_${kunde}`;

const ENDEN = [
  {
    fall: "der Angerufene legt ein verbundenes Gespraech auf",
    anfangen: verbundenesGespraech,
    beenden: ({ callId }) => meldetEndeDesAngerufenen(callId),
    offen: (callId) => [elVon(callId)],
    bestaetigen: meldetEndeVonElevenLabs,
  },
  {
    fall: "ElevenLabs legt ein verbundenes Gespraech auf",
    anfangen: verbundenesGespraech,
    beenden: ({ callId }) => meldetEndeVonElevenLabs(callId),
    offen: (callId) => [calleeVon(callId)],
    bestaetigen: meldetEndeDesAngerufenen,
  },
  {
    fall: "cancel_call eines verbundenen Gespraechs",
    anfangen: verbundenesGespraech,
    beenden: ({ kunde, callId }) => brichAb(kunde, callId),
    offen: (callId) => [calleeVon(callId), elVon(callId)],
    bestaetigen: meldetEndeBeiderLeitungen,
  },
  {
    fall: "cancel_call, waehrend es beim Angerufenen klingelt",
    anfangen: (_t, kunde) => gewaehlterAnruf(kunde),
    beenden: ({ kunde, callId }) => brichAb(kunde, callId),
    offen: (callId) => [calleeVon(callId)],
    bestaetigen: meldetEndeDesAngerufenen,
  },
  {
    fall: "die Minuten des Kunden sind aufgebraucht",
    anfangen: verbundenesGespraech,
    beenden: ({ kunde }) => umgebung.srv.sql(VERBRAUCH.anlegen, [verbrauchVon(kunde), kunde, VIELE_MINUTEN, isoVor(0)]),
    offen: (callId) => [calleeVon(callId), elVon(callId)],
    vorDemNaechsten: (kunde) => umgebung.srv.sql(VERBRAUCH.entfernen, [verbrauchVon(kunde)]),
    bestaetigen: meldetEndeBeiderLeitungen,
  },
];

for (const { fall, anfangen, beenden, offen, bestaetigen, vorDemNaechsten = () => undefined } of ENDEN) {
  test(`9012 Ende (${fall}): solange Telnyx das Ende einer Leitung nicht gemeldet hat, zaehlt der Anruf mit; danach wird der naechste Anruf des Kunden angenommen`, GRENZE, async (t) => {
    const kunde = neuerKunde();
    const callId = await anfangen(t, kunde);
    await gewaehlterAnruf(kunde);
    await beenden({ kunde, callId });
    await beendetBis(t, callId);
    await auflegenVersucht(t, offen(callId));
    await vorDemNaechsten(kunde);
    await wirdAbgelehnt(kunde, "der Anruf ist beendet, aber Telnyx hat den Auflegebefehl nur angenommen: die Leitung besteht noch");

    await bestaetigen(callId);
    await wirdAngenommen(kunde, "Anruf beendet und jede Leitung weg: der Platz ist frei");
  });
}

test("9012 Ende (nicht erreicht): meldet Telnyx das Ende der einzigen Leitung, bevor jemand abgehoben hat, wird der naechste Anruf des Kunden angenommen", GRENZE, async (t) => {
  const kunde = neuerKunde();
  const callId = await gewaehlterAnruf(kunde);
  await gewaehlterAnruf(kunde);
  await wirdAbgelehnt(kunde, "Vorbedingung: solange es klingelt, zaehlt der Anruf mit");
  await meldetEndeDesAngerufenen(callId);
  await beendetBis(t, callId);
  await wirdAngenommen(kunde, "die einzige Leitung ist weg");
});

test("9012 Ende (Startfehler): lehnt Telnyx die Wahl ab, gab es nie eine Leitung, und der naechste Anruf des Kunden wird sofort angenommen", GRENZE, async () => {
  const kunde = neuerKunde();
  await gewaehlterAnruf(kunde);
  const to = neuesZiel();
  telnyx.abgelehnteZiele.add(to);
  const gescheitert = await rufeAn(kunde, { to });
  assert.equal(gescheitert.error, "provider_rejected", "Vorbedingung: der Start scheitert beim Anbieter");
  assert.equal((await rufeAn(kunde)).status, HTTP_OK, "ein Anruf, der nie eine Leitung hatte, haelt keinen Platz");
});

test("9012 Ende (Startfehler, Ausgang unklar): meldet sich die Leitung nach dem gescheiterten Start doch noch, zaehlt sie mit, bis Telnyx ihr Ende bestaetigt", GRENZE, async (t) => {
  const kunde = neuerKunde();
  await gewaehlterAnruf(kunde);
  const to = neuesZiel();
  telnyx.unklareZiele.add(to);
  assert.equal((await rufeAn(kunde, { to })).error, "provider_rejected", "Vorbedingung: Telnyx beantwortet die Wahl mit 500");
  const { callId } = telnyx.gewaehlt.find((wahl) => wahl.to === to);
  telnyx.antworten.set(calleeVon(callId), SCHEITERT);
  await meldeEreignis(umgebung.srv, callId, { typ: "call.answered", bein: calleeVon(callId) });
  await auflegenVersucht(t, [calleeVon(callId)]);
  await wirdAbgelehnt(kunde, "die Leitung besteht trotz des gescheiterten Starts");
  await meldetEndeDesAngerufenen(callId);
  await wirdAngenommen(kunde, "die Leitung ist weg");
});

const KENNUNG_ABGELEHNT = (kunde) => ({
  einrichten: [
    `CREATE FUNCTION kennung_pba_abgelehnt() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'Testaufbau: Kennung nicht speicherbar'; END $$ LANGUAGE plpgsql`,
    `CREATE TRIGGER kennung_pba_abgelehnt BEFORE UPDATE ON call FOR EACH ROW
      WHEN (NEW.tenant_id = '${kunde}' AND NEW.call_control_id IS DISTINCT FROM OLD.call_control_id) EXECUTE FUNCTION kennung_pba_abgelehnt()`,
  ],
  beheben: ["DROP TRIGGER kennung_pba_abgelehnt ON call", "DROP FUNCTION kennung_pba_abgelehnt()"],
});

async function fuehreAus(anweisungen) {
  for (const anweisung of anweisungen) await umgebung.srv.sql(anweisung);
}

test("9012 Ende (Startfehler nach der Wahl): die schon gewaehlte Leitung zaehlt mit, bis Telnyx ihr Ende meldet", GRENZE, async (t) => {
  const kunde = neuerKunde();
  await gewaehlterAnruf(kunde);
  const to = neuesZiel();
  const stoerung = KENNUNG_ABGELEHNT(kunde);
  await fuehreAus(stoerung.einrichten);
  try {
    assert.equal((await rufeAn(kunde, { to })).status, HTTP_SERVER_FEHLER, "Vorbedingung: der Start scheitert nach der Wahl");
  } finally {
    await fuehreAus(stoerung.beheben);
  }
  const { callId } = telnyx.gewaehlt.find((wahl) => wahl.to === to);
  await beendetBis(t, callId);
  await auflegenVersucht(t, [calleeVon(callId)]);
  await wirdAbgelehnt(kunde, "die gewaehlte Leitung besteht noch");
  await meldetEndeDesAngerufenen(callId);
  await wirdAngenommen(kunde, "die gewaehlte Leitung ist weg");
});

async function abgebrochenOhneAufzulegen(t, kunde) {
  const callId = await verbundenesGespraech(t, kunde);
  const leitungen = [calleeVon(callId), elVon(callId)];
  for (const leitung of leitungen) telnyx.antworten.set(leitung, SCHEITERT);
  await brichAb(kunde, callId);
  await auflegenVersucht(t, leitungen);
  return callId;
}

test("9012: lassen sich die Leitungen eines abgebrochenen Anrufs nicht auflegen, zaehlt er mit, bis Telnyx das Ende beider bestaetigt; eine bestaetigte Leitung reicht nicht", GRENZE, async (t) => {
  const kunde = neuerKunde();
  await gewaehlterAnruf(kunde);
  const callId = await abgebrochenOhneAufzulegen(t, kunde);
  await wirdAbgelehnt(kunde, "beide Leitungen bestehen noch");
  await dreizehnMinutenVergehen();
  await wirdAbgelehnt(kunde, "auch nach 13 Minuten bestehen beide Leitungen noch");

  await meldetEndeDesAngerufenen(callId);
  await wirdAbgelehnt(kunde, "die Leitung zu ElevenLabs besteht noch");

  telnyx.antworten.set(elVon(callId), SCHON_BEENDET);
  await wirdAngenommen(kunde, "Telnyx hat eine Leitung mit call.hangup und die andere mit 90018 als beendet bestaetigt");
});

test("9012: startet Hermes neu, waehrend die Leitungen eines abgebrochenen Anrufs noch bestehen, zaehlt er weiter mit und ist nach der Bestaetigung frei", GRENZE, async (t) => {
  const kunde = neuerKunde();
  await gewaehlterAnruf(kunde);
  const callId = await abgebrochenOhneAufzulegen(t, kunde);
  umgebung.srv = await umgebung.srv.neustart();
  await wirdAbgelehnt(kunde, "der Neustart legt keine Leitung auf");
  for (const leitung of [calleeVon(callId), elVon(callId)]) telnyx.antworten.set(leitung, SCHON_BEENDET);
  await wirdAngenommen(kunde, "nach dem Neustart bestaetigt Telnyx beide Leitungen");
});

test("9012: laesst sich das Ende zunaechst nicht speichern, zaehlt der Anruf nach dem nachgeholten Ende mit, bis auch die Leitung zu ElevenLabs weg ist", GRENZE, async (t) => {
  const kunde = neuerKunde();
  await gewaehlterAnruf(kunde);
  const callId = await verbundenesGespraech(t, kunde);
  telnyx.antworten.set(elVon(callId), SCHEITERT);
  const stoerung = await endeSchreibenScheitert(umgebung.srv.sql, callId);
  await beinLegtAuf(umgebung.srv, callId).catch(() => undefined);
  await umgebung.srv.warteBis(t, async () => (await stoerung.versuche()) >= 1, [telnyx.ereignisse]);
  await stoerung.beheben();
  await beendetBis(t, callId);
  await wirdAbgelehnt(kunde, "das Ende ist nachgeholt, die Leitung zu ElevenLabs besteht noch");
  telnyx.antworten.set(elVon(callId), SCHON_BEENDET);
  await wirdAngenommen(kunde, "Ende gespeichert und jede Leitung weg");
});

function halteWahl(to) {
  let freigeben;
  const freigegeben = new Promise((weiter) => {
    freigeben = weiter;
  });
  telnyx.haltWahl = { to, freigegeben };
  return freigeben;
}

test("9012: bricht der Kunde ab, waehrend Telnyx noch waehlt, und laesst sich die Leitung danach nicht auflegen, zaehlt sie mit, bis Telnyx ihr Ende bestaetigt", GRENZE, async (t) => {
  const kunde = neuerKunde();
  await gewaehlterAnruf(kunde);
  const to = neuesZiel();
  const gibWahlFrei = halteWahl(to);
  const start = rufeAn(kunde, { to });
  let callId;
  try {
    callId = await umgebung.srv.warteBis(t, () => telnyx.gewaehlt.find((wahl) => wahl.to === to)?.callId, [telnyx.ereignisse]);
    telnyx.antworten.set(calleeVon(callId), SCHEITERT);
    await brichAb(kunde, callId);
  } finally {
    gibWahlFrei();
    await start;
  }
  await auflegenVersucht(t, [calleeVon(callId)]);
  await wirdAbgelehnt(kunde, "die Leitung kam erst nach dem Abbruch zustande und besteht noch");
  telnyx.antworten.set(calleeVon(callId), SCHON_BEENDET);
  await wirdAngenommen(kunde, "die verspaetete Leitung ist weg");
});

const ALTE_FASSUNG = {
  beendet: "UPDATE call SET status = 'completed', ended_at = $2 WHERE id = $1",
  liest: "SELECT anbieter FROM leitungsplatz WHERE call_id = $1 AND ablauf_um > now() ORDER BY anbieter",
  legtAn: `INSERT INTO call (id, tenant_id, stream_token, direction, status, provider, cost_profile, started_at, answered_at, max_duration_s, call_control_id, el_call_control_id)
    VALUES ($1, $2, $3, 'outbound', 'active', 'telnyx', $4, $5, $5, $6, $7, $8)`,
  belegt: `INSERT INTO leitungsplatz (call_id, anbieter, tenant_id, ablauf_um, richtung)
    SELECT $1, anbieter, $2, now() + make_interval(secs => 720), 'ausgehend' FROM unnest(ARRAY['elevenlabs', 'telnyx']) AS anbieter`,
};

test("9012 Ausrollen: beendet die Vorgaengerfassung einen Anruf der neuen Fassung, lesen beide vorher denselben belegten Platz, und danach wird der naechste Anruf angenommen", GRENZE, async (t) => {
  const kunde = neuerKunde();
  await gewaehlterAnruf(kunde);
  const callId = await verbundenesGespraech(t, kunde);
  await dreizehnMinutenVergehen();
  const gelesen = async () => {
    const { rows } = await umgebung.srv.sql(ALTE_FASSUNG.liest, [callId]);
    return rows.map((zeile) => zeile.anbieter);
  };
  assert.deepEqual(await gelesen(), ["elevenlabs", "telnyx"], "auch die Vorgaengerfassung zaehlt das lange Gespraech mit");

  await umgebung.srv.sql(ALTE_FASSUNG.beendet, [callId, isoVor(0)]);
  assert.deepEqual(await gelesen(), [], "die Vorgaengerfassung sieht nach dem Ende keinen Platz mehr");
  await wirdAngenommen(kunde, "die neue Fassung lehnt nicht zu Unrecht ab");
});

test("9012 Ausrollen: beendet die neue Fassung einen Anruf der Vorgaengerfassung, ist sein Platz nach der Bestaetigung beider Leitungen frei", GRENZE, async (t) => {
  const kunde = neuerKunde();
  await gewaehlterAnruf(kunde);
  const callId = "call_pba_vorgaenger";
  await umgebung.srv.sql(ALTE_FASSUNG.legtAn, [callId, kunde, `token-${callId}`, KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI, isoVor(60), LANGE_HOECHSTDAUER_S, calleeVon(callId), elVon(callId)]);
  await umgebung.srv.sql(ALTE_FASSUNG.belegt, [callId, kunde]);
  await brichAb(kunde, callId);
  await auflegenVersucht(t, [calleeVon(callId), elVon(callId)]);
  await wirdAbgelehnt(kunde, "beide Leitungen bestehen noch");
  await meldetEndeBeiderLeitungen(callId);
  await wirdAngenommen(kunde, "der Anruf der Vorgaengerfassung haelt keinen Platz mehr");
});
