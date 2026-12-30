import assert from "node:assert/strict";
import { after, test } from "node:test";

import { beginneMinutenlauf, bisMinutenlaufFertig } from "../anrufe/minutenlauf-zeuge.js";
import { MINUTENTAKT_AUF_SIGNAL, starteMinutenlauf, vorMs } from "../anrufe/transkript-lauf-hilfen.js";
import { makeJsonMessage, toolUse } from "../anthropic-sse-fixtures.js";
import { starteAnbieterServer } from "../gemeinsam/anbieter-attrappe.mjs";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { OTLP_MESSWERTE_TOKEN } from "../gemeinsam/erfundene-geheimnisse.js";
import { exporteAbJetzt, startEmpfaenger } from "../gemeinsam/otlp-empfaenger.js";
import { uebersetzungNachSchema } from "../helpers/uebersetzung-nach-schema.js";
import { seedCall, seedState } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufTestdatenbank } from "../pg-helpers.js";

const ZEITGRENZE_MS = 240_000;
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
const STOERUNG_FUNKTION = `CREATE OR REPLACE FUNCTION test_ki_stoerung() RETURNS trigger LANGUAGE plpgsql AS $$
  BEGIN RAISE EXCEPTION 'test: Schreiben gestoert'; END $$`;
const stoerungAn = (tabelle, callId) =>
  `CREATE TRIGGER test_stoerung BEFORE INSERT ON ${tabelle} FOR EACH ROW
    WHEN (NEW.call_id = '${callId}') EXECUTE FUNCTION test_ki_stoerung()`;
const stoerungAus = (tabelle) => `DROP TRIGGER test_stoerung ON ${tabelle}`;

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
const ZU_LOESCHEN = [GESPRAECH_LOESCHEN_GESTOERT, GESPRAECH_SCHON_WEG];
const gespraeche = { loeschStatus: HTTP_OK, loeschungen: [] };
const elevenlabs = await starteAnbieterServer(({ req, res }) => {
  const gespraechId = req.url.split("/").at(-1);
  if (req.method === "DELETE") gespraeche.loeschungen.push(gespraechId);
  const loeschStatus = { [GESPRAECH_LOESCHEN_GESTOERT]: gespraeche.loeschStatus, [GESPRAECH_SCHON_WEG]: HTTP_NICHT_DA };
  res.writeHead(loeschStatus[gespraechId] ?? HTTP_OK, { "content-type": "application/json" });
  res.end("{}");
});

after(async () => {
  await modell.close();
  await elevenlabs.close();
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

const setzeZeiten = (srv, callId, { endeVorSekunden, gespraechSekunden = null }) =>
  srv.sql(ZEITEN_SETZEN, [callId, endeVorSekunden, gespraechSekunden]);

async function mitDienst(t, anrufe, ablauf) {
  Object.assign(gespraeche, { loeschStatus: HTTP_OK, loeschungen: [] });
  const empfaenger = await startEmpfaenger();
  let srv;
  try {
    srv = await starteHermesAufTestdatenbank({
      seed: {
        ...seedState({ calls: anrufe }),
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
    const dienst = { t, srv, empfaenger };
    await erwarteFehlend(dienst, NICHTS_FEHLT, "nach dem Start steht jede Quelle von hermes.cost.collect_failed mit 0 im Export");
    await ablauf(dienst);
  } finally {
    await srv?.stop();
    await empfaenger.stop();
  }
}

function quelleVon(punkt) {
  const attribut = punkt.attributes.find(({ key }) => key === "quelle");
  return attribut.value.stringValue;
}

function fehlend(export_) {
  const metriken = export_.resourceMetrics.flatMap((r) => r.scopeMetrics).flatMap((s) => s.metrics);
  const punkte = metriken.filter(({ name }) => name === KENNZAHL).flatMap((m) => m.sum.dataPoints);
  return Object.fromEntries(punkte.map((punkt) => [quelleVon(punkt), Number(punkt.asInt ?? punkt.asDouble)]));
}

async function erwarteFehlend({ t, srv, empfaenger }, erwartet, meldung) {
  const danachErfasste = exporteAbJetzt(empfaenger);
  const steht = (export_) => {
    const stand = fehlend(export_);
    return Object.keys(stand).length === 0 || Object.entries(erwartet).every(([quelle, anzahl]) => !(quelle in stand) || stand[quelle] >= anzahl);
  };
  const export_ = await srv.warteBis(t, () => danachErfasste().findLast(steht), [empfaenger.ereignisse]);
  assert.deepEqual(fehlend(export_), erwartet, meldung);
}

const vermerkIds = async (srv) => (await srv.sql("SELECT id FROM anruf_ki_offen ORDER BY id")).rows.map(({ id }) => id);
const kiZeilen = async (srv, callId) => (await srv.sql("SELECT 1 FROM anruf_ki_kosten WHERE call_id = $1", [callId])).rows.length;

const einLauf = async ({ t, srv }) => bisMinutenlaufFertig(t, srv, await beginneMinutenlauf(srv, { beendetUm: vorMs(ZWEIEINHALB_MINUTEN_MS) }));

test("anrufkosten-fehlen: scheitert das Löschen des Gesprächs bei ElevenLabs, zählt es je Lauf einmal als loeschen, nicht als fehlender Betrag; nach Erfolg und bei schon fehlendem Gespräch steigt nichts", { timeout: ZEITGRENZE_MS }, async (t) => {
  const anrufe = [
    beendeterAnruf({ id: "call_af_loeschen_gestoert", gespraechId: GESPRAECH_LOESCHEN_GESTOERT }),
    beendeterAnruf({ id: "call_af_schon_weg", gespraechId: GESPRAECH_SCHON_WEG }),
  ];
  await mitDienst(t, anrufe, async (dienst) => {
    const { srv } = dienst;
    gespraeche.loeschStatus = HTTP_STOERUNG;
    for (const { id } of anrufe) {
      await setzeZeiten(srv, id, { endeVorSekunden: DREI_MINUTEN_S, gespraechSekunden: GESPRAECH_61_S });
      await srv.sql(LOESCHEN_VORMERKEN, [id, BOOTSTRAP_TENANT_ID]);
    }

    await einLauf(dienst);
    assert.deepEqual(gespraeche.loeschungen.filter((id) => ZU_LOESCHEN.includes(id)).toSorted(), ZU_LOESCHEN, "der Lauf versucht, beide Gespräche bei ElevenLabs zu löschen");
    await erwarteFehlend(dienst, { ...NICHTS_FEHLT, loeschen: 1 }, "erster Lauf: ein gescheitertes Löschen zählt einmal, ein schon fehlendes Gespräch nicht");
    await einLauf(dienst);
    await erwarteFehlend(dienst, { ...NICHTS_FEHLT, loeschen: 2 }, "zweiter Lauf: dasselbe offene Löschen zählt noch einmal");

    gespraeche.loeschStatus = HTTP_OK;
    await einLauf(dienst);
    await erwarteFehlend(dienst, { ...NICHTS_FEHLT, loeschen: 2 }, "der Lauf, in dem das Löschen gelingt, zählt nichts");
    await einLauf(dienst);
    await erwarteFehlend(dienst, { ...NICHTS_FEHLT, loeschen: 2 }, "gelingt das Löschen, steigt nichts");
  });
});

test("anrufkosten-fehlen: kann der Lauf die Datenbank nicht lesen, steigt speicher", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitDienst(t, [], async (dienst) => {
    const { srv } = dienst;
    await srv.sql("ALTER TABLE anruf_kosten RENAME TO anruf_kosten_weg");
    starteMinutenlauf(srv);
    await erwarteFehlend(dienst, { ...NICHTS_FEHLT, speicher: 1 }, "das Lesen der offenen Anrufe scheitert");
    await srv.sql("ALTER TABLE anruf_kosten_weg RENAME TO anruf_kosten");

    await srv.sql(VERMERK_ANLEGEN, ["ki_beim_lesefehler", BOOTSTRAP_TENANT_ID, MODELL, "nutzung", EINE_STUNDE_H]);
    await srv.sql("ALTER TABLE anruf_ki_offen RENAME TO anruf_ki_offen_weg");
    await einLauf(dienst);
    await erwarteFehlend(dienst, { ...NICHTS_FEHLT, speicher: 2 }, "das Lesen der KI-Vermerke scheitert, die Anrufe laufen weiter");
  });
});

test("anrufkosten-fehlen: jeder offene KI-Vermerk bis 72 Stunden zählt je Lauf, gleich mit welchem Grund, ältere und aufgelöste zählen nicht", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitDienst(t, [], async (dienst) => {
    const { srv } = dienst;
    const vermerke = [
      ["ki_nutzung", MODELL, "nutzung", EINE_STUNDE_H],
      ["ki_preis", MODELL_OHNE_PREIS, "preis", INNERHALB_DES_FENSTERS_H],
      ["ki_speicher", MODELL, "speicher", EINE_STUNDE_H],
      ["ki_aufloesbar", MODELL, "speicher", EINE_STUNDE_H],
      ["ki_alt_nutzung", MODELL, "nutzung", AUSSERHALB_DES_FENSTERS_H],
      ["ki_alt_preis", MODELL_OHNE_PREIS, "preis", AUSSERHALB_DES_FENSTERS_H],
    ];
    await srv.sql(STOERUNG_FUNKTION);
    await srv.sql(stoerungAn("anruf_ki_kosten", "ki_speicher"));
    for (const [id, name, grund, alterStunden] of vermerke) await srv.sql(VERMERK_ANLEGEN, [id, BOOTSTRAP_TENANT_ID, name, grund, alterStunden]);

    await einLauf(dienst);
    assert.deepEqual(
      await vermerkIds(srv),
      ["ki_alt_nutzung", "ki_alt_preis", "ki_nutzung", "ki_preis", "ki_speicher"],
      "Voraussetzung: nur der auflösbare Vermerk ist weg",
    );
    await erwarteFehlend(dienst, { ...NICHTS_FEHLT, ki: 3, speicher: 1 }, "nutzung, preis und speicher zählen je einmal als ki, das gescheiterte Schreiben als speicher");
    await einLauf(dienst);
    await erwarteFehlend(dienst, { ...NICHTS_FEHLT, ki: 6, speicher: 2 }, "im zweiten Lauf zählen dieselben drei Vermerke noch einmal");

    await srv.sql(stoerungAus("anruf_ki_kosten"));
    await srv.sql("DELETE FROM anruf_ki_offen WHERE id IN ('ki_nutzung', 'ki_preis')");
    await einLauf(dienst);
    assert.deepEqual(await vermerkIds(srv), ["ki_alt_nutzung", "ki_alt_preis"], "Voraussetzung: nach der Störung ist der Vermerk aufgelöst");
    await erwarteFehlend(dienst, { ...NICHTS_FEHLT, ki: 6, speicher: 2 }, "bleiben nur Vermerke über 72 Stunden, steigt nichts");
  });
});

async function uebersetze(srv, { id, summary }) {
  const antwort = await abrufMitFrist(`${srv.localUrl}/api/calls/${id}?language=es`);
  assert.equal(antwort.status, HTTP_OK);
  const koerper = await antwort.json();
  assert.equal(koerper.summary, uebersetzt(summary), "die Übersetzung kommt unverändert");
}

test("anrufkosten-fehlen: lässt sich eine KI-Antwort nicht ablegen, steigt ki einmal und danach je Minutentakt, solange sie nur im Prozess liegt", { timeout: ZEITGRENZE_MS }, async (t) => {
  const abgelegt = beendeterAnruf({ id: "call_af_abgelegt", summary: "Abgelegt: Termin am Freitag." });
  const imProzess = beendeterAnruf({ id: "call_af_im_prozess", summary: "Gestoert: Rechnung wird korrigiert." });
  const ohneNutzung = beendeterAnruf({ id: "call_af_ohne_nutzung", summary: OHNE_NUTZUNG });
  const mitVermerk = beendeterAnruf({ id: "call_af_mit_vermerk", summary: "Vermerkt: Paket kommt morgen." });
  await mitDienst(t, [abgelegt, imProzess, ohneNutzung, mitVermerk], async (dienst) => {
    const { srv } = dienst;
    await uebersetze(srv, abgelegt);
    assert.equal(await kiZeilen(srv, abgelegt.id), 1, "Voraussetzung: die Antwort ist abgelegt");
    await erwarteFehlend(dienst, NICHTS_FEHLT, "eine abgelegte Antwort zählt nicht");

    await srv.sql(STOERUNG_FUNKTION);
    await srv.sql(stoerungAn("anruf_ki_kosten", imProzess.id));
    await srv.sql(stoerungAn("anruf_ki_offen", imProzess.id));
    await uebersetze(srv, imProzess);
    await erwarteFehlend(dienst, { ...NICHTS_FEHLT, ki: 1 }, "scheitern Ablegen und Vermerk, zählt die Antwort einmal");
    await einLauf(dienst);
    await erwarteFehlend(dienst, { ...NICHTS_FEHLT, ki: 2 }, "bleibt sie im Prozess, zählt der erste Minutentakt");
    await einLauf(dienst);
    await erwarteFehlend(dienst, { ...NICHTS_FEHLT, ki: 3 }, "bleibt sie im Prozess, zählt auch der zweite Minutentakt");

    await srv.sql(stoerungAus("anruf_ki_kosten"));
    await srv.sql(stoerungAus("anruf_ki_offen"));
    await einLauf(dienst);
    await srv.warteBis(t, async () => (await kiZeilen(srv, imProzess.id)) === 1);
    await erwarteFehlend(dienst, { ...NICHTS_FEHLT, ki: 3 }, "ist die Antwort nachgeholt, steigt nichts");

    await uebersetze(srv, ohneNutzung);
    await erwarteFehlend(dienst, { ...NICHTS_FEHLT, ki: 4 }, "ohne gemeldete Nutzung zählt die Antwort einmal");
    await srv.sql(stoerungAn("anruf_ki_kosten", mitVermerk.id));
    await uebersetze(srv, mitVermerk);
    await erwarteFehlend(dienst, { ...NICHTS_FEHLT, ki: 5 }, "scheitert nur das Ablegen und gelingt der Vermerk, zählt die Antwort einmal");
  });
});

const MELDUNG_SPEICHER = "[anrufkosten] quelle=speicher ";
const mitUnterstrichen = (fehlertext) => fehlertext.replace(/\s+/g, "_");

function speicherMeldungen(srv, kennung) {
  const zeilen = srv.stdout.split("\n").filter((zeile) => zeile.includes(MELDUNG_SPEICHER) && zeile.endsWith(` call=${kennung}`));
  return zeilen.map((zeile) => zeile.slice(zeile.indexOf(MELDUNG_SPEICHER)));
}

async function ersteSpeicherMeldung({ t, srv }, kennung) {
  await srv.warteBis(t, () => speicherMeldungen(srv, kennung).length > 0);
  return speicherMeldungen(srv, kennung)[0];
}

test("anrufkosten-fehlen: scheitert das Ablegen eines KI-Vermerks, nennt die Meldung den Fehlertext der Datenbank als ein Wort und den Anruf", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitDienst(t, [], async (dienst) => {
    const { srv } = dienst;
    await srv.sql(STOERUNG_FUNKTION);
    await srv.sql(stoerungAn("anruf_ki_kosten", "ki_meldung"));
    await srv.sql(VERMERK_ANLEGEN, ["ki_meldung", BOOTSTRAP_TENANT_ID, MODELL, "speicher", EINE_STUNDE_H]);

    starteMinutenlauf(srv);
    assert.equal(
      await ersteSpeicherMeldung(dienst, "ki_meldung"),
      "[anrufkosten] quelle=speicher grund=test:_Schreiben_gestoert call=ki_meldung",
      "die Meldung nennt Quelle, lesbaren Grund und Anruf",
    );
  });
});

test("anrufkosten-fehlen: scheitert das Lesen der offenen Anrufe, nennt die Meldung den Fehlertext der Datenbank als ein Wort", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitDienst(t, [], async (dienst) => {
    const { srv } = dienst;
    await srv.sql("ALTER TABLE anruf_kosten RENAME TO anruf_kosten_weg");
    const fehlertext = await srv.sql("SELECT 1 FROM anruf_kosten").then(
      () => assert.fail("Voraussetzung: der eigene Abruf auf die umbenannte Tabelle scheitert"),
      (err) => err.message,
    );
    assert.match(fehlertext, /\S\s+\S/, "Voraussetzung: der Fehlertext besteht aus mehreren Wörtern");

    starteMinutenlauf(srv);
    assert.equal(
      await ersteSpeicherMeldung(dienst, "-"),
      `[anrufkosten] quelle=speicher grund=${mitUnterstrichen(fehlertext)} call=-`,
      "die Meldung nennt Quelle und lesbaren Grund, ohne Anruf",
    );
  });
});
