import assert from "node:assert/strict";
import { after, test } from "node:test";

import { dateiKontext } from "../gemeinsam/datei-kontext.js";
import { OTLP_MESSWERTE_TOKEN } from "../gemeinsam/erfundene-geheimnisse.js";
import { warteAuf } from "../gemeinsam/instanz-ausgabe.js";
import { metrikenVon, startEmpfaenger } from "../gemeinsam/otlp-empfaenger.js";
import { exportNachJetzt } from "../gemeinsam/wartezeit-export.js";
import { mcpPost, readToolResult, toolCall } from "../helpers.js";
import { uhrVorstellen } from "../helpers/test-uhr.js";
import { starteAnruf } from "./el-bein-attrappe.js";
import { EIGENE_NUMMER, JE_AUFTRAG_EINE_EIGENE, NEUER_WEG, neuerAnfang, starteHermes } from "./elevenlabs-waehlt-hermes.js";
import { wiederholeFristenBis } from "./fristen-wiederholen.js";
import { leitungsmeldung, NACH_GESPRAECH_AUFGELEGT, stelleMeldungZu } from "./telnyx-leitung-melden.js";
import { ERSTER_ABRUF_NACH_MS } from "./welt-nach-auflegen.js";

const ZEITGRENZE = { timeout: 120_000 };
const MINUTE_MS = 60_000;
const KLINGELN_VORBEI_MS = 10 * MINUTE_MS;
const GRENZE_ERREICHT_SQL = "UPDATE anruf_frist SET faellig_um = now() - interval '1 second' WHERE call_id = $1 AND art = 'hoechstdauer'";
const FERTIG_OHNE_MITSCHRIFT = { status: "done", transcript: [], metadata: { call_duration_secs: 5, error: null } };
const SCHNELL_AUSWERTEN = { FRISTEN_TAKT_MS: "50", ELEVENLABS_RESULT_POLL_MS: "100" };

const empfaenger = await startEmpfaenger();
after(() => empfaenger.stop());
const angehalten = await starteHermes(dateiKontext(), {
  gespraechskennung: JE_AUFTRAG_EINE_EIGENE,
  env: { ...NEUER_WEG, METRIKEN_OTLP_URL: empfaenger.url, METRIKEN_OTLP_TOKEN: OTLP_MESSWERTE_TOKEN, METRIKEN_INTERVALL_MS: "50" },
});
await angehalten.srv.hintergrund.anhalten();

const fertigeGespraeche = {};
const auswertend = await starteHermes(dateiKontext(), {
  gespraechskennung: JE_AUFTRAG_EINE_EIGENE,
  env: { ...NEUER_WEG, ...SCHNELL_AUSWERTEN },
  fertigeGespraeche,
  agent: { conversation_config: { tts: { voice_id: "stimme_des_agenten" } } },
});

async function starteAnrufAn({ srv }, ziel) {
  const { status, koerper } = await starteAnruf(srv, ziel);
  assert.equal(status, 200, JSON.stringify(koerper));
  return { callId: koerper.callId, ziel, leitung: `leitung_${koerper.callId}` };
}

async function melde({ srv, signer }, { ziel, leitung }, { typ, ursache }) {
  assert.equal(await stelleMeldungZu(srv, leitungsmeldung(signer, { typ, leitung, von: EIGENE_NUMMER, an: ziel, ursache })), 200, typ);
}

async function fuehreGespraech(hermes, ziel) {
  const anruf = await starteAnrufAn(hermes, ziel);
  await melde(hermes, anruf, { typ: "call.answered" });
  return anruf;
}

const legeAuf = (hermes, anruf) => melde(hermes, anruf, { typ: "call.hangup", ursache: NACH_GESPRAECH_AUFGELEGT });

async function ausgewertet(t, srv, callId) {
  return srv.warteBis(t, async () => {
    const antwort = await readToolResult(await mcpPost(`${srv.localUrl}/mcp`, null, toolCall("get_call_result", { call_id: callId, language: "de" })));
    return antwort.structuredContent.result_pending ? null : antwort;
  });
}

const gespeichert = async (srv, callId) => (await srv.leseSpeicher()).calls.find(({ id }) => id === callId);

const punkte = (export_, name) => metrikenVon(export_).flatMap((metrik) => (metrik.name === name ? metrik.sum.dataPoints : []));
const summe = (messpunkte) => messpunkte.reduce((bisher, { asInt, asDouble }) => bisher + Number(asInt ?? asDouble), 0);
const beendete = (export_) => summe(punkte(export_, "hermes.call.ended"));
const versaeumteAbschluesse = (export_) =>
  summe(punkte(export_, "hermes.call.deadline_missed").filter(({ attributes }) => attributes.some(({ key, value }) => key === "frist" && value.stringValue === "abschluss")));

test("Läuft ein Gespräch fünf Minuten, fragt Hermes weder Telnyx noch ElevenLabs nach diesem Anruf, und das Gespräch läuft weiter", ZEITGRENZE, async () => {
  const { srv, anbieter } = angehalten;
  await neuerAnfang(srv);
  const { callId, leitung } = await fuehreGespraech(angehalten, "+4915112997433");

  for (let minute = 1; minute <= 5; minute += 1) {
    await uhrVorstellen(srv, MINUTE_MS);
    await srv.hintergrund.starte("fristen");
  }

  const { status, elevenlabsConversationId } = await gespeichert(srv, callId);
  assert.deepEqual({ telnyx: anbieter.leitungsabfragen(leitung), elevenLabs: anbieter.gespraechsabfragen(elevenlabsConversationId) }, { telnyx: 0, elevenLabs: 0 });
  assert.equal(status, "active");
});

test("Endet ein abgehobener Anruf erst an der Höchstdauer, zählt er als versäumter Abschluss, ein aufgelegter und ein nie abgehobener Anruf zählen nicht", ZEITGRENZE, async (t) => {
  const { srv } = angehalten;
  await neuerAnfang(srv);
  const vorher = await exportNachJetzt(t, empfaenger);
  await legeAuf(angehalten, await fuehreGespraech(angehalten, "+4915112997434"));
  const { callId: ohneAbschluss } = await fuehreGespraech(angehalten, "+4915112997435");
  const { callId: nieAbgehoben } = await starteAnrufAn(angehalten, "+4915112997436");

  await srv.sql(GRENZE_ERREICHT_SQL, [ohneAbschluss]);
  await uhrVorstellen(srv, KLINGELN_VORBEI_MS);
  await wiederholeFristenBis(t, srv, {
    was: "Hermes beendet den nie abgehobenen Anruf",
    bedingung: async () => (await gespeichert(srv, nieAbgehoben)).status !== "active",
  });
  await srv.hintergrund.abwarten();

  const letzter = () => empfaenger.exporte.at(-1);
  const neuBeendete = () => beendete(letzter()) - beendete(vorher);
  await warteAuf(
    () => `Drei Anrufe sollen beendet sein, gemeldet sind ${neuBeendete()}`,
    (signal) => srv.warteBis({ signal }, () => neuBeendete() === 3, [empfaenger.ereignisse]),
    t.signal,
  );
  assert.equal((await gespeichert(srv, ohneAbschluss)).failureReason, "max-duration-cap");
  assert.equal((await gespeichert(srv, nieAbgehoben)).answeredAt ?? null, null);
  assert.equal(versaeumteAbschluesse(letzter()) - versaeumteAbschluesse(vorher), 1);
});

async function gespraechOhneMitschrift(ziel) {
  await neuerAnfang(auswertend.srv);
  const anruf = await fuehreGespraech(auswertend, ziel);
  const { elevenlabsConversationId } = await gespeichert(auswertend.srv, anruf.callId);
  fertigeGespraeche[elevenlabsConversationId] = FERTIG_OHNE_MITSCHRIFT;
  await legeAuf(auswertend, anruf);
  await uhrVorstellen(auswertend.srv, ERSTER_ABRUF_NACH_MS);
  return anruf.callId;
}

test("Endet ein Gespräch, von dem ElevenLabs keine Mitschrift hat, bekommt der Kunde keine Meldung, der Anruf sei nicht zustande gekommen", ZEITGRENZE, async (t) => {
  const { srv } = auswertend;
  const callId = await gespraechOhneMitschrift("+4915112997437");

  await ausgewertet(t, srv, callId);

  assert.equal((await gespeichert(srv, callId)).status, "completed");
  const { notifications: meldungen } = await srv.leseSpeicher();
  assert.deepEqual(meldungen.filter((meldung) => meldung.callId === callId), []);
});

test("Spricht der Agent mit einer anderen Stimme als der von Hermes, nennt das Ergebnis trotzdem eine Stimme, denn nur der Agent hat gesprochen", ZEITGRENZE, async (t) => {
  const callId = await gespraechOhneMitschrift("+4915112997438");

  const { _meta } = await ausgewertet(t, auswertend.srv, callId);

  assert.equal(_meta["hermes/stimmen_anzahl"], 1);
});
