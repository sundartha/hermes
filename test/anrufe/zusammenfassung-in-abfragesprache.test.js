import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { config } from "../../src/config.ts";
import { maskRestrictedText } from "../../src/sperrdaten/restricted-data.ts";
import { makeJsonMessage, text, toolUse } from "../anthropic-sse-fixtures.js";
import { starteAnbieterServer } from "../gemeinsam/anbieter-attrappe.mjs";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { saeeBestand } from "../gemeinsam/pglite-bestand.js";
import { uebersetzungNachSchema } from "../helpers/uebersetzung-nach-schema.js";
import { readToolResult, seedCall, seedState, startIdp, toolCall } from "../helpers.js";
import { makePgTestStore, starteHermesAufPglite } from "../pg-helpers.js";

const ZEITGRENZE_MS = 180_000;
const HTTP_OK = 200;
const HTTP_FEHLER = 500;
const AUFBEWAHRUNG_TAGE = 3650;
const LAENGST_ABGELAUFEN = "2000-01-01T00:00:00.000Z";
const SPRACHCODE_IN_ANWEISUNG = /"([a-z]{2,3}(?:-[A-Za-z0-9]+)*)"/;
const TABELLE = "zusammenfassung_uebersetzt";

const MANDANT = Object.freeze({ id: "t_zf_7884_a", sub: "sub-zf-7884-a" });
const OHNE_ZUSAMMENFASSUNGEN = Object.freeze({ id: "t_zf_7884_b", sub: "sub-zf-7884-b" });
const ZIEL = "+4915112347884";
const ANGENOMMEN_UM = "2026-12-09T09:00:00.000Z";
const BEENDET_UM = "2026-12-09T09:05:00.000Z";
const KARTENNUMMER = "4111 1111 1111 1111";
const KARTENNUMMER_MASKIERT = "****1111";

const MODELL = Object.freeze({
  GUELTIG: "gueltig",
  FEHLER: "fehler",
  OHNE_WERKZEUG: "ohneWerkzeug",
  LEERER_TEXT: "leererText",
  SCHWEIGT: "schweigt",
  FREMDES_WERKZEUG: "fremdesWerkzeug",
});

const FREMDER_WERKZEUGNAME = "anderes_werkzeug";

const TRANSKRIPT = Object.freeze([
  { role: "agent", text: "Guten Tag, hier spricht die KI-Assistentin von Jonas Beispiel.", at: ANGENOMMEN_UM },
  { role: "caller", text: "Praxis Doktor Sonnenschein, Schwester Hilde am Apparat.", at: ANGENOMMEN_UM },
  { role: "agent", text: "Ich moechte einen Termin fuer naechste Woche vereinbaren.", at: ANGENOMMEN_UM },
]);

const ANRUFE = Object.freeze({
  deutsch: { summary: "Termin am Donnerstag um zehn Uhr vereinbart." },
  ohneSprache: { summary: "Ohne Sprachangabe: Rueckruf am Montag zugesagt.", language: "" },
  oesterreich: { summary: "Aus Wien: Unterlagen werden per Post geschickt.", language: "de-AT" },
  gleichzeitig: { summary: "Gleichzeitig abgefragt: Angebot kommt bis Freitag." },
  zweiterAnruf: { summary: "Zweiter Anruf: Lieferung verschiebt sich um eine Woche." },
  transkript: { summary: "Transkript bleibt: Die Praxis ruft zurueck.", transcript: TRANSKRIPT },
  karte: { summary: `Bezahlt mit der Karte ${KARTENNUMMER}, Beleg folgt.` },
  nichtAusgewertet: { summary: "Noch nicht ausgewertet: Gespraech ueber die Rechnung.", result: null },
  altErreicht: { summary: "Alter Anruf: Reservierung bestaetigt.", result: null },
  altVerfehlt: { summary: "Alter Anruf: Werkstatt hatte geschlossen.", result: null },
  fehler: { summary: "Modell gestoert: Antwort mit Fehler." },
  ohneWerkzeug: { summary: "Modell gestoert: Antwort ohne Werkzeugaufruf." },
  leererText: { summary: "Modell gestoert: Antwort mit leerem Text." },
  schweigt: { summary: "Modell gestoert: keine Antwort in der Frist." },
  abgelaufen: { summary: "Abgelaufen: Termin wurde abgesagt." },
  frisch: { summary: "Nicht abgelaufen: Termin bleibt bestehen." },
  fremd: { summary: "Mandant ohne Zusammenfassungen: Paket ist angekommen.", tenantId: OHNE_ZUSAMMENFASSUNGEN.id },
  leer: { summary: "" },
  ohne: { summary: null },
  fremdesWerkzeug: { summary: "Fremdes Werkzeug: Abholung am Mittwoch bestaetigt." },
});

const kennung = (name) => `call_7884_${name}`;
const zusammenfassungVon = (name) => ANRUFE[name].summary;

const beendeterAnruf = ([name, { tenantId = MANDANT.id, transcript = [], ...felder }]) =>
  seedCall({
    id: kennung(name),
    tenantId,
    direction: "outbound",
    language: "de",
    to: ZIEL,
    status: "completed",
    startedAt: ANGENOMMEN_UM,
    answeredAt: ANGENOMMEN_UM,
    endedAt: BEENDET_UM,
    result: { reached: "person", counterpartyAnswer: null, nextSteps: [] },
    transcript,
    ...felder,
  });

const uebersetzt = (ausgangstext, sprache) => `«${sprache}» ${ausgangstext}`;

const textDerAnweisung = (system) => (Array.isArray(system) ? system.map((teil) => String(teil?.text ?? "")).join("\n") : String(system ?? ""));

function angefragteTexte(anfrage) {
  const inhalt = (anfrage.messages ?? [])
    .map(({ content }) => (typeof content === "string" ? content : (content ?? []).map((teil) => teil?.text ?? "").join("")))
    .join("\n");
  try {
    const wert = JSON.parse(inhalt.slice(inhalt.indexOf("["), inhalt.lastIndexOf("]") + 1));
    return Array.isArray(wert) ? wert.filter((eintrag) => typeof eintrag === "string") : [];
  } catch {
    return [];
  }
}

const verhalten = new Map();
const gehalten = { aktiv: false, wartend: [] };
const offeneAntworten = [];

const FEHLERANTWORT = JSON.stringify({ type: "error", error: { type: "api_error", message: "kaputt" } });

const zielspracheIn = (anfrage) => SPRACHCODE_IN_ANWEISUNG.exec(textDerAnweisung(anfrage.system))?.[1] ?? "unbekannt";

function modellAntwort(anfrage, art, texte) {
  const sprache = zielspracheIn(anfrage);
  const werkzeugName = anfrage.tool_choice?.name ?? anfrage.tools?.[0]?.name;
  const nachricht = makeJsonMessage("msg_7884_uebersetzung");
  if (art === MODELL.OHNE_WERKZEUG || !werkzeugName) return nachricht([text(texte.map((eintrag) => uebersetzt(eintrag, sprache)).join("\n"))]);
  const antworten = uebersetzungNachSchema(anfrage, texte, (eintrag) => (art === MODELL.LEERER_TEXT ? "" : uebersetzt(eintrag, sprache)));
  return nachricht([toolUse(art === MODELL.FREMDES_WERKZEUG ? FREMDER_WERKZEUGNAME : werkzeugName, { texte: antworten })]);
}

function beantworte({ anfrage, res }) {
  const texte = angefragteTexte(anfrage);
  const art = texte.map((eintrag) => verhalten.get(eintrag)).find(Boolean) ?? MODELL.GUELTIG;
  if (art === MODELL.SCHWEIGT) return offeneAntworten.push(res);
  if (art === MODELL.FEHLER) {
    res.writeHead(HTTP_FEHLER, { "content-type": "application/json" });
    return res.end(FEHLERANTWORT);
  }
  res.writeHead(HTTP_OK, { "content-type": "application/json" });
  return res.end(JSON.stringify(modellAntwort(anfrage, art, texte)));
}

function behandle({ body, res, vermerke }) {
  const anfrage = JSON.parse(body);
  vermerke({ anfrage, roh: body });
  if (gehalten.aktiv) return gehalten.wartend.push(() => beantworte({ anfrage, res }));
  return beantworte({ anfrage, res });
}

function freigeben() {
  gehalten.aktiv = false;
  for (const beantworten of gehalten.wartend.splice(0)) beantworten();
}

let modell;
let idp;
const lage = { srv: null };

function bestand() {
  const gesaet = seedState({
    tenants: [
      { id: MANDANT.id, idpSubject: MANDANT.sub, status: "active", ownerName: "Jonas Beispiel" },
      { id: OHNE_ZUSAMMENFASSUNGEN.id, idpSubject: OHNE_ZUSAMMENFASSUNGEN.sub, status: "active", ownerName: "Ohne Zusammenfassungen" },
    ],
    calls: Object.entries(ANRUFE).map(beendeterAnruf),
  });
  return { ...gesaet, settings: { [MANDANT.id]: { allowSummaries: true }, [OHNE_ZUSAMMENFASSUNGEN.id]: { allowSummaries: false } } };
}

before(async () => {
  idp = await startIdp();
  modell = await starteAnbieterServer(behandle);
  lage.srv = await starteHermesAufPglite({
    env: {
      MCP_AUTH: "oauth",
      OAUTH_ISSUER_URL: idp.issuer,
      MULTI_TENANT: "true",
      MCP_UI_ENABLED: "true",
      ANTHROPIC_BASE_URL: modell.url,
      ANTHROPIC_API_KEY: "test-7884-key",
      LLM_BREAKER_THRESHOLD: "1000",
      RETENTION_DAYS: String(AUFBEWAHRUNG_TAGE),
    },
    seed: bestand(),
  });
}, { timeout: ZEITGRENZE_MS });

after(async () => {
  freigeben();
  for (const antwort of offeneAntworten.splice(0)) antwort.destroy();
  await lage.srv?.stop();
  await modell?.close();
  await idp?.close();
});

const werkzeugFuer = (sub) => async (name, args) => {
  const anfrage = {
    method: "POST",
    headers: {
      "content-type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: `Bearer ${await idp.sign({ sub })}`,
    },
    body: JSON.stringify(toolCall(name, args)),
  };
  return readToolResult(await abrufMitFrist(`${lage.srv.localUrl}/mcp`, anfrage));
};

async function ergebnisIn(name, sprache, sub = MANDANT.sub) {
  const ergebnis = await werkzeugFuer(sub)("get_call_result", { call_id: kennung(name), language: sprache });
  assert.notEqual(ergebnis.isError, true, JSON.stringify(ergebnis));
  return ergebnis;
}

const zusammenfassungIn = async (name, sprache, sub) => (await ergebnisIn(name, sprache, sub)).structuredContent.result_summary;

const anfragenZu = (name) => {
  const gesendet = maskRestrictedText(zusammenfassungVon(name));
  return modell.anfragen.filter(({ anfrage }) => angefragteTexte(anfrage).includes(gesendet));
};

async function gespeicherteUebersetzungen(name) {
  const { rows: tabelle } = await lage.srv.sql("SELECT to_regclass($1) AS gefunden", [TABELLE]);
  assert.ok(tabelle[0]?.gefunden, `die Tabelle ${TABELLE} fuer die uebersetzten Zusammenfassungen ist angelegt`);
  const { rows } = await lage.srv.sql(`SELECT sprache, texte FROM ${TABELLE} WHERE call_id = $1 ORDER BY sprache`, [kennung(name)]);
  return rows;
}

test("Kriterium 1: ein deutscher Anruf, abgefragt in de, liefert die gespeicherte Zusammenfassung ohne Modellanfrage und ohne gespeicherte Uebersetzung", async () => {
  assert.equal(await zusammenfassungIn("deutsch", "de"), zusammenfassungVon("deutsch"));
  assert.equal(anfragenZu("deutsch").length, 0, "in der Auftragssprache wird das Modell nicht gefragt");
  assert.deepEqual(await gespeicherteUebersetzungen("deutsch"), [], "in der Auftragssprache wird nichts gespeichert");
});

test("Kriterium 2: ein Anruf in de-AT, abgefragt in de, liefert die Zusammenfassung unveraendert ohne Modellanfrage", async () => {
  assert.equal(await zusammenfassungIn("oesterreich", "de"), zusammenfassungVon("oesterreich"), "oesterreich: die Zusammenfassung bleibt unveraendert");
  assert.equal(anfragenZu("oesterreich").length, 0, "oesterreich: gleiche Sprache nach der Regel der Erzeugung, das Modell wird nicht gefragt");
  assert.deepEqual(await gespeicherteUebersetzungen("oesterreich"), [], "oesterreich: nichts gespeichert");
});

test("Kriterium 2 (Rueckfall Englisch): ein Anruf mit leerer Sprachangabe gilt als englisch, in en unveraendert ohne Modellanfrage, in de uebersetzt", async () => {
  assert.equal(await zusammenfassungIn("ohneSprache", "en"), zusammenfassungVon("ohneSprache"), "in en bleibt die Zusammenfassung eines Anrufs ohne Sprache unveraendert");
  assert.equal(anfragenZu("ohneSprache").length, 0, "in en wird das Modell fuer einen Anruf ohne Sprache nicht gefragt, die Quellsprache gilt als en");
  assert.deepEqual(await gespeicherteUebersetzungen("ohneSprache"), [], "in en wird nichts gespeichert");
  const erwartet = uebersetzt(zusammenfassungVon("ohneSprache"), "de");
  assert.equal(await zusammenfassungIn("ohneSprache", "de"), erwartet, "in de wird die Zusammenfassung eines Anrufs ohne Sprache uebersetzt");
  assert.equal(anfragenZu("ohneSprache").length, 1, "fuer de wird das Modell genau einmal gefragt");
  assert.deepEqual(await gespeicherteUebersetzungen("ohneSprache"), [{ sprache: "de", texte: { [zusammenfassungVon("ohneSprache")]: erwartet } }]);
});

test("Kriterium 3: in es wird die Zusammenfassung einmal uebersetzt, gespeichert und danach auch nach dem Neustart aus der Datenbank geliefert", { timeout: ZEITGRENZE_MS }, async () => {
  const erwartet = uebersetzt(zusammenfassungVon("deutsch"), "es");
  assert.equal(await zusammenfassungIn("deutsch", "es"), erwartet, "result_summary ist die Uebersetzung des Modells, nicht der deutsche Text");
  assert.equal(await zusammenfassungIn("deutsch", "es"), erwartet, "der zweite Abruf liefert denselben Text");
  lage.srv = await lage.srv.neustart();
  assert.equal(await zusammenfassungIn("deutsch", "es"), erwartet, "nach dem Neustart kommt dieselbe Uebersetzung aus der Datenbank");
  const anfragen = anfragenZu("deutsch");
  assert.equal(anfragen.length, 1, "fuer es wird das Modell insgesamt genau einmal gefragt");
  assert.equal(zielspracheIn(anfragen[0].anfrage), "es", "die Systemanweisung nennt es als Zielsprache");
  assert.deepEqual(await gespeicherteUebersetzungen("deutsch"), [{ sprache: "es", texte: { [zusammenfassungVon("deutsch")]: erwartet } }]);
});

test("Kriterium 4: zwei gleichzeitige Abrufe in fr loesen genau eine Modellanfrage aus und liefern dieselbe Uebersetzung", { timeout: ZEITGRENZE_MS }, async (t) => {
  gehalten.aktiv = true;
  const abrufe = Promise.all([zusammenfassungIn("gleichzeitig", "fr"), zusammenfassungIn("gleichzeitig", "fr")]);
  const beendet = { ja: false };
  void abrufe.finally(() => {
    beendet.ja = true;
    modell.ereignisse.emit("aenderung");
  }).catch(() => undefined);
  try {
    await lage.srv.warteBis(t, () => beendet.ja || anfragenZu("gleichzeitig").length > 0, [modell.ereignisse]);
  } finally {
    freigeben();
  }
  const erwartet = uebersetzt(zusammenfassungVon("gleichzeitig"), "fr");
  assert.deepEqual(await abrufe, [erwartet, erwartet], "beide Abrufe liefern die Uebersetzung in fr");
  assert.equal(anfragenZu("gleichzeitig").length, 1, "gleichzeitige Abrufe teilen sich eine Modellanfrage");
});

const STOERUNGEN = Object.freeze([
  ["fehler", MODELL.FEHLER, "das Modell antwortet mit Fehler"],
  ["ohneWerkzeug", MODELL.OHNE_WERKZEUG, "das Modell antwortet ohne Werkzeugaufruf"],
  ["leererText", MODELL.LEERER_TEXT, "das Modell antwortet mit leerem Text"],
  ["schweigt", MODELL.SCHWEIGT, "das Modell antwortet nicht in der Frist"],
]);

test("Kriterium 5: bei gestoertem Modell kommt die deutsche Zusammenfassung, nichts wird gespeichert, im Sperrfenster wird nicht erneut gefragt, danach genau einmal", { timeout: ZEITGRENZE_MS }, async () => {
  for (const [name, art, wie] of STOERUNGEN) {
    verhalten.set(maskRestrictedText(zusammenfassungVon(name)), art);
    assert.equal(await zusammenfassungIn(name, "es"), zusammenfassungVon(name), `${wie}: es kommt die Zusammenfassung in der Auftragssprache`);
    assert.equal(anfragenZu(name).length, 1, `${wie}: das Modell wird einmal gefragt`);
    assert.deepEqual(await gespeicherteUebersetzungen(name), [], `${wie}: keine Uebersetzung gespeichert`);
    assert.equal(await zusammenfassungIn(name, "es"), zusammenfassungVon(name), `${wie}: im Sperrfenster die Auftragssprache`);
    assert.equal(anfragenZu(name).length, 1, `${wie}: im Sperrfenster keine weitere Modellanfrage`);
  }
  verhalten.clear();
  await lage.srv.uhr.vorstellen(config.llm.texteSperrfensterMs);
  for (const [name, , wie] of STOERUNGEN) {
    assert.equal(await zusammenfassungIn(name, "es"), uebersetzt(zusammenfassungVon(name), "es"), `${wie}: nach dem Sperrfenster kommt die Uebersetzung`);
    assert.equal(anfragenZu(name).length, 2, `${wie}: nach dem Sperrfenster wird genau einmal erneut gefragt`);
  }
});

test("Kriterium 6: ein nicht ausgewerteter Anruf mit Zusammenfassung wird in es nicht uebersetzt", async () => {
  assert.equal(await zusammenfassungIn("nichtAusgewertet", "es"), null, "result_summary bleibt null wie bisher");
  assert.equal(anfragenZu("nichtAusgewertet").length, 0, "die nicht gezeigte Zusammenfassung geht nicht ans Modell");
  assert.deepEqual(await gespeicherteUebersetzungen("nichtAusgewertet"), [], "nichts gespeichert");
});

for (const { name, ziel } of [
  { name: "altErreicht", ziel: "true" },
  { name: "altVerfehlt", ziel: "false" },
])
  test(`ein alter Anruf, zu dem nur Zusammenfassung und Ziel ${ziel} gespeichert sind, zeigt seine Zusammenfassung weiter, auch uebersetzt`, async () => {
    await lage.srv.sql("UPDATE call SET objective_achieved = $2 WHERE id = $1", [kennung(name), ziel]);
    assert.equal(await zusammenfassungIn(name, "de"), zusammenfassungVon(name));
    assert.equal(await zusammenfassungIn(name, "es"), uebersetzt(zusammenfassungVon(name), "es"));
  });

test("Kriterium 7 (a): die Loeschfrist loescht die Uebersetzung mit dem abgelaufenen Anruf, ein nicht abgelaufener Anruf behaelt seine", { timeout: ZEITGRENZE_MS }, async () => {
  for (const name of ["abgelaufen", "frisch"]) {
    assert.equal(await zusammenfassungIn(name, "es"), uebersetzt(zusammenfassungVon(name), "es"), `${name}: uebersetzt`);
    assert.equal((await gespeicherteUebersetzungen(name)).length, 1, `${name}: die Uebersetzung ist gespeichert`);
  }
  await lage.srv.sql("UPDATE call SET ended_at = $2 WHERE id = $1", [kennung("abgelaufen"), LAENGST_ABGELAUFEN]);
  lage.srv = await lage.srv.neustart();
  const { rows } = await lage.srv.sql("SELECT id FROM call WHERE id = $1", [kennung("abgelaufen")]);
  assert.deepEqual(rows, [], "der Lauf der Aufbewahrung beim Start hat den abgelaufenen Anruf geloescht");
  assert.deepEqual(await gespeicherteUebersetzungen("abgelaufen"), [], "die Uebersetzung des abgelaufenen Anrufs ist weg");
  assert.deepEqual(await gespeicherteUebersetzungen("frisch"), [{ sprache: "es", texte: { [zusammenfassungVon("frisch")]: uebersetzt(zusammenfassungVon("frisch"), "es") } }], "der nicht abgelaufene Anruf behaelt seine Uebersetzung");
});

test("Kriterium 7 (b): das Loeschen des Mandanten loescht die Uebersetzungen seiner Anrufe, ein anderer Mandant behaelt seine", async () => {
  const { store, db } = await makePgTestStore();
  const eigener = { id: "call_7884_loeschen_eigen", tenantId: MANDANT.id };
  const andererMandant = { id: "call_7884_loeschen_fremd", tenantId: OHNE_ZUSAMMENFASSUNGEN.id };
  const anrufe = [eigener, andererMandant].map(({ id, tenantId }) => ({ ...beendeterAnruf([id, { tenantId, summary: "Termin vereinbart." }]), id }));
  const tenants = [MANDANT, OHNE_ZUSAMMENFASSUNGEN].map(({ id }) => ({ id, status: "active" }));
  await saeeBestand(db, seedState({ tenants, calls: anrufe }));
  const { rows: tabelle } = await db.query("SELECT to_regclass($1) AS gefunden", [TABELLE]);
  assert.ok(tabelle[0]?.gefunden, `die Tabelle ${TABELLE} fuer die uebersetzten Zusammenfassungen ist angelegt`);
  for (const { id, tenantId } of [eigener, andererMandant]) {
    await db.query(`INSERT INTO ${TABELLE} (call_id, tenant_id, sprache, texte) VALUES ($1, $2, 'es', $3)`, [id, tenantId, JSON.stringify({ "Termin vereinbart.": uebersetzt("Termin vereinbart.", "es") })]);
  }
  await store.eraseTenantData(MANDANT.id);
  const zeilenVon = async ({ id }) => (await db.query(`SELECT sprache FROM ${TABELLE} WHERE call_id = $1`, [id])).rows;
  assert.deepEqual(await zeilenVon(eigener), [], "die Uebersetzung des geloeschten Mandanten ist weg");
  assert.deepEqual(await zeilenVon(andererMandant), [{ sprache: "es" }], "der andere Mandant behaelt seine Uebersetzung");
});

test("Kriterium 8: bei allowSummaries false wird in es nicht uebersetzt, die Zusammenfassung kommt unveraendert", async () => {
  assert.equal(await zusammenfassungIn("fremd", "es", OHNE_ZUSAMMENFASSUNGEN.sub), zusammenfassungVon("fremd"));
  assert.equal(anfragenZu("fremd").length, 0, "ohne Zusammenfassungen geht nichts ans Modell");
  assert.deepEqual(await gespeicherteUebersetzungen("fremd"), [], "nichts gespeichert");
});

test("Kriterium 9: das Transkript wird nie uebersetzt und geht nie ans Modell", async () => {
  const deutsch = await ergebnisIn("transkript", "de");
  const spanisch = await ergebnisIn("transkript", "es");
  assert.equal(spanisch.structuredContent.result_summary, uebersetzt(zusammenfassungVon("transkript"), "es"), "die Zusammenfassung wird uebersetzt");
  assert.equal(anfragenZu("transkript").length, 1, "das Modell wird fuer die Zusammenfassung einmal gefragt");
  assert.deepEqual(spanisch._meta.transcript, deutsch._meta.transcript, "das Transkript ist in es Zeile fuer Zeile gleich");
  for (const { text: zeile } of TRANSKRIPT) {
    assert.ok(!modell.anfragen.some(({ roh }) => roh.includes(zeile)), `keine Modellanfrage enthaelt die Transkriptzeile "${zeile}"`);
  }
});

test("Kriterium 10: ans Modell geht die maskierte Zusammenfassung, die Kartennummer nie im Klartext", async () => {
  const maskiert = maskRestrictedText(zusammenfassungVon("karte"));
  assert.ok(maskiert.includes(KARTENNUMMER_MASKIERT) && !maskiert.includes(KARTENNUMMER), `Voraussetzung: maskRestrictedText maskiert die Kartennummer: ${maskiert}`);
  assert.equal(await zusammenfassungIn("karte", "es"), uebersetzt(maskiert, "es"), "result_summary ist die Uebersetzung der maskierten Zusammenfassung");
  const anfragen = anfragenZu("karte");
  assert.equal(anfragen.length, 1, `das Modell wird mit der maskierten Form ${KARTENNUMMER_MASKIERT} gefragt`);
  assert.deepEqual(angefragteTexte(anfragen[0].anfrage), [maskiert], "die Anfrage enthaelt genau die maskierte Zusammenfassung");
  assert.ok(!modell.anfragen.some(({ roh }) => roh.includes(KARTENNUMMER)), "keine Modellanfrage enthaelt die Kartennummer im Klartext");
});

test("Kriterium 11: eine gespeicherte Uebersetzung ist an Mandant und Anruf gebunden", async () => {
  const ersteUebersetzung = uebersetzt(zusammenfassungVon("deutsch"), "es");
  const fremd = await werkzeugFuer(OHNE_ZUSAMMENFASSUNGEN.sub)("get_call_result", { call_id: kennung("deutsch"), language: "es" });
  assert.equal(fremd.isError, true, `ein anderer Mandant bekommt den Anruf nicht: ${JSON.stringify(fremd)}`);
  assert.ok(!JSON.stringify(fremd).includes(zusammenfassungVon("deutsch")), "ein anderer Mandant sieht die Zusammenfassung nicht");
  assert.ok(!JSON.stringify(fremd).includes(ersteUebersetzung), "ein anderer Mandant sieht die Uebersetzung nicht");
  assert.equal(await zusammenfassungIn("zweiterAnruf", "es"), uebersetzt(zusammenfassungVon("zweiterAnruf"), "es"), "ein anderer Anruf desselben Mandanten bekommt seine eigene Uebersetzung");
  assert.equal(await zusammenfassungIn("deutsch", "es"), ersteUebersetzung, "der erste Anruf behaelt seine Uebersetzung");
});

test("Mutant api-read 174: ein ausgewerteter Anruf mit leerer oder fehlender Zusammenfassung liefert in es null ohne Modellanfrage und ohne gespeicherte Uebersetzung", async () => {
  for (const name of ["leer", "ohne"]) {
    const anfragenVorher = modell.anfragen.length;
    assert.equal(await zusammenfassungIn(name, "es"), null, `${name}: result_summary ist null, kein erfundener Text`);
    assert.equal(modell.anfragen.length, anfragenVorher, `${name}: ohne Zusammenfassung geht keine Anfrage ans Modell`);
    assert.deepEqual(await gespeicherteUebersetzungen(name), [], `${name}: nichts gespeichert`);
  }
});

test("Mutant texte-erzeugen 187: die Antwort eines Werkzeugs mit anderem Namen gilt nicht als Uebersetzung", async () => {
  verhalten.set(maskRestrictedText(zusammenfassungVon("fremdesWerkzeug")), MODELL.FREMDES_WERKZEUG);
  try {
    assert.equal(await zusammenfassungIn("fremdesWerkzeug", "es"), zusammenfassungVon("fremdesWerkzeug"), "es kommt die Zusammenfassung in der Auftragssprache, nicht die Antwort des fremden Werkzeugs");
    assert.equal(anfragenZu("fremdesWerkzeug").length, 1, "das Modell wird genau einmal gefragt");
    assert.deepEqual(await gespeicherteUebersetzungen("fremdesWerkzeug"), [], "die Antwort des fremden Werkzeugs wird nicht gespeichert");
  } finally {
    verhalten.clear();
  }
});
