import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { laufeMitDateien } from "../../scripts/last/lauf.mjs";
import { fuehreStagingLastlaufAus } from "../../scripts/last/staging.mjs";
import { STAGING_ADRESSE } from "../../scripts/last/ziel.mjs";
import { ERSATZ_ZUGANG_TESTWERT } from "../gemeinsam/erfundene-geheimnisse.js";
import { DATENBANK_ADRESSE, gestellterBestand } from "./bestand-welt.js";
import { baueWelt, COMMIT, UMGEBUNG as UMGEBUNG_AUSFALL } from "./render-neustart-welt.js";

const K6_ATTRAPPE = fileURLToPath(new URL("./k6-attrappe-kundenweg.mjs", import.meta.url));
const ERSATZ = "https://ersatz-last.example.invalid";
const STATUS_TOKEN = "status-token-nur-im-test-0123456789abcdef";
const MCP_TOKEN = "mcp-zugriff-ausfall-wert";
const EIGENE_NUMMER = "+493012345678";
const ZUSAMMENFASSUNG = "Tisch fuer zwei am Freitag reserviert";
const RUECKFRAGE_ANTEIL_PROZENT = 10;
const HTTP_OK = 200;
const HTTP_WEITERLEITUNG = 302;
const HTTP_UNBEKANNT = 404;
const HTTP_ZU_VIELE = 429;
const GESPRAECH_MS = 150_000;
const ANRUF_FRIST_MS = 240_000;
const FAST_BIS_ZUR_FRIST_MS = 230_000;
const LAUFENDES_WARTEN_MS = 20_000;
const ERGEBNIS_SPAETER_MS = 60_000;
const ERGEBNIS_NIE_MS = 3_600_000;
const FRUEH_ABGEBROCHEN_MS = 20_000;
const KURZ_VOR_SCHLUSS_ABGEBROCHEN_MS = 140_000;
const NUR_GERUNDET_KUERZER_MS = 148_000;
const ALLE_KUNDEN = [0, 1, 2, 3, 4, 5];
const AUSGEHEND = 1;
const EINGEHEND = 0;
const RICHTUNGEN = [
  ["ausgehender", AUSGEHEND],
  ["eingehender", EINGEHEND],
];
const DAUER_WEG = { dienst: "elevenlabs", methode: "POST", vorlage: "/ersatz/gespraechsdauer" };
const ANDERE_WEGE = [
  { dienst: "ersatz", methode: "GET", vorlage: "/ersatz/pfade" },
  { dienst: "telnyx", methode: "POST", vorlage: "/ersatz/eingehend" },
];
const UMGEBUNG = Object.freeze({
  STAGING_STATUS_TOKEN: STATUS_TOKEN,
  STAGING_ERSATZ_ZUGANG: ERSATZ_ZUGANG_TESTWERT,
  STAGING_ERSATZ_ADRESSE: ERSATZ,
  STAGING_DATENBANK_URL: DATENBANK_ADRESSE,
  STAGING_METRIK_URL: "https://metriken.example.invalid",
  STAGING_METRIK_TOKEN: "metrik-token-nur-im-test",
  GITHUB_SHA: COMMIT,
  RENDER_API_KEY: UMGEBUNG_AUSFALL.RENDER_API_KEY,
  RENDER_API_URL: UMGEBUNG_AUSFALL.RENDER_API_URL,
});

const json = (wert, status = HTTP_OK) => new Response(JSON.stringify(wert), { status });
const pfadeAktuell = () => json([...ANDERE_WEGE, DAUER_WEG]);

function baueAbfrage({ anrufe = "attrappe", pfade = pfadeAktuell } = {}) {
  const wege = {
    [`${STAGING_ADRESSE}/intern/status`]: () => new Response("{}", { status: HTTP_OK, headers: { "x-hermes-anrufe": anrufe } }),
    [`${STAGING_ADRESSE}/auth/login`]: () => new Response(null, { status: HTTP_WEITERLEITUNG, headers: { location: `${ERSATZ}/user_management/authorize?state=s` } }),
    [`${ERSATZ}/status`]: () => json({ cpu: 5, rueckfrageAnteil: RUECKFRAGE_ANTEIL_PROZENT, fehlerquote: 0 }),
    [`${ERSATZ}/ersatz/pfade`]: pfade,
    [`${UMGEBUNG.STAGING_METRIK_URL}/api/v1/query`]: () => json({ data: { result: [{ value: [0, "9999"] }] } }),
  };
  return async (adresse) => {
    const { origin, pathname } = new URL(adresse);
    return wege[`${origin}${pathname}`]();
  };
}

async function laufe(t, { art = "ausfall", kunden = ALLE_KUNDEN, faelle = {} } = {}) {
  const ordner = await mkdtemp(join(tmpdir(), "hermes-ausfall-"));
  t.after(() => rm(ordner, { recursive: true, force: true }));
  const protokoll = join(ordner, "protokoll.json");
  const welt = { kunden, faelle, protokoll, token: MCP_TOKEN, eigeneNummer: EIGENE_NUMMER, zusammenfassung: ZUSAMMENFASSUNG };
  const ausgabe = [];
  const schreiben = t.mock.method(process.stderr, "write", (teil) => {
    ausgabe.push(String(teil));
    return true;
  });
  try {
    const { ergebnis, urteil } = await baueWelt(t, { sonst: baueAbfrage() }).laufe({
      umgebung: { ...UMGEBUNG, ART: art },
      echtesK6: laufeMitDateien,
      k6Befehl: [process.execPath, K6_ATTRAPPE, JSON.stringify(welt)],
    });
    const { anfragen, anrufe } = JSON.parse(await readFile(protokoll, "utf8"));
    return { ergebnis, urteil, anfragen, wahrheit: anrufe, ausgabe: ausgabe.join("") };
  } catch (fehler) {
    return assert.fail(`der Lauf ${art} endet mit einem Ergebnis, brach aber ab: ${fehler.message}\n${ausgabe.join("")}`);
  } finally {
    schreiben.mock.restore();
  }
}

function belege({ ergebnis }) {
  assert.ok(Array.isArray(ergebnis.anrufe), `das Ergebnis nennt unter anrufe jeden Anruf einzeln, hatte nur ${Object.keys(ergebnis).join(", ")}`);
  return ergebnis.anrufe.toSorted((links, rechts) => links.kennung - rechts.kennung);
}
const belegVon = (lauf, kunde) => belege(lauf).find((anruf) => anruf.kennung === kunde);
const wahrerAnruf = (lauf, kunde) => lauf.wahrheit.find((anruf) => anruf.iteration === kunde);
const anrufGruende = ({ urteil }) => urteil.gruende.filter((grund) => grund.startsWith("anruf_"));
const vonKunde = ({ anfragen }, kunde) => anfragen.filter((anfrage) => anfrage.iteration === kunde);
const istDauerMeldung = ({ pfad }) => pfad === "/ersatz/gespraechsdauer";

function angerufeneNummer({ pfad, koerper }) {
  if (pfad === "/ersatz/eingehend") return JSON.parse(koerper).from;
  const { name, arguments: argumente } = pfad === "/mcp" ? JSON.parse(koerper).params : {};
  return name === "place_call" ? argumente.to : undefined;
}
const loestAnrufAus = (anfrage) => angerufeneNummer(anfrage) !== undefined;

test("Lastlauf ausfall: jeder Kunde meldet dem Ersatz vor seinem Anruf 150 s Gespraechsdauer fuer die Nummer der Gegenseite, aus- wie eingehend", async (t) => {
  const lauf = await laufe(t);
  for (const kunde of ALLE_KUNDEN) {
    const anfragen = vonKunde(lauf, kunde);
    const meldungen = anfragen.filter(istDauerMeldung);
    assert.equal(meldungen.length, 1, `Kunde ${kunde} meldet genau eine Gespraechsdauer`);
    const [meldung] = meldungen;
    const anruf = anfragen.find(loestAnrufAus);
    assert.ok(anfragen.indexOf(meldung) < anfragen.indexOf(anruf), `Kunde ${kunde} meldet die Dauer, bevor der Anruf beginnt`);
    assert.equal(meldung.ursprung, ERSATZ);
    assert.equal(meldung.methode, "POST");
    assert.equal(meldung.kopf.Authorization, `Bearer ${ERSATZ_ZUGANG_TESTWERT}`);
    assert.deepEqual(JSON.parse(meldung.koerper), { nummer: angerufeneNummer(anruf), dauerMs: GESPRAECH_MS }, `Kunde ${kunde}`);
  }
});

for (const art of ["kurz", "last", "spitze", "dauer", "stress"]) {
  test(`Lastlauf ${art}: meldet keine Gespraechsdauer und nennt keine einzelnen Anrufe`, async (t) => {
    const lauf = await laufe(t, { art });
    assert.equal(lauf.wahrheit.length, ALLE_KUNDEN.length, "jeder Kunde hat telefoniert");
    assert.deepEqual(lauf.anfragen.filter(istDauerMeldung), []);
    assert.equal(Object.hasOwn(lauf.ergebnis, "anrufe"), false);
    assert.deepEqual(anrufGruende(lauf), []);
  });
}

for (const [richtung, kunde] of RICHTUNGEN) {
  test(`Lastlauf ausfall: lehnt der Ersatz die Gespraechsdauer ab, zaehlt das als Ablauf-Fehler und es beginnt kein ${richtung} Anruf`, async (t) => {
    const lauf = await laufe(t, { faelle: { [kunde]: { meldungStatus: HTTP_ZU_VIELE } } });
    const anfragen = vonKunde(lauf, kunde);
    assert.equal(anfragen.filter(istDauerMeldung).length, 1, "der Kunde hat die Dauer gemeldet");
    assert.deepEqual(anfragen.filter(loestAnrufAus), [], "ohne angenommene Dauer kein Anruf");
    assert.equal(lauf.ergebnis.ablaufFehler, 1);
    assert.equal(belegVon(lauf, kunde), undefined, "ein nie ausgeloester Anruf steht nicht im Ergebnis");
    assert.equal(belege(lauf).length, ALLE_KUNDEN.length - 1, "die Anrufe der anderen Kunden stehen im Ergebnis");
  });
}

test("Lastlauf ausfall: das Ergebnis nennt jeden Anruf mit Richtung, Zeiten des Servers und Ausgang, aber ohne Nummer, Token und Gespraechstext, und keiner gilt als falsch", async (t) => {
  const abgelehnt = { objective_achieved: false, result_state: "not_done", result_reason: "declined" };
  const unklar = { objective_achieved: "unclear", result_state: "unconfirmed", result_reason: null };
  const erledigt = { objective_achieved: true, result_state: "done_confirmed", result_reason: null };
  const eigene = { 2: abgelehnt, 5: unklar };
  const lauf = await laufe(t, { faelle: { 2: { ergebnis: abgelehnt }, 5: { ergebnis: unklar } } });
  const erwartet = ALLE_KUNDEN.map((kunde) => {
    const { richtung, beginn } = wahrerAnruf(lauf, kunde);
    return { kennung: kunde, richtung, beginn, ende: beginn + GESPRAECH_MS, status: "completed", ...(eigene[kunde] ?? erledigt), zusammenfassung: true };
  });
  assert.deepEqual(belege(lauf), erwartet, "die Kennung ist die Nummer des Kunden im Lauf");
  assert.deepEqual(anrufGruende(lauf), []);
});

test("Lastlauf ausfall: weder Ergebnis noch Protokoll des Laufs enthalten Rufnummern, Zugaenge oder Gespraechstext", async (t) => {
  const lauf = await laufe(t);
  assert.equal(belege(lauf).length, ALLE_KUNDEN.length);
  const nummern = lauf.anfragen.map(angerufeneNummer).filter((nummer) => nummer !== undefined);
  assert.equal(nummern.length, ALLE_KUNDEN.length);
  for (const text of [JSON.stringify(lauf.ergebnis), lauf.ausgabe]) {
    for (const geheim of [...nummern, EIGENE_NUMMER, MCP_TOKEN, ERSATZ_ZUGANG_TESTWERT, ZUSAMMENFASSUNG]) assert.ok(!text.includes(geheim), `${geheim} steht in: ${text}`);
  }
});

test("Lastlauf ausfall: die Belege der Anrufe zaehlen nicht als Fehler", async (t) => {
  const lauf = await laufe(t);
  assert.equal(belege(lauf).length, ALLE_KUNDEN.length);
  assert.equal(lauf.ergebnis.ablaufFehler, 0);
  assert.equal(lauf.ergebnis.fehlerquoteProzent, 0);
  assert.doesNotMatch(lauf.ausgabe, /ablauf_fehler/);
});

for (const [richtung, kunde] of RICHTUNGEN) {
  test(`Lastlauf ausfall: ein ${richtung} Anruf von 230 s endet innerhalb der Frist von 240 s und gilt als richtig`, async (t) => {
    const lauf = await laufe(t, { faelle: { [kunde]: { gespraechMs: FAST_BIS_ZUR_FRIST_MS } } });
    const { beginn, ende } = belegVon(lauf, kunde) ?? {};
    assert.equal(ende - beginn, FAST_BIS_ZUR_FRIST_MS);
    assert.deepEqual(anrufGruende(lauf), []);
  });
}

for (const [richtung, kunde] of RICHTUNGEN) {
  test(`Lastlauf ausfall: ein ${richtung} Anruf, der nur durch Rundung 2 s kuerzer als 150 s ist, gilt nicht als abgebrochen`, async (t) => {
    const lauf = await laufe(t, { faelle: { [kunde]: { gespraechMs: NUR_GERUNDET_KUERZER_MS } } });
    const { beginn, ende } = belegVon(lauf, kunde) ?? {};
    assert.equal(ende - beginn, NUR_GERUNDET_KUERZER_MS);
    assert.deepEqual(anrufGruende(lauf), []);
  });
}

const VERLORENE_ANTWORTEN = [
  ["ausgehender", AUSGEHEND, "mit 502 beantwortet wird", "gateway"],
  ["ausgehender", AUSGEHEND, "wegen abgerissener Verbindung keine Antwort bekommt", "verbindungWeg"],
  ["ausgehender", AUSGEHEND, "mit 200 ohne Inhalt beantwortet wird", "leer"],
  ["ausgehender", AUSGEHEND, "mit 200 und abgeschnittenem Inhalt beantwortet wird", "abgeschnitten"],
  ["eingehender", EINGEHEND, "mit 502 beantwortet wird", "gateway"],
  ["eingehender", EINGEHEND, "wegen abgerissener Verbindung keine Antwort bekommt", "verbindungWeg"],
];

for (const [richtung, kunde, name, startAntwort] of VERLORENE_ANTWORTEN) {
  test(`Lastlauf ausfall: ein ${richtung} Anruf, dessen Start ${name}, steht ohne Ende im Ergebnis und der Lauf ist rot mit anruf_haengt`, async (t) => {
    const lauf = await laufe(t, { faelle: { [kunde]: { startAntwort } } });
    const { ausgeloest, beginn: angenommen, richtung: wahreRichtung } = wahrerAnruf(lauf, kunde);
    const beleg = belegVon(lauf, kunde);
    assert.ok(beleg, "der Anruf laeuft, fehlt aber im Ergebnis, weil die Antwort auf seinen Start verloren ging");
    assert.equal(beleg.richtung, wahreRichtung);
    assert.equal(beleg.ende ?? null, null);
    assert.ok(beleg.beginn >= ausgeloest && beleg.beginn <= angenommen, `der Beginn liegt zwischen Ausloesen ${ausgeloest} und Annahme ${angenommen}, war ${beleg.beginn}`);
    assert.deepEqual(anrufGruende(lauf), ["anruf_haengt"]);
    assert.equal(vonKunde(lauf, kunde).filter(loestAnrufAus).length, 1, "der Kunde ruft nicht ein zweites Mal an");
    assert.equal(belege(lauf).length, ALLE_KUNDEN.length, "die Anrufe der anderen Kunden stehen im Ergebnis");
  });
}

const ABGELEHNTE_STARTS = [
  ["Hermes einen ausgehenden Anruf ab", AUSGEHEND, { abgelehnt: true }],
  ["der Ersatz einen eingehenden Anruf mit 429 ab", EINGEHEND, { eingehendStatus: HTTP_ZU_VIELE }],
];

for (const [name, kunde, fall] of ABGELEHNTE_STARTS) {
  test(`Lastlauf ausfall: lehnt ${name}, gab es keinen Anruf, der haengen koennte, aber einen Ablauf-Fehler`, async (t) => {
    const lauf = await laufe(t, { faelle: { [kunde]: fall } });
    assert.equal(lauf.ergebnis.ablaufFehler, 1);
    assert.equal(belegVon(lauf, kunde), undefined);
    assert.equal(belege(lauf).length, ALLE_KUNDEN.length - 1);
    assert.deepEqual(anrufGruende(lauf), []);
  });
}

const AUSSETZER = [
  ["mit 502 scheitert", "gateway"],
  ["wegen Auslastung abgelehnt wird", "begrenzt"],
];

for (const [richtung, kunde] of RICHTUNGEN) {
  for (const [name, standStoerung] of AUSSETZER) {
    test(`Lastlauf ausfall: ein richtig beendeter ${richtung} Anruf bleibt richtig, wenn die erste Statusabfrage nach seinem Ende ${name}`, async (t) => {
      const lauf = await laufe(t, { faelle: { [kunde]: { standStoerung } } });
      const wahr = wahrerAnruf(lauf, kunde);
      assert.equal(wahr.gestoerteAbfragen, 1, "die Statusabfrage nach dem Ende ist einmal gescheitert");
      const { beginn, ende, status, zusammenfassung } = belegVon(lauf, kunde) ?? {};
      assert.deepEqual({ beginn, ende, status, zusammenfassung }, { beginn: wahr.beginn, ende: wahr.ende, status: "completed", zusammenfassung: true });
      assert.deepEqual(anrufGruende(lauf), []);
    });
  }
}

const HAENGENDE = [
  ["ein ausgehender Anruf, der nicht endet", AUSGEHEND, { haengt: true }],
  ["ein eingehender Anruf, der nicht endet", EINGEHEND, { haengt: true }],
  ["ein eingehender Anruf, der nie in der Anrufliste auftaucht", EINGEHEND, { nieInListe: true }],
];

for (const [name, kunde, fall] of HAENGENDE) {
  test(`Lastlauf ausfall: ${name}, steht nach 240 s ohne Ende im Ergebnis und der Lauf ist rot mit anruf_haengt`, async (t) => {
    const lauf = await laufe(t, { faelle: { [kunde]: fall } });
    const { ausgeloest, beginn: angenommen, richtung } = wahrerAnruf(lauf, kunde);
    const beleg = belegVon(lauf, kunde);
    assert.ok(beleg, "der haengende Anruf fehlt im Ergebnis");
    assert.equal(beleg.richtung, richtung);
    assert.equal(beleg.ende ?? null, null, "ein haengender Anruf hat kein Ende");
    assert.ok(beleg.beginn >= ausgeloest && beleg.beginn <= angenommen, `der Beginn liegt zwischen Ausloesen ${ausgeloest} und Annahme ${angenommen}, war ${beleg.beginn}`);
    assert.deepEqual(anrufGruende(lauf), ["anruf_haengt"]);
    assert.equal(lauf.urteil.gruen, false);
    assert.equal(belege(lauf).filter(({ ende }) => Number.isInteger(ende)).length, ALLE_KUNDEN.length - 1, "die uebrigen Anrufe haben ein Ende");
    const gewartet = vonKunde(lauf, kunde).at(-1).ms - ausgeloest;
    assert.ok(gewartet > ANRUF_FRIST_MS - LAUFENDES_WARTEN_MS && gewartet <= ANRUF_FRIST_MS + LAUFENDES_WARTEN_MS, `der Kunde wartet etwa 240 s auf das Ende, waren ${gewartet} ms`);
  });
}

const FALSCHE = [
  ["mit failed endet", { endstatus: "failed" }],
  ["ohne Zusammenfassung bleibt", { ohneZusammenfassung: true }],
  ["keine Annahmezeit hat", { ohneAnnahmezeit: true }],
  ["bis zur Frist kein fertiges Ergebnis hat", { ergebnisOffenMs: ERGEBNIS_NIE_MS }],
  ["nach 20 statt 150 s abbricht und trotzdem completed meldet", { gespraechMs: FRUEH_ABGEBROCHEN_MS }],
  ["nach 140 statt 150 s abbricht und trotzdem completed meldet", { gespraechMs: KURZ_VOR_SCHLUSS_ABGEBROCHEN_MS }],
  ["seine Zeiten bis zur Frist nicht nennt", { standStoerung: "gateway", standStoerungen: Number.MAX_SAFE_INTEGER }],
];

for (const [richtung, kunde] of RICHTUNGEN) {
  for (const [name, fall] of FALSCHE) {
    test(`Lastlauf ausfall: ein ${richtung} Anruf, der ${name}, macht den Lauf rot mit anruf_ergebnis_falsch`, async (t) => {
      const lauf = await laufe(t, { faelle: { [kunde]: fall } });
      const beleg = belegVon(lauf, kunde);
      assert.ok(beleg, "der Anruf fehlt im Ergebnis");
      assert.equal(beleg.status, fall.endstatus ?? "completed");
      assert.deepEqual(anrufGruende(lauf), ["anruf_ergebnis_falsch"]);
      assert.equal(lauf.urteil.gruen, false);
    });
  }

  test(`Lastlauf ausfall: ist das Ergebnis eines ${richtung.replace(/er$/, "en")} Anrufs erst 60 s nach dem Ende fertig, fragt der Kunde weiter und der Anruf gilt als richtig`, async (t) => {
    const lauf = await laufe(t, { faelle: { [kunde]: { ergebnisOffenMs: ERGEBNIS_SPAETER_MS } } });
    const { beginn, ende, zusammenfassung, result_state: zustand } = belegVon(lauf, kunde) ?? {};
    assert.deepEqual({ dauer: ende - beginn, zusammenfassung, zustand }, { dauer: GESPRAECH_MS, zusammenfassung: true, zustand: "done_confirmed" });
    assert.deepEqual(anrufGruende(lauf), []);
  });
}

test("Lastlauf ausfall: lehnt Hermes einen Anruf wegen Auslastung ab, gab es keinen Anruf, der haengen koennte", async (t) => {
  const lauf = await laufe(t, { faelle: { [AUSGEHEND]: { ausgelastet: true } } });
  assert.equal(lauf.ergebnis.abgelehnt, 1);
  assert.equal(belegVon(lauf, AUSGEHEND), undefined);
  assert.equal(belege(lauf).length, ALLE_KUNDEN.length - 1);
  assert.deepEqual(anrufGruende(lauf), []);
});

const VERALTET = /Staging-Lastlauf abgebrochen: ersatz_veraltet/;
const ABBRUECHE = [
  ["der Ersatz den Weg fuer die Gespraechsdauer nicht nennt", { pfade: () => json(ANDERE_WEGE) }, {}, VERALTET],
  ["der Ersatz den Weg nur mit anderer Methode nennt", { pfade: () => json([...ANDERE_WEGE, { ...DAUER_WEG, methode: "GET" }]) }, {}, VERALTET],
  ["der Ersatz seine Wege noch gar nicht nennen kann", { pfade: () => json({ fehler: "nicht umgesetzt" }, HTTP_UNBEKANNT) }, {}, VERALTET],
  ["Staging einen anderen Stand meldet", { commit: "f".repeat(COMMIT.length) }, {}, /Staging-Lastlauf abgebrochen: stand_unerwartet/],
  ["Staging echte Telefonie meldet", { anrufe: "echt" }, {}, /Staging-Lastlauf abgebrochen: anrufe_nicht_belegt_ohne_echte_telefonie/],
  ["das Ziel die Produktion ist", {}, { adresse: "https://hermes.sundartha.com" }, /Lastlauf abgebrochen: ziel_nicht_erlaubt/],
];

for (const [name, antworten, optionen, grund] of ABBRUECHE) {
  test(`SG-30 Lastlauf ausfall: startet k6 nicht, wenn ${name}`, async (t) => {
    const k6 = [];
    const fuehreAus = async (...argumente) => void k6.push(argumente);
    await assert.rejects(fuehreStagingLastlaufAus({ umgebung: { ...UMGEBUNG, ART: "ausfall" }, abfrage: baueWelt(t, { commit: antworten.commit, sonst: baueAbfrage(antworten) }).abfrage, oeffneDatenbank: gestellterBestand(), fuehreAus, ...optionen }), grund);
    assert.deepEqual(k6, []);
  });
}
