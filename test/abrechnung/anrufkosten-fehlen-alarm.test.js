import assert from "node:assert/strict";
import { after, test } from "node:test";

import { beginneMinutenlauf, bisMinutenlaufFertig } from "../anrufe/minutenlauf-zeuge.js";
import { MINUTENTAKT_AUF_SIGNAL, starteMinutenlauf, vorMs } from "../anrufe/transkript-lauf-hilfen.js";
import { makeJsonMessage, toolUse } from "../anthropic-sse-fixtures.js";
import { starteAnbieterServer } from "../gemeinsam/anbieter-attrappe.mjs";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { dateiKontext } from "../gemeinsam/datei-kontext.js";
import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { OTLP_MESSWERTE_TOKEN } from "../gemeinsam/erfundene-geheimnisse.js";
import { exporteAbJetzt, startEmpfaenger } from "../gemeinsam/otlp-empfaenger.js";
import { uebersetzungNachSchema } from "../helpers/uebersetzung-nach-schema.js";
import { seedCall, seedState } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufTestdatenbank } from "../pg-helpers.js";

const ZEITGRENZE_MS = 240_000;
const EXPORTE_HOECHSTENS = 100;
const HTTP_OK = 200;
const HTTP_STOERUNG = 500;
const HTTP_NICHT_DA = 404;
const KENNZAHL = "hermes.cost.collect_failed";
const NICHTS_FEHLT = Object.freeze({ elevenlabs: 0, telnyx: 0, ki: 0, speicher: 0, suche: 0, loeschen: 0 });
const ALTES_DATUM = "2020-01-01T00:00:00.000Z";
const AUFBEWAHRUNG_TAGE = 3650;

const GESPRAECH_61_S = 61;
const DREI_MINUTEN_S = 180;
const ZWEIEINHALB_MINUTEN_MS = 150_000;
const INNERHALB_DES_FENSTERS_H = 71;
const AUSSERHALB_DES_FENSTERS_H = 73;
const EINE_STUNDE_H = 1;

const MOBILNUMMER = "+4915112345678";
const MODELL = "claude-sonnet-5";
const MODELL_OHNE_PREIS = "modell-ohne-preis";

const ZEITEN_SETZEN = `WITH basis AS (SELECT now() - make_interval(secs => $2::float8) AS ende)
  UPDATE call SET
    ended_at = to_char(basis.ende AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    answered_at = CASE WHEN $3::float8 IS NULL THEN NULL
      ELSE to_char((basis.ende - make_interval(secs => $3::float8)) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') END
  FROM basis WHERE call.id = $1`;
const LOESCHEN_VORMERKEN = "INSERT INTO anruf_kosten (call_id, tenant_id, elevenlabs_mikro_usd, elevenlabs_loeschen_offen) VALUES ($1, $2, 120000, true)";
const VERMERK_ANLEGEN = `INSERT INTO anruf_ki_offen (id, tenant_id, call_id, zweck, modell,
    eingabe_tokens, cache_schreib_tokens, cache_lese_tokens, ausgabe_tokens, grund, erfasst_am)
  VALUES ($1, $2, $1, 'briefing', $3, 1000, 0, 0, 500, $4, now() - make_interval(hours => $5::int))`;
const OHNE_NUTZUNG = "Ohne Nutzung: Lieferung verschoben.";
const uebersetzt = (ausgangstext) => `«es» ${ausgangstext}`;

function angefragteTexte(anfrage) {
  const inhalt = anfrage.messages.map(({ content }) => (typeof content === "string" ? content : "")).join("\n");
  return JSON.parse(inhalt.slice(inhalt.indexOf("["), inhalt.lastIndexOf("]") + 1));
}

const modell = await starteAnbieterServer(({ body, res }) => {
  const anfrage = JSON.parse(body);
  const texte = angefragteTexte(anfrage);
  const inhalt = [toolUse(anfrage.tool_choice.name, { texte: uebersetzungNachSchema(anfrage, texte, uebersetzt) })];
  const nachricht = { ...makeJsonMessage("msg_af")(inhalt), model: anfrage.model, usage: { input_tokens: 1000, output_tokens: 500 } };
  if (texte.includes(OHNE_NUTZUNG)) delete nachricht.usage;
  res.writeHead(HTTP_OK, { "content-type": "application/json" });
  res.end(JSON.stringify(nachricht));
});

const GESPRAECH_LOESCHEN_GESTOERT = "conv_af_loeschen_gestoert";
const GESPRAECH_SCHON_WEG = "conv_af_schon_weg";
const GESPRAECH_OHNE_VERMERK = "conv_af_ohne_vermerk";
const ZU_LOESCHEN = [GESPRAECH_LOESCHEN_GESTOERT, GESPRAECH_SCHON_WEG];
const gespraeche = { loeschStatus: HTTP_OK, loeschungen: [] };
const elevenlabs = await starteAnbieterServer(({ req, res }) => {
  const gespraechId = req.url.split("/").at(-1);
  if (req.method === "DELETE") gespraeche.loeschungen.push(gespraechId);
  const loeschStatus = { [GESPRAECH_LOESCHEN_GESTOERT]: gespraeche.loeschStatus, [GESPRAECH_SCHON_WEG]: HTTP_NICHT_DA };
  res.writeHead(loeschStatus[gespraechId] ?? HTTP_OK, { "content-type": "application/json" });
  res.end("{}");
});

const beendeterAnruf = ({ id, gespraechId = null, summary = null }) =>
  seedCall({
    id,
    direction: "outbound",
    language: "de",
    to: MOBILNUMMER,
    status: "completed",
    startedAt: ALTES_DATUM,
    answeredAt: ALTES_DATUM,
    endedAt: ALTES_DATUM,
    billedAt: ALTES_DATUM,
    result: { reached: "person", counterpartyAnswer: null, nextSteps: [] },
    elevenlabsConversationId: gespraechId,
    summary,
  });

const ANRUF = Object.freeze({
  LOESCHEN_GESTOERT: beendeterAnruf({ id: "call_af_loeschen_gestoert", gespraechId: GESPRAECH_LOESCHEN_GESTOERT }),
  SCHON_WEG: beendeterAnruf({ id: "call_af_schon_weg", gespraechId: GESPRAECH_SCHON_WEG }),
  LOESCHUNG_OHNE_VERMERK: beendeterAnruf({ id: "call_af_ohne_vermerk", gespraechId: GESPRAECH_OHNE_VERMERK }),
  ABGELEGT: beendeterAnruf({ id: "call_af_abgelegt", summary: "Abgelegt: Termin am Freitag." }),
  IM_PROZESS: beendeterAnruf({ id: "call_af_im_prozess", summary: "Gestoert: Rechnung wird korrigiert." }),
  OHNE_NUTZUNG: beendeterAnruf({ id: "call_af_ohne_nutzung", summary: OHNE_NUTZUNG }),
  MIT_VERMERK: beendeterAnruf({ id: "call_af_mit_vermerk", summary: "Vermerkt: Paket kommt morgen." }),
});

const setzeZeiten = (callId, { endeVorSekunden, gespraechSekunden = null }) =>
  srv.sql(ZEITEN_SETZEN, [callId, endeVorSekunden, gespraechSekunden]);

const kontext = dateiKontext();
const empfaenger = await startEmpfaenger();
const srv = await starteHermesAufTestdatenbank({
  seed: {
    ...seedState({ calls: Object.values(ANRUF) }),
    settings: { [BOOTSTRAP_TENANT_ID]: { allowSummaries: true } },
  },
  env: {
    ANTHROPIC_BASE_URL: modell.url,
    ANTHROPIC_API_KEY: "test-anrufkosten-fehlen-key",
    LLM_MODEL: MODELL,
    ELEVENLABS_API_BASE: elevenlabs.url,
    RETENTION_DAYS: String(AUFBEWAHRUNG_TAGE),
    METRIKEN_OTLP_URL: empfaenger.url,
    METRIKEN_OTLP_TOKEN: OTLP_MESSWERTE_TOKEN,
    METRIKEN_INTERVALL_MS: "50",
    ...MINUTENTAKT_AUF_SIGNAL,
  },
});

after(async () => {
  await srv.stop();
  await empfaenger.stop();
  await modell.close();
  await elevenlabs.close();
});

function quelleVon(punkt) {
  const attribut = punkt.attributes.find(({ key }) => key === "quelle");
  return attribut.value.stringValue;
}

function fehlend(export_) {
  const metriken = export_.resourceMetrics.flatMap((r) => r.scopeMetrics).flatMap((s) => s.metrics);
  const punkte = metriken.filter(({ name }) => name === KENNZAHL).flatMap((m) => m.sum.dataPoints);
  return Object.fromEntries(punkte.map((punkt) => [quelleVon(punkt), Number(punkt.asInt ?? punkt.asDouble)]));
}

async function naechsterStand(t, reicht = () => true) {
  const danachErfasste = exporteAbJetzt(empfaenger);
  const export_ = await srv.warteBis(t, () => {
    const exporte = danachErfasste();
    const passender = exporte.findLast((kandidat) => reicht(fehlend(kandidat)));
    return passender ?? (exporte.length >= EXPORTE_HOECHSTENS ? exporte.at(-1) : undefined);
  }, [empfaenger.ereignisse]);
  return fehlend(export_);
}

const nachDemStart = await naechsterStand(kontext);

async function zuwachsAb(t) {
  t.after(() => srv.sql("DELETE FROM anruf_ki_offen"));
  const vorher = await naechsterStand(t);
  return async (neu, meldung) => {
    const erwartet = Object.fromEntries(Object.entries({ ...NICHTS_FEHLT, ...neu }).map(([quelle, anzahl]) => [quelle, vorher[quelle] + anzahl]));
    const steht = (stand) => Object.entries(erwartet).every(([quelle, anzahl]) => stand[quelle] >= anzahl);
    assert.deepEqual(await naechsterStand(t, steht), erwartet, meldung);
  };
}

const KEIN_ZUWACHS = Object.freeze({});
const ablegenVon = (tabelle, callId) => ({ tabelle, bei: "INSERT", wenn: `NEW.call_id = '${callId}'` });

const vermerkIds = async () => (await srv.sql("SELECT id FROM anruf_ki_offen ORDER BY id")).rows.map(({ id }) => id);
const kiZeilen = async (callId) => (await srv.sql("SELECT 1 FROM anruf_ki_kosten WHERE call_id = $1", [callId])).rows.length;

const einLauf = async (t) => bisMinutenlaufFertig(t, srv, await beginneMinutenlauf(srv, { beendetUm: vorMs(ZWEIEINHALB_MINUTEN_MS) }));

test("anrufkosten-fehlen: nach dem Start steht jede Quelle der Kennzahl mit 0 da, damit der Alarm schon den ersten Ausfall als Anstieg sieht", () => {
  assert.deepEqual(nachDemStart, NICHTS_FEHLT);
});

test("anrufkosten-fehlen: scheitert das Löschen des Gesprächs bei ElevenLabs, zählt es je Lauf einmal als loeschen, nicht als fehlender Betrag; nach Erfolg und bei schon fehlendem Gespräch steigt nichts", { timeout: ZEITGRENZE_MS }, async (t) => {
  const gestiegen = await zuwachsAb(t);
  gespraeche.loeschStatus = HTTP_STOERUNG;
  for (const { id } of [ANRUF.LOESCHEN_GESTOERT, ANRUF.SCHON_WEG]) {
    await setzeZeiten(id, { endeVorSekunden: DREI_MINUTEN_S, gespraechSekunden: GESPRAECH_61_S });
    await srv.sql(LOESCHEN_VORMERKEN, [id, BOOTSTRAP_TENANT_ID]);
  }

  await einLauf(t);
  assert.deepEqual(gespraeche.loeschungen.filter((id) => ZU_LOESCHEN.includes(id)).toSorted(), ZU_LOESCHEN, "der Lauf versucht, beide Gespräche bei ElevenLabs zu löschen");
  await gestiegen({ loeschen: 1 }, "erster Lauf: ein gescheitertes Löschen zählt einmal, ein schon fehlendes Gespräch nicht");
  await einLauf(t);
  await gestiegen({ loeschen: 2 }, "zweiter Lauf: dasselbe offene Löschen zählt noch einmal");

  gespraeche.loeschStatus = HTTP_OK;
  await einLauf(t);
  await gestiegen({ loeschen: 2 }, "der Lauf, in dem das Löschen gelingt, zählt nichts");
  await einLauf(t);
  await gestiegen({ loeschen: 2 }, "gelingt das Löschen, steigt nichts");
});

test("anrufkosten-fehlen: lässt sich eine Löschung bei ElevenLabs nicht vermerken, steigt speicher je Lauf um 1, bis der Vermerk gelingt", { timeout: ZEITGRENZE_MS }, async (t) => {
  const gestiegen = await zuwachsAb(t);
  const { id } = ANRUF.LOESCHUNG_OHNE_VERMERK;
  await setzeZeiten(id, { endeVorSekunden: DREI_MINUTEN_S, gespraechSekunden: GESPRAECH_61_S });
  await srv.sql(LOESCHEN_VORMERKEN, [id, BOOTSTRAP_TENANT_ID]);
  const vermerkGestoert = await stoereDatenbank(t, srv.sql, { tabelle: "anruf_kosten", bei: "UPDATE", wenn: `NEW.call_id = '${id}'` });

  await einLauf(t);
  await gestiegen({ speicher: 1 }, "erster Lauf: die nicht vermerkte Löschung zählt einmal");
  await einLauf(t);
  await gestiegen({ speicher: 2 }, "zweiter Lauf: sie zählt noch einmal");

  await vermerkGestoert.beheben();
  await einLauf(t);
  await gestiegen({ speicher: 2 }, "gelingt der Vermerk, steigt nichts");
});

test("anrufkosten-fehlen: kann der Lauf die Datenbank nicht lesen, steigt speicher", { timeout: ZEITGRENZE_MS }, async (t) => {
  const gestiegen = await zuwachsAb(t);
  const anrufeUnlesbar = await stoereDatenbank(t, srv.sql, { tabelle: "anruf_kosten", bei: "lesen" });
  starteMinutenlauf(srv);
  await gestiegen({ speicher: 1 }, "das Lesen der offenen Anrufe scheitert");
  await anrufeUnlesbar.beheben();

  await srv.sql(VERMERK_ANLEGEN, ["ki_beim_lesefehler", BOOTSTRAP_TENANT_ID, MODELL, "nutzung", EINE_STUNDE_H]);
  const vermerkeUnlesbar = await stoereDatenbank(t, srv.sql, { tabelle: "anruf_ki_offen", bei: "lesen" });
  await einLauf(t);
  await gestiegen({ speicher: 2 }, "das Lesen der KI-Vermerke scheitert, die Anrufe laufen weiter");
  await vermerkeUnlesbar.beheben();
});

test("anrufkosten-fehlen: jeder offene KI-Vermerk bis 72 Stunden zählt je Lauf, gleich mit welchem Grund, ältere und aufgelöste zählen nicht", { timeout: ZEITGRENZE_MS }, async (t) => {
  const gestiegen = await zuwachsAb(t);
  const vermerke = [
    ["ki_nutzung", MODELL, "nutzung", EINE_STUNDE_H],
    ["ki_preis", MODELL_OHNE_PREIS, "preis", INNERHALB_DES_FENSTERS_H],
    ["ki_speicher", MODELL, "speicher", EINE_STUNDE_H],
    ["ki_aufloesbar", MODELL, "speicher", EINE_STUNDE_H],
    ["ki_alt_nutzung", MODELL, "nutzung", AUSSERHALB_DES_FENSTERS_H],
    ["ki_alt_preis", MODELL_OHNE_PREIS, "preis", AUSSERHALB_DES_FENSTERS_H],
  ];
  const ablegenGestoert = await stoereDatenbank(t, srv.sql, ablegenVon("anruf_ki_kosten", "ki_speicher"));
  for (const [id, name, grund, alterStunden] of vermerke) await srv.sql(VERMERK_ANLEGEN, [id, BOOTSTRAP_TENANT_ID, name, grund, alterStunden]);

  await einLauf(t);
  assert.deepEqual(
    await vermerkIds(),
    ["ki_alt_nutzung", "ki_alt_preis", "ki_nutzung", "ki_preis", "ki_speicher"],
    "Voraussetzung: nur der auflösbare Vermerk ist weg",
  );
  await gestiegen({ ki: 3, speicher: 1 }, "nutzung, preis und speicher zählen je einmal als ki, das gescheiterte Schreiben als speicher");
  await einLauf(t);
  await gestiegen({ ki: 6, speicher: 2 }, "im zweiten Lauf zählen dieselben drei Vermerke noch einmal");

  await ablegenGestoert.beheben();
  await srv.sql("DELETE FROM anruf_ki_offen WHERE id IN ('ki_nutzung', 'ki_preis')");
  await einLauf(t);
  assert.deepEqual(await vermerkIds(), ["ki_alt_nutzung", "ki_alt_preis"], "Voraussetzung: nach der Störung ist der Vermerk aufgelöst");
  await gestiegen({ ki: 6, speicher: 2 }, "bleiben nur Vermerke über 72 Stunden, steigt nichts");
});

async function uebersetze({ id, summary }) {
  const antwort = await abrufMitFrist(`${srv.localUrl}/api/calls/${id}?language=es`);
  assert.equal(antwort.status, HTTP_OK);
  const koerper = await antwort.json();
  assert.equal(koerper.summary, uebersetzt(summary), "die Übersetzung kommt unverändert");
}

test("anrufkosten-fehlen: lassen sich eine KI-Antwort und ihr Vermerk nicht ablegen, steigt ki einmal und danach je Minutentakt, bis sie nachgeholt ist; eine abgelegte Antwort zählt nicht", { timeout: ZEITGRENZE_MS }, async (t) => {
  const gestiegen = await zuwachsAb(t);
  await uebersetze(ANRUF.ABGELEGT);
  assert.equal(await kiZeilen(ANRUF.ABGELEGT.id), 1, "Voraussetzung: die Antwort ist abgelegt");
  await gestiegen(KEIN_ZUWACHS, "eine abgelegte Antwort zählt nicht");

  const imProzess = ANRUF.IM_PROZESS;
  const ablegenGestoert = await stoereDatenbank(t, srv.sql, ablegenVon("anruf_ki_kosten", imProzess.id));
  const vermerkGestoert = await stoereDatenbank(t, srv.sql, ablegenVon("anruf_ki_offen", imProzess.id));
  await uebersetze(imProzess);
  await gestiegen({ ki: 1 }, "scheitern Ablegen und Vermerk, zählt die Antwort einmal");
  await einLauf(t);
  await gestiegen({ ki: 2 }, "bleibt sie im Prozess, zählt der erste Minutentakt");
  await einLauf(t);
  await gestiegen({ ki: 3 }, "bleibt sie im Prozess, zählt auch der zweite Minutentakt");

  await ablegenGestoert.beheben();
  await vermerkGestoert.beheben();
  await einLauf(t);
  await srv.warteBis(t, async () => (await kiZeilen(imProzess.id)) === 1);
  await gestiegen({ ki: 3 }, "ist die Antwort nachgeholt, steigt nichts");
});

test("anrufkosten-fehlen: meldet der Anbieter zu einer KI-Antwort keine Nutzung, steigt ki einmal", { timeout: ZEITGRENZE_MS }, async (t) => {
  const gestiegen = await zuwachsAb(t);
  await uebersetze(ANRUF.OHNE_NUTZUNG);
  await gestiegen({ ki: 1 }, "ohne gemeldete Nutzung zählt die Antwort einmal");
});

test("anrufkosten-fehlen: scheitert nur das Ablegen einer KI-Antwort und gelingt ihr Vermerk, steigt ki einmal", { timeout: ZEITGRENZE_MS }, async (t) => {
  const gestiegen = await zuwachsAb(t);
  await stoereDatenbank(t, srv.sql, ablegenVon("anruf_ki_kosten", ANRUF.MIT_VERMERK.id));
  await uebersetze(ANRUF.MIT_VERMERK);
  await gestiegen({ ki: 1 }, "scheitert nur das Ablegen und gelingt der Vermerk, zählt die Antwort einmal");
});
