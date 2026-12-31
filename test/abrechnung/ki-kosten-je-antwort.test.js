import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";

import { makeJsonMessage, text, toolUse } from "../anthropic-sse-fixtures.js";
import { starteAnbieterServer } from "../gemeinsam/anbieter-attrappe.mjs";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { dateiKontext } from "../gemeinsam/datei-kontext.js";
import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { mitGespraech, starteFertigeGespraeche } from "../gemeinsam/fertige-gespraeche.js";
import { vorspannMandantenUmgebung } from "../gemeinsam/vorspann-fahrzeug.js";
import { uebersetzungNachSchema } from "../helpers/uebersetzung-nach-schema.js";
import {
  EL_OUTBOUND_BOOT_ENV,
  TELNYX_TEST_SIGNATURE_HEADERS,
  seedCall,
  seedState,
  seedWithTelnyxNumber,
} from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufTestdatenbank } from "../pg-helpers.js";

const ZEITGRENZE_MS = 240_000;
const HTTP_OK = 200;
const AUFBEWAHRUNG_TAGE = 3650;
const ALTES_DATUM = "2020-01-01T00:00:00.000Z";
const ANRUFKOSTEN_TAKT_MS = 60_000;
const KURZER_TAKT_MS = 100;
const TAKT_MELDUNG = "[test-takt] lauf=";
const TAKT_ZEILEN = /\[test-takt\] lauf=(\d+)/g;
const LAEUFE_ZUR_SICHERHEIT = 3;
const LAEUFE_HOECHSTENS = 50;

const MODELL = "claude-sonnet-5";
const ZIEL = "+4915112345678";
const ZWEITES_ZIEL = "+4915112345679";
const ZUSAMMENFASSUNG = "Termin am Donnerstag um zehn Uhr vereinbart.";
const BRIEFING_TEXT = "Tischreservierung fuer zwei Personen.";

const NUTZUNG = Object.freeze({
  zusammenfassung: { input_tokens: 1000, output_tokens: 500 },
  uebersetzung: { input_tokens: 7, cache_creation_input_tokens: 11, cache_read_input_tokens: 7, output_tokens: 3 },
  briefing: { input_tokens: 1000, cache_creation_input_tokens: 2000, cache_read_input_tokens: 4000, output_tokens: 500 },
});
const TOKENS = Object.freeze({
  zusammenfassung: [1000, 0, 0, 500],
  uebersetzung: [7, 11, 7, 3],
  briefing: [1000, 2000, 4000, 500],
});
const ZUSAMMENFASSUNG_1000_EIN_500_AUS_MIKRO_USD = 10_500;
const UEBERSETZUNG_GERUNDET_MIKRO_USD = 109;
const BRIEFING_MIT_CACHE_MIKRO_USD = 19_200;

const ELEVENLABS_MIKRO_USD = 120_000;
const GERECHNETER_ALTBETRAG_TELNYX_MIKRO_USD = 80_200;

const TAKT_VORLADEN = [
  "const echt = globalThis.setInterval;",
  "const laeufeJeZeitgeber = [];",
  "globalThis.setInterval = (funktion, ms, ...rest) => {",
  `  if (ms !== ${ANRUFKOSTEN_TAKT_MS}) return echt(funktion, ms, ...rest);`,
  "  const nummer = laeufeJeZeitgeber.push(0) - 1;",
  "  return echt((...args) => {",
  "    const ergebnis = funktion(...args);",
  `    setImmediate(() => { laeufeJeZeitgeber[nummer] += 1; console.log("${TAKT_MELDUNG}" + Math.min(...laeufeJeZeitgeber)); });`,
  "    return ergebnis;",
  `  }, ${KURZER_TAKT_MS}, ...rest);`,
  "};",
].join("\n");

const PREIS_SCHALTER = path.join(tmpdir(), `hermes-ki-kosten-ohne-preis-${randomUUID()}`);
const PREIS_ENTFERNT = "[test-preis] entfernt";
const KONFIGURATION_URL = new URL("../../src/config.ts", import.meta.url).href;
const PREIS_VORLADEN = [
  'const { existsSync } = await import("node:fs");',
  'const { setInterval: takt } = await import("node:timers");',
  "takt(() => {",
  `  if (!existsSync(${JSON.stringify(PREIS_SCHALTER)})) return;`,
  `  if (globalThis.preisEntfernt) return;`,
  "  globalThis.preisEntfernt = true;",
  `  void import(${JSON.stringify(KONFIGURATION_URL)}).then(({ config }) => {`,
  `    delete config.llm.modelPricesUsd[${JSON.stringify(MODELL)}];`,
  `    console.log(${JSON.stringify(PREIS_ENTFERNT)});`,
  "  });",
  "}, 20).unref();",
].join("\n");

const vorladen = (...module) => ({ NODE_OPTIONS: module.map((modul) => `--import=data:text/javascript,${encodeURIComponent(modul)}`).join(" ") });

const KI_ZEILEN = `SELECT call_id, tenant_id, zweck, modell,
    eingabe_tokens::float8 AS eingabe, cache_schreib_tokens::float8 AS cache_schreib,
    cache_lese_tokens::float8 AS cache_lese, ausgabe_tokens::float8 AS ausgabe,
    kosten_mikro_usd::float8 AS kosten
  FROM anruf_ki_kosten WHERE call_id = $1 ORDER BY zweck`;
const VERMERKE = `SELECT call_id, tenant_id, zweck, modell, grund,
    eingabe_tokens::float8 AS eingabe, cache_schreib_tokens::float8 AS cache_schreib,
    cache_lese_tokens::float8 AS cache_lese, ausgabe_tokens::float8 AS ausgabe
  FROM anruf_ki_offen WHERE call_id = $1 ORDER BY zweck`;
const SICHT = `SELECT call_id, tenant_id, elevenlabs_mikro_usd::float8 AS elevenlabs, telnyx_mikro_usd::float8 AS telnyx,
    ki_mikro_usd::float8 AS ki, gesamt_mikro_usd::float8 AS gesamt
  FROM anruf_kosten_gesamt ORDER BY call_id`;
const KOSTENZEILE_ANLEGEN = `INSERT INTO anruf_kosten (call_id, tenant_id, elevenlabs_mikro_usd, telnyx_minuten, telnyx_mikro_usd)
  VALUES ($1, $2, $3, 2, $4)`;
const BRIEFING_ANLEGEN = `INSERT INTO anruf_ki_kosten (id, tenant_id, call_id, zweck, modell,
    eingabe_tokens, cache_schreib_tokens, cache_lese_tokens, ausgabe_tokens, kosten_mikro_usd)
  VALUES ($1, $2, $3, 'briefing', $4, 1000, 2000, 4000, 500, $5)`;
const ablegenVon = (tabelle, callId) => ({ tabelle, bei: "INSERT", wenn: `NEW.call_id = '${callId}'` });

const KUNDENSTAND = [
  ["SELECT row_to_json(u)::text AS z FROM usage u WHERE tenant_id = $1", "usage"],
  ["SELECT count(*)::int::text AS z FROM usage_event WHERE tenant_id = $1", "usage_event"],
  ["SELECT id || ':' || coalesce(estimated_cost_cents::text, '-') || ':' || coalesce(actual_cost_micro_cents::text, '-') AS z FROM call WHERE tenant_id = $1 ORDER BY id", "call"],
];

const ART = Object.freeze({ GUELTIG: "gueltig", LEER: "leer", OHNE_WERKZEUG: "ohneWerkzeug", OHNE_NUTZUNG: "ohneNutzung" });
const verhalten = new Map();
const uebersetzt = (ausgangstext) => `«es» ${ausgangstext}`;

function angefragteTexte(anfrage) {
  const inhalt = (anfrage.messages ?? []).map(({ content }) => (typeof content === "string" ? content : "")).join("\n");
  try {
    const wert = JSON.parse(inhalt.slice(inhalt.indexOf("["), inhalt.lastIndexOf("]") + 1));
    return Array.isArray(wert) ? wert.filter((eintrag) => typeof eintrag === "string") : [];
  } catch {
    return [];
  }
}

function zweckDer(anfrage) {
  const werkzeug = anfrage.tool_choice?.name;
  if (werkzeug === "hintergrund") return "briefing";
  return werkzeug ? "uebersetzung" : "zusammenfassung";
}

function inhaltFuer(anfrage, zweck, art) {
  if (zweck === "briefing") return [toolUse("hintergrund", { summary: BRIEFING_TEXT })];
  if (zweck === "zusammenfassung") return [text(JSON.stringify({ summary: ZUSAMMENFASSUNG, objective_achieved: true, actionItems: [] }))];
  if (art === ART.OHNE_WERKZEUG) return [text("Das kann ich nicht übersetzen.")];
  const texte = angefragteTexte(anfrage);
  return [toolUse(anfrage.tool_choice.name, { texte: uebersetzungNachSchema(anfrage, texte, (t) => (art === ART.LEER ? "" : uebersetzt(t))) })];
}

function behandle({ body, res, vermerke }) {
  const anfrage = JSON.parse(body);
  const zweck = zweckDer(anfrage);
  vermerke({ anfrage, zweck, texte: angefragteTexte(anfrage) });
  const art = angefragteTexte(anfrage).map((eintrag) => verhalten.get(eintrag)).find(Boolean) ?? ART.GUELTIG;
  const nachricht = { ...makeJsonMessage(`msg_ki_${zweck}`)(inhaltFuer(anfrage, zweck, art)), model: anfrage.model };
  if (art === ART.OHNE_NUTZUNG) delete nachricht.usage;
  else nachricht.usage = NUTZUNG[zweck];
  res.writeHead(HTTP_OK, { "content-type": "application/json" });
  res.end(JSON.stringify(nachricht));
}

const modell = await starteAnbieterServer(behandle);
after(async () => {
  rmSync(PREIS_SCHALTER, { force: true });
  await modell.close();
});

const LLM_ENV = {
  ANTHROPIC_BASE_URL: modell.url,
  ANTHROPIC_API_KEY: "test-ki-kosten-key",
  LLM_MODEL: MODELL,
  LLM_BREAKER_THRESHOLD: "1000",
  RETENTION_DAYS: String(AUFBEWAHRUNG_TAGE),
};
const ZUSAMMENFASSUNGEN_ERLAUBT = Object.freeze({ [BOOTSTRAP_TENANT_ID]: { allowSummaries: true } });

const anfragenFuer = (zweck, callText) =>
  modell.anfragen.filter((eintrag) => eintrag.zweck === zweck && (callText === undefined || eintrag.texte.includes(callText)));

const kiZeilen = async (srv, callId) => (await srv.sql(KI_ZEILEN, [callId])).rows;
const vermerke = async (srv, callId) => (await srv.sql(VERMERKE, [callId])).rows;
const kurzeVermerke = async (srv, callId) => (await vermerke(srv, callId)).map(({ grund, zweck, modell: name }) => ({ grund, zweck, modell: name }));
const sicht = async (srv) => Object.fromEntries((await srv.sql(SICHT)).rows.map(({ call_id: callId, ...werte }) => [callId, werte]));

async function kundenstand(srv) {
  const stand = {};
  for (const [abfrage, name] of KUNDENSTAND) stand[name] = (await srv.sql(abfrage, [BOOTSTRAP_TENANT_ID])).rows.map((r) => r.z);
  return stand;
}

const kiZeile = (callId, zweck, kosten) => {
  const [eingabe, cacheSchreib, cacheLese, ausgabe] = TOKENS[zweck];
  return { call_id: callId, tenant_id: BOOTSTRAP_TENANT_ID, zweck, modell: MODELL, eingabe, cache_schreib: cacheSchreib, cache_lese: cacheLese, ausgabe, kosten };
};

const sichtZeile = (ki) => ({
  tenant_id: BOOTSTRAP_TENANT_ID,
  elevenlabs: ELEVENLABS_MIKRO_USD,
  telnyx: null,
  ki,
  gesamt: ELEVENLABS_MIKRO_USD + ki,
});

const legeKostenzeileAn = (srv, callId) => srv.sql(KOSTENZEILE_ANLEGEN, [callId, BOOTSTRAP_TENANT_ID, ELEVENLABS_MIKRO_USD, GERECHNETER_ALTBETRAG_TELNYX_MIKRO_USD]);

const laeufeBisher = (srv) => Math.max(0, ...[...srv.stdout.matchAll(TAKT_ZEILEN)].map((treffer) => Number(treffer[1])));

async function warteLaeufe(t, srv, anzahl = LAEUFE_ZUR_SICHERHEIT) {
  const ziel = laeufeBisher(srv) + anzahl;
  await srv.warteBis(t, () => laeufeBisher(srv) >= ziel);
}

const ANGENOMMEN_SETZEN = `UPDATE call SET answered_at = to_char((now() - interval '90 seconds') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') WHERE id = $1`;

const laufenderAnruf = (id) =>
  mitGespraech(seedCall({
    id,
    direction: "outbound",
    twilioSid: `CA${id}`,
    from: "+4915255555555",
    to: ZIEL,
    maxDurationS: 600,
    transcript: [
      { role: "agent", text: "Guten Tag, ich rufe wegen eines Termins an.", at: ALTES_DATUM },
      { role: "user", text: "Donnerstag um zehn Uhr passt gut, ich trage Sie ein.", at: ALTES_DATUM },
    ],
  }));

async function beendeAnruf(t, srv, id) {
  await srv.sql(ANGENOMMEN_SETZEN, [id]);
  const antwort = await abrufMitFrist(`${srv.localUrl}/voice/status?callId=${id}`, {
    method: "POST",
    headers: TELNYX_TEST_SIGNATURE_HEADERS,
    body: new URLSearchParams({ CallSid: `CA${id}`, CallStatus: "completed" }),
  });
  assert.equal(antwort.status, HTTP_OK);
  await srv.warteBis(t, async () => (await srv.leseSpeicher()).notifications.some((n) => n.callId === id));
  return (await srv.leseSpeicher()).calls.find((c) => c.id === id);
}

const ANRUFE = Object.freeze({
  call_kk_uebersetzt: { summary: "Uebersetzt: Termin am Freitag bestaetigt." },
  call_kk_unbrauchbar: { summary: "Unbrauchbar: Rueckruf am Montag.", art: ART.LEER },
  call_kk_ohne_werkzeug: { summary: "Ohne Werkzeug: Schluessel liegt bereit.", art: ART.OHNE_WERKZEUG },
  call_kk_ohne_ki: { summary: "Ohne KI: Paket kommt morgen." },
  call_kk_ohne_zeile: { summary: "Ohne Kostenzeile: Angebot folgt.", ohneKostenzeile: true },
  call_kk_nutzung: { summary: "Ohne Nutzung: Lieferung verschoben.", art: ART.OHNE_NUTZUNG },
  call_kk_stoerung: { summary: "Gestoert: Rechnung wird korrigiert." },
  call_kk_nutzung_gestoert: { summary: "Ohne Nutzung und ohne Vermerk: Abholung am Samstag.", art: ART.OHNE_NUTZUNG },
  call_kk_fk: { summary: "Mandant geloescht: Termin abgesagt." },
  call_kk_fk_kontrolle: { summary: "Kontrolle: Termin verschoben." },
});
const ANRUF_OHNE_PREIS = Object.freeze({ call_kk_preis: { summary: "Ohne Preis: Tisch fuer vier reserviert." } });

const beendeterAnruf = ([id, { summary }]) =>
  seedCall({
    id,
    direction: "outbound",
    language: "de",
    to: ZIEL,
    status: "completed",
    startedAt: ALTES_DATUM,
    answeredAt: ALTES_DATUM,
    endedAt: ALTES_DATUM,
    result: { reached: "person", counterpartyAnswer: null, nextSteps: [] },
    summary,
  });

async function zusammenfassungEs(srv, callId) {
  const antwort = await abrufMitFrist(`${srv.localUrl}/api/calls/${callId}?language=es`);
  assert.equal(antwort.status, HTTP_OK);
  return (await antwort.json()).summary;
}

async function legeKostenzeilenAn(srv, anrufe) {
  for (const [id, { ohneKostenzeile }] of Object.entries(anrufe)) if (!ohneKostenzeile) await legeKostenzeileAn(srv, id);
}

const ZUSAMMENGEFASST = "call_kk_zusammenfassung";
const ZUSAMMENFASSUNG_GESTOERT = "call_kk_zusammenfassung_gestoert";

async function starteGemeinsam(kontext) {
  const laufende = [laufenderAnruf(ZUSAMMENGEFASST), laufenderAnruf(ZUSAMMENFASSUNG_GESTOERT)];
  const gespraeche = await starteFertigeGespraeche(laufende);
  kontext.after(() => gespraeche.close());
  for (const { summary, art } of Object.values(ANRUFE)) if (art) verhalten.set(summary, art);
  const dienst = await starteHermesAufTestdatenbank({
    seed: { ...seedState({ ...seedWithTelnyxNumber(), calls: [...laufende, ...Object.entries(ANRUFE).map(beendeterAnruf)] }), settings: ZUSAMMENFASSUNGEN_ERLAUBT },
    env: {
      ...LLM_ENV,
      ALLOWED_COUNTRY_CODES: "+49",
      FAKE_ORIGINATE: "true",
      ELEVENLABS_OUTBOUND_ENABLED: "false",
      PRECALL_BRIEFING_ENABLED: "false",
      ...vorladen(TAKT_VORLADEN),
      ...gespraeche.env,
    },
  });
  kontext.after(() => dienst.stop());
  await legeKostenzeilenAn(dienst, { [ZUSAMMENGEFASST]: {}, ...ANRUFE });
  await dienst.sql(BRIEFING_ANLEGEN, ["ki_test_briefing", BOOTSTRAP_TENANT_ID, "call_kk_stoerung", MODELL, BRIEFING_MIT_CACHE_MIKRO_USD]);
  return dienst;
}

const gemeinsam = await starteGemeinsam(dateiKontext());

async function bisGelesen(t, srv, { lies, erfuellt }) {
  const spaetestens = laeufeBisher(srv) + LAEUFE_HOECHSTENS;
  const { gelesen } = await srv.warteBis(t, async () => {
    const stand = await lies();
    return erfuellt(stand) || laeufeBisher(srv) >= spaetestens ? { gelesen: stand } : null;
  });
  return gelesen;
}

const bisAbgelegt = (t, srv, callId) => bisGelesen(t, srv, { lies: () => kiZeilen(srv, callId), erfuellt: (zeilen) => zeilen.length > 0 });

test("ki-kosten: die Zusammenfassung steht mit ihrem Betrag am Anruf, und die Sicht zählt sie in die Gesamtsumme", { timeout: ZEITGRENZE_MS }, async (t) => {
  const beendet = await beendeAnruf(t, gemeinsam, ZUSAMMENGEFASST);

  assert.equal(beendet.summary, ZUSAMMENFASSUNG, "die Zusammenfassung des Modells steht unverändert am Anruf");
  assert.deepEqual(
    await bisAbgelegt(t, gemeinsam, ZUSAMMENGEFASST),
    [kiZeile(ZUSAMMENGEFASST, "zusammenfassung", ZUSAMMENFASSUNG_1000_EIN_500_AUS_MIKRO_USD)],
    "1000 Eingabe- und 500 Ausgabe-Tokens bei 3 und 15 USD je Million kosten 10500 Mikro-USD",
  );
  assert.deepEqual((await sicht(gemeinsam))[ZUSAMMENGEFASST], sichtZeile(ZUSAMMENFASSUNG_1000_EIN_500_AUS_MIKRO_USD), "die Sicht zeigt die Zusammenfassung als ki_mikro_usd und in der Gesamtsumme");
});

test("ki-kosten: scheitern Ablegen und Vermerk der Zusammenfassung, bekommt der Kunde sie trotzdem, und nach der Störung holt der Prozess den Betrag einmal nach, ohne neuen KI-Aufruf und ohne Buchung beim Kunden", { timeout: ZEITGRENZE_MS }, async (t) => {
  const id = ZUSAMMENFASSUNG_GESTOERT;
  const ablegenGestoert = await stoereDatenbank(t, gemeinsam.sql, ablegenVon("anruf_ki_kosten", id));
  const vermerkGestoert = await stoereDatenbank(t, gemeinsam.sql, ablegenVon("anruf_ki_offen", id));
  const beendet = await beendeAnruf(t, gemeinsam, id);
  assert.equal(beendet.summary, ZUSAMMENFASSUNG, "scheitert das Ablegen, steht die Zusammenfassung trotzdem unverändert am Anruf");
  await warteLaeufe(t, gemeinsam);
  assert.deepEqual(await kiZeilen(gemeinsam, id), [], "solange Ablegen und Vermerk scheitern, steht keine Zeile");
  const anfragenVorher = anfragenFuer("zusammenfassung").length;
  const vorher = await kundenstand(gemeinsam);

  await ablegenGestoert.beheben();
  await vermerkGestoert.beheben();
  const nachgeholt = await bisAbgelegt(t, gemeinsam, id);
  await warteLaeufe(t, gemeinsam);

  assert.deepEqual(
    await kiZeilen(gemeinsam, id),
    [kiZeile(id, "zusammenfassung", ZUSAMMENFASSUNG_1000_EIN_500_AUS_MIKRO_USD)],
    `nach der Störung steht die Antwort aus dem Prozess genau einmal da: ${JSON.stringify(nachgeholt)}`,
  );
  assert.deepEqual(await vermerke(gemeinsam, id), [], "nach dem Nachholen bleibt kein Vermerk");
  assert.equal(anfragenFuer("zusammenfassung").length, anfragenVorher, "das Nachholen ruft die KI nicht erneut auf");
  assert.deepEqual(await kundenstand(gemeinsam), vorher, "das Nachholen bucht nichts in Nutzung oder Kostendecke");
});

test("ki-kosten: die Übersetzung über die Lese-Route steht mit ihrem Betrag einmal am Anruf und bucht nichts beim Kunden; die Sicht zeigt jeden Anruf mit den Beträgen, die da sind", { timeout: ZEITGRENZE_MS }, async () => {
  const vorher = await kundenstand(gemeinsam);

  for (const id of ["call_kk_uebersetzt", "call_kk_ohne_zeile"])
    assert.equal(await zusammenfassungEs(gemeinsam, id), uebersetzt(ANRUFE[id].summary), `${id}: die Übersetzung kommt unverändert`);
  assert.equal(await zusammenfassungEs(gemeinsam, "call_kk_uebersetzt"), uebersetzt(ANRUFE.call_kk_uebersetzt.summary));
  assert.equal(anfragenFuer("uebersetzung", ANRUFE.call_kk_uebersetzt.summary).length, 1, "die vorhandene Übersetzung fragt das Modell nicht erneut");

  for (const id of ["call_kk_uebersetzt", "call_kk_ohne_zeile"])
    assert.deepEqual(await kiZeilen(gemeinsam, id), [kiZeile(id, "uebersetzung", UEBERSETZUNG_GERUNDET_MIKRO_USD)], `${id}: genau eine Zeile uebersetzung, auf ganze Mikro-USD gerundet`);
  const stand = await sicht(gemeinsam);
  assert.deepEqual(stand.call_kk_uebersetzt, sichtZeile(UEBERSETZUNG_GERUNDET_MIKRO_USD), "die Übersetzung kommt nach der Kostenzeile und zählt trotzdem");
  assert.deepEqual(stand.call_kk_ohne_ki, sichtZeile(0), "ohne KI-Antworten ist ki_mikro_usd 0");
  assert.deepEqual(
    stand.call_kk_ohne_zeile,
    { tenant_id: BOOTSTRAP_TENANT_ID, elevenlabs: null, telnyx: null, ki: UEBERSETZUNG_GERUNDET_MIKRO_USD, gesamt: UEBERSETZUNG_GERUNDET_MIKRO_USD },
    "ohne Betrag von ElevenLabs zeigt die Sicht die Kosten der Übersetzung allein",
  );
  assert.deepEqual(await kundenstand(gemeinsam), vorher, "die Übersetzung bucht nichts in Nutzung, Kostendecke oder die Kosten des Anrufs");
});

for (const { fall, id } of [
  { fall: "Liefert die KI eine leere Übersetzung", id: "call_kk_unbrauchbar" },
  { fall: "Antwortet die KI ohne Werkzeugaufruf", id: "call_kk_ohne_werkzeug" },
])
  test(`ki-kosten: ${fall}, kommt die Zusammenfassung in der gespeicherten Sprache, und der Betrag der Antwort steht trotzdem am Anruf`, { timeout: ZEITGRENZE_MS }, async () => {
    assert.equal(await zusammenfassungEs(gemeinsam, id), ANRUFE[id].summary);

    assert.deepEqual(await kiZeilen(gemeinsam, id), [kiZeile(id, "uebersetzung", UEBERSETZUNG_GERUNDET_MIKRO_USD)]);
  });

test("ki-kosten: meldet der Anbieter keine Nutzung, kommt die Übersetzung unverändert, und statt eines Betrags steht ein Vermerk mit Grund nutzung", { timeout: ZEITGRENZE_MS }, async () => {
  const id = "call_kk_nutzung";
  assert.equal(await zusammenfassungEs(gemeinsam, id), uebersetzt(ANRUFE[id].summary));

  assert.deepEqual(await kiZeilen(gemeinsam, id), [], "meldet der Anbieter keine Nutzung, steht keine Zeile in anruf_ki_kosten");
  assert.deepEqual(await kurzeVermerke(gemeinsam, id), [{ grund: "nutzung", zweck: "uebersetzung", modell: MODELL }]);
  assert.deepEqual((await sicht(gemeinsam))[id], sichtZeile(0), "mit Vermerk nutzung bleiben die übrigen Beträge des Anrufs sichtbar");
});

test("ki-kosten: scheitert nur das Ablegen einer Übersetzung, steht ein Vermerk mit Modell und Tokens, und nach der Störung legt der Lauf den Betrag genau einmal ab, ohne Buchung beim Kunden", { timeout: ZEITGRENZE_MS }, async (t) => {
  const id = "call_kk_stoerung";
  const vorher = await kundenstand(gemeinsam);
  const ablegenGestoert = await stoereDatenbank(t, gemeinsam.sql, ablegenVon("anruf_ki_kosten", id));
  assert.equal(await zusammenfassungEs(gemeinsam, id), uebersetzt(ANRUFE[id].summary), "scheitert das Ablegen, kommt die Übersetzung unverändert");
  const [eingabe, cacheSchreib, cacheLese, ausgabe] = TOKENS.uebersetzung;
  assert.deepEqual(
    await vermerke(gemeinsam, id),
    [{ call_id: id, tenant_id: BOOTSTRAP_TENANT_ID, zweck: "uebersetzung", modell: MODELL, grund: "speicher", eingabe, cache_schreib: cacheSchreib, cache_lese: cacheLese, ausgabe }],
    "scheitert das Schreiben in anruf_ki_kosten, steht ein Vermerk mit Modell und Tokens",
  );
  await warteLaeufe(t, gemeinsam);
  const mitVermerk = await sicht(gemeinsam);
  assert.deepEqual(mitVermerk[id], sichtZeile(BRIEFING_MIT_CACHE_MIKRO_USD), "solange der Vermerk besteht, zählt die Sicht nur die abgelegte Antwort");
  assert.deepEqual(mitVermerk.call_kk_ohne_ki, sichtZeile(0), "andere Anrufe desselben Kunden zeigt die Sicht weiter");

  await ablegenGestoert.beheben();
  await bisGelesen(t, gemeinsam, { lies: () => vermerke(gemeinsam, id), erfuellt: (offene) => offene.length === 0 });
  await warteLaeufe(t, gemeinsam);

  assert.deepEqual(
    await kiZeilen(gemeinsam, id),
    [kiZeile(id, "briefing", BRIEFING_MIT_CACHE_MIKRO_USD), kiZeile(id, "uebersetzung", UEBERSETZUNG_GERUNDET_MIKRO_USD)],
    "der Lauf legt die Antwort aus dem Vermerk genau einmal ab",
  );
  assert.deepEqual((await sicht(gemeinsam))[id], sichtZeile(BRIEFING_MIT_CACHE_MIKRO_USD + UEBERSETZUNG_GERUNDET_MIKRO_USD), "nach dem Nachholen zeigt die Sicht die Summe beider Antworten");
  assert.deepEqual(await kundenstand(gemeinsam), vorher, "Ablegen, Vermerk und Nachholen buchen nichts in Nutzung, Kostendecke oder die Kosten des Anrufs");
});

test("ki-kosten: meldet der Anbieter keine Nutzung und scheitert der Vermerk, holt der Prozess den Vermerk nach und legt nie eine Zeile mit 0 Kosten ab", { timeout: ZEITGRENZE_MS }, async (t) => {
  const id = "call_kk_nutzung_gestoert";
  const vermerkGestoert = await stoereDatenbank(t, gemeinsam.sql, ablegenVon("anruf_ki_offen", id));

  assert.equal(await zusammenfassungEs(gemeinsam, id), uebersetzt(ANRUFE[id].summary), "scheitert der Vermerk, kommt die Übersetzung unverändert");
  assert.deepEqual(await vermerke(gemeinsam, id), [], "Voraussetzung: der Vermerk ist gescheitert");
  await warteLaeufe(t, gemeinsam);
  assert.deepEqual(await kiZeilen(gemeinsam, id), [], "eine Antwort ohne gemeldete Nutzung wird beim Nachholen nicht als Zeile mit 0 Kosten abgelegt");

  await vermerkGestoert.beheben();
  await bisGelesen(t, gemeinsam, { lies: () => vermerke(gemeinsam, id), erfuellt: (offene) => offene.length > 0 });
  await warteLaeufe(t, gemeinsam);
  assert.deepEqual(
    await kurzeVermerke(gemeinsam, id),
    [{ grund: "nutzung", zweck: "uebersetzung", modell: MODELL }],
    "nach der Störung steht genau ein Vermerk mit grund nutzung, und kein Lauf löst ihn auf",
  );
  assert.deepEqual(await kiZeilen(gemeinsam, id), [], "auch nach der Störung steht keine Zeile in anruf_ki_kosten");
  assert.deepEqual((await sicht(gemeinsam))[id], sichtZeile(0), "die Sicht zählt für die Antwort ohne gemeldete Nutzung nichts");
});

const MANDANT_GELOESCHT = "call_kk_fk";
const KONTROLLE = "call_kk_fk_kontrolle";
const FREMDSCHLUESSEL_STOERUNG = `CREATE OR REPLACE FUNCTION test_ki_mandant_geloescht() RETURNS trigger LANGUAGE plpgsql AS $$
  BEGIN
    IF NEW.call_id = '${MANDANT_GELOESCHT}' THEN RAISE EXCEPTION 'test: Mandant geloescht' USING ERRCODE = 'foreign_key_violation';
    ELSE RAISE EXCEPTION 'test: Schreiben gestoert'; END IF;
  END $$`;
const fremdschluesselAn = (tabelle) =>
  `CREATE TRIGGER test_mandant_geloescht_${tabelle} BEFORE INSERT ON ${tabelle} FOR EACH ROW
    WHEN (NEW.call_id IN ('${MANDANT_GELOESCHT}', '${KONTROLLE}')) EXECUTE FUNCTION test_ki_mandant_geloescht()`;
const fremdschluesselAus = (tabelle) => `DROP TRIGGER IF EXISTS test_mandant_geloescht_${tabelle} ON ${tabelle}`;

test("ki-kosten: scheitern Ablegen und Vermerk, weil der Mandant gelöscht ist (23503), verwirft der Prozess die Antwort, statt sie nachzuholen", { timeout: ZEITGRENZE_MS }, async (t) => {
  const wiederSchreibbar = async () => {
    for (const tabelle of ["anruf_ki_kosten", "anruf_ki_offen"]) await gemeinsam.sql(fremdschluesselAus(tabelle));
  };
  t.after(wiederSchreibbar);
  await gemeinsam.sql(FREMDSCHLUESSEL_STOERUNG);
  await gemeinsam.sql(fremdschluesselAn("anruf_ki_kosten"));
  await gemeinsam.sql(fremdschluesselAn("anruf_ki_offen"));

  for (const id of [MANDANT_GELOESCHT, KONTROLLE]) {
    const { summary } = ANRUFE[id];
    assert.equal(await zusammenfassungEs(gemeinsam, id), uebersetzt(summary), `${id}: scheitern Ablegen und Vermerk, kommt die Übersetzung unverändert`);
    assert.deepEqual(await kiZeilen(gemeinsam, id), [], `Voraussetzung: ${id} hat keine Zeile, das Ablegen ist gescheitert`);
    assert.deepEqual(await vermerke(gemeinsam, id), [], `Voraussetzung: ${id} hat keinen Vermerk, der Vermerk ist gescheitert`);
    assert.equal(anfragenFuer("uebersetzung", summary).length, 1, `Voraussetzung: ${id} hat die KI genau einmal angefragt`);
  }

  await wiederSchreibbar();
  assert.deepEqual(
    await bisAbgelegt(t, gemeinsam, KONTROLLE),
    [kiZeile(KONTROLLE, "uebersetzung", UEBERSETZUNG_GERUNDET_MIKRO_USD)],
    "Voraussetzung: das Nachholen hat die Kontrollantwort abgelegt",
  );
  await warteLaeufe(t, gemeinsam);
  assert.deepEqual(await kiZeilen(gemeinsam, MANDANT_GELOESCHT), [], "eine Antwort für einen gelöschten Mandanten wird verworfen und nie nachgeholt");
  assert.deepEqual(await vermerke(gemeinsam, MANDANT_GELOESCHT), [], "für einen gelöschten Mandanten bleibt kein Vermerk");
});

async function starteEigenes(t, optionen) {
  const srv = await starteHermesAufTestdatenbank(optionen);
  t.after(() => srv.stop());
  return srv;
}

test("ki-kosten: fehlt der Preis des Modells, kommt die Übersetzung unverändert, und statt eines Ersatzpreises steht ein Vermerk mit Grund preis", { timeout: ZEITGRENZE_MS }, async (t) => {
  const id = "call_kk_preis";
  const seed = { ...seedState({ calls: Object.entries(ANRUF_OHNE_PREIS).map(beendeterAnruf) }), settings: ZUSAMMENFASSUNGEN_ERLAUBT };
  const srv = await starteEigenes(t, { seed, env: { ...LLM_ENV, ...vorladen(PREIS_VORLADEN) } });
  await legeKostenzeilenAn(srv, ANRUF_OHNE_PREIS);
  const vorher = await kundenstand(srv);
  writeFileSync(PREIS_SCHALTER, "");
  await srv.warteBis(t, () => srv.stdout.includes(PREIS_ENTFERNT));

  assert.equal(await zusammenfassungEs(srv, id), uebersetzt(ANRUF_OHNE_PREIS[id].summary));

  assert.deepEqual(await kiZeilen(srv, id), [], "ohne Modellpreis wird kein Ersatzpreis genommen und keine Zeile geschrieben");
  assert.deepEqual(await kurzeVermerke(srv, id), [{ grund: "preis", zweck: "uebersetzung", modell: MODELL }]);
  assert.deepEqual((await sicht(srv))[id], sichtZeile(0), "mit Vermerk preis bleiben die übrigen Beträge des Anrufs sichtbar");
  assert.deepEqual(await kundenstand(srv), vorher, "der Vermerk bucht nichts beim Kunden");
});

const BRIEFING_ENV = {
  ...LLM_ENV,
  ...vorspannMandantenUmgebung([BOOTSTRAP_TENANT_ID]),
  ALLOWED_COUNTRY_CODES: "*",
  ...EL_OUTBOUND_BOOT_ENV,
  ELEVENLABS_OPENING_LINE_LLM_ENABLED: "false",
  PRECALL_BRIEFING_ENABLED: "true",
  ASSISTANT_CONTEXT_ENABLED: "true",
};

const starteAnruf = (srv, to) =>
  abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ to, objective: "Tisch reservieren", opening_sentence: "Es geht um Folgendes: Tisch reservieren.", briefing: "zu zweit" }),
  });

test("ki-kosten: das Vorab-Briefing von place_call steht mit der Kennung des angelegten Anrufs; scheitert das Ablegen, bleibt das Briefing", { timeout: ZEITGRENZE_MS }, async (t) => {
  const seed = seedState({ tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active", ownerName: "Jonas Beispiel" }] });
  const srv = await starteEigenes(t, { seed, env: BRIEFING_ENV });
  const antwort = await starteAnruf(srv, ZIEL);
  assert.equal(antwort.status, HTTP_OK);
  const anruf = (await srv.leseSpeicher()).calls.find((c) => c.to === ZIEL);
  assert.equal(anruf?.context?.summary, BRIEFING_TEXT, "das Briefing steht unverändert am Anruf");
  assert.deepEqual(
    await kiZeilen(srv, anruf.id),
    [kiZeile(anruf.id, "briefing", BRIEFING_MIT_CACHE_MIKRO_USD)],
    "das Briefing steht mit der Kennung des angelegten Anrufs, alle vier Token-Arten bepreist",
  );

  const ablegenGestoert = await stoereDatenbank(t, srv.sql, { tabelle: "anruf_ki_kosten", bei: "INSERT" });
  const vermerkGestoert = await stoereDatenbank(t, srv.sql, { tabelle: "anruf_ki_offen", bei: "INSERT" });
  const gestoert = await starteAnruf(srv, ZWEITES_ZIEL);
  assert.equal(gestoert.status, HTTP_OK, "scheitern Ablegen und Vermerk, startet der Anruf trotzdem");
  const zweiter = (await srv.leseSpeicher()).calls.find((c) => c.to === ZWEITES_ZIEL);
  assert.equal(zweiter?.context?.summary, BRIEFING_TEXT, "scheitern Ablegen und Vermerk, steht das Briefing unverändert am Anruf");
  await ablegenGestoert.beheben();
  await vermerkGestoert.beheben();
});
