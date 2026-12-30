import assert from "node:assert/strict";
import { test } from "node:test";

import { OTLP_MESSWERTE_TOKEN } from "../gemeinsam/erfundene-geheimnisse.js";
import { warteAuf } from "../gemeinsam/instanz-ausgabe.js";
import { metrikenVon, startEmpfaenger } from "../gemeinsam/otlp-empfaenger.js";
import { mcpPost, readToolResult, toolCall } from "../helpers.js";
import { uhrAnhalten, uhrVorstellen } from "../helpers/test-uhr.js";
import { starteAnruf } from "./el-bein-attrappe.js";
import { EIGENE_NUMMER, NEUER_WEG, starteHermes } from "./elevenlabs-waehlt-hermes.js";
import { wiederholeFristenBis } from "./fristen-wiederholen.js";
import { leitungsmeldung, NACH_GESPRAECH_AUFGELEGT, stelleMeldungZu } from "./telnyx-leitung-melden.js";
import { ERSTER_ABRUF_NACH_MS } from "./welt-nach-auflegen.js";

const ZEITGRENZE = { timeout: 120_000 };
const ZIEL = "+4915112997433";
const ANDERES_ZIEL = "+4915112997434";
const DRITTES_ZIEL = "+4915112997435";
const MINUTE_MS = 60_000;
const KLINGELN_VORBEI_MS = 10 * MINUTE_MS;
const GRENZE_ERREICHT_SQL = "UPDATE anruf_frist SET faellig_um = now() - interval '1 second' WHERE call_id = $1 AND art = 'hoechstdauer'";
const FERTIG_OHNE_MITSCHRIFT = { status: "done", transcript: [], metadata: { call_duration_secs: 5, error: null } };
const SCHNELL_AUSWERTEN = { FRISTEN_TAKT_MS: "50", ELEVENLABS_RESULT_POLL_MS: "100" };

async function starteAnrufAn({ srv }, ziel) {
  const { status, koerper } = await starteAnruf(srv, ziel);
  assert.equal(status, 200, JSON.stringify(koerper));
  return koerper.callId;
}

async function melde({ srv, signer }, { typ, leitung = "leitung_1", an = ZIEL, ursache }) {
  assert.equal(await stelleMeldungZu(srv, leitungsmeldung(signer, { typ, leitung, von: EIGENE_NUMMER, an, ursache })), 200, typ);
}

async function fuehreGespraech(hermes, { ziel, leitung }) {
  const callId = await starteAnrufAn(hermes, ziel);
  await melde(hermes, { typ: "call.answered", an: ziel, leitung });
  return callId;
}

const legeAuf = (hermes, { ziel, leitung }) => melde(hermes, { typ: "call.hangup", an: ziel, leitung, ursache: NACH_GESPRAECH_AUFGELEGT });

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

test("Läuft ein Gespräch fünf Minuten, fragt Hermes weder Telnyx noch ElevenLabs nach diesem Anruf, und das Gespräch läuft weiter", ZEITGRENZE, async (t) => {
  const hermes = await starteHermes(t, { env: NEUER_WEG });
  const { srv, anbieter } = hermes;
  await srv.hintergrund.anhalten();
  await uhrAnhalten(srv);
  const callId = await fuehreGespraech(hermes, { ziel: ZIEL, leitung: "leitung_1" });

  for (let minute = 1; minute <= 5; minute += 1) {
    await uhrVorstellen(srv, MINUTE_MS);
    await srv.hintergrund.starte("fristen");
  }

  assert.deepEqual({ telnyx: anbieter.leitungsabfragen("leitung_1"), elevenLabs: anbieter.gespraechsabfragen("conv_1") }, { telnyx: 0, elevenLabs: 0 });
  assert.equal((await gespeichert(srv, callId)).status, "active");
});

test("Endet ein abgehobener Anruf erst an der Höchstdauer, zählt er als versäumter Abschluss, ein aufgelegter und ein nie abgehobener Anruf zählen nicht", ZEITGRENZE, async (t) => {
  const empfaenger = await startEmpfaenger();
  t.after(() => empfaenger.stop());
  const hermes = await starteHermes(t, {
    env: { ...NEUER_WEG, METRIKEN_OTLP_URL: empfaenger.url, METRIKEN_OTLP_TOKEN: OTLP_MESSWERTE_TOKEN, METRIKEN_INTERVALL_MS: "50" },
  });
  const { srv } = hermes;
  await srv.hintergrund.anhalten();
  await uhrAnhalten(srv);
  await fuehreGespraech(hermes, { ziel: ZIEL, leitung: "leitung_1" });
  await legeAuf(hermes, { ziel: ZIEL, leitung: "leitung_1" });
  const ohneAbschluss = await fuehreGespraech(hermes, { ziel: ANDERES_ZIEL, leitung: "leitung_2" });
  const nieAbgehoben = await starteAnrufAn(hermes, DRITTES_ZIEL);

  await srv.sql(GRENZE_ERREICHT_SQL, [ohneAbschluss]);
  await uhrVorstellen(srv, KLINGELN_VORBEI_MS);
  await wiederholeFristenBis(t, srv, {
    was: "Hermes beendet den nie abgehobenen Anruf",
    bedingung: async () => (await gespeichert(srv, nieAbgehoben)).status !== "active",
  });
  await srv.hintergrund.abwarten();

  const letzter = () => empfaenger.exporte.at(-1);
  await warteAuf(
    () => `Drei Anrufe sollen beendet sein, gemeldet sind ${letzter() ? beendete(letzter()) : "noch keine"}`,
    (signal) => srv.warteBis({ signal }, () => letzter() && beendete(letzter()) === 3, [empfaenger.ereignisse]),
    t.signal,
  );
  assert.equal((await gespeichert(srv, ohneAbschluss)).failureReason, "max-duration-cap");
  assert.equal((await gespeichert(srv, nieAbgehoben)).answeredAt ?? null, null);
  assert.equal(versaeumteAbschluesse(letzter()), 1);
});

test("Endet ein Gespräch, von dem ElevenLabs keine Mitschrift hat, bekommt der Kunde keine Meldung, der Anruf sei nicht zustande gekommen", ZEITGRENZE, async (t) => {
  const hermes = await starteHermes(t, { env: { ...NEUER_WEG, ...SCHNELL_AUSWERTEN }, fertigeGespraeche: { conv_1: FERTIG_OHNE_MITSCHRIFT } });
  const callId = await fuehreGespraech(hermes, { ziel: ZIEL, leitung: "leitung_1" });

  await legeAuf(hermes, { ziel: ZIEL, leitung: "leitung_1" });
  await uhrVorstellen(hermes.srv, ERSTER_ABRUF_NACH_MS);
  await ausgewertet(t, hermes.srv, callId);

  assert.equal((await gespeichert(hermes.srv, callId)).status, "completed");
  const { notifications: meldungen } = await hermes.srv.leseSpeicher();
  assert.deepEqual(meldungen.filter((meldung) => meldung.callId === callId), []);
});

test("Spricht der Agent mit einer anderen Stimme als der von Hermes, nennt das Ergebnis trotzdem eine Stimme, denn nur der Agent hat gesprochen", ZEITGRENZE, async (t) => {
  const hermes = await starteHermes(t, {
    env: { ...NEUER_WEG, ...SCHNELL_AUSWERTEN },
    fertigeGespraeche: { conv_1: FERTIG_OHNE_MITSCHRIFT },
    agent: { conversation_config: { tts: { voice_id: "stimme_des_agenten" } } },
  });
  const callId = await fuehreGespraech(hermes, { ziel: ZIEL, leitung: "leitung_1" });

  await legeAuf(hermes, { ziel: ZIEL, leitung: "leitung_1" });
  await uhrVorstellen(hermes.srv, ERSTER_ABRUF_NACH_MS);
  const { _meta } = await ausgewertet(t, hermes.srv, callId);

  assert.equal(_meta["hermes/stimmen_anzahl"], 1);
});
