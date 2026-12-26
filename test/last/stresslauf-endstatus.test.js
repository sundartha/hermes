import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { laufeMitDateien } from "../../scripts/last/lauf.mjs";
import { fuehreStagingLastlaufAus, meldeLauf } from "../../scripts/last/staging.mjs";
import { ERSATZ_ZUGANG_TESTWERT } from "../gemeinsam/erfundene-geheimnisse.js";
import { DATENBANK_ADRESSE, gestellterBestand } from "./bestand-welt.js";
import { baueErsatz } from "./ersatz-attrappe.js";
import { UNKLARE_STARTMELDUNGEN } from "./unklare-startmeldungen.js";

const K6_ATTRAPPE = fileURLToPath(new URL("./k6-attrappe-kundenweg.mjs", import.meta.url));
const K6_SCHEITERT = Object.freeze([process.execPath, "--eval", "process.exit(1)", "--"]);
const ERSATZ = "https://ersatz-last.example.invalid";
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const MCP_TOKEN = "mcp-zugriff-endstatus-wert";
const EIGENE_NUMMER = "+493012345678";
const HTTP_OK = 200;
const HTTP_WEITERLEITUNG = 302;
const JETZT_MS = 1_800_000_000_000;
const STUFE_MS = 1_800_000;
const EINE_MINUTE_MS = 60_000;
const NACHSCHAU_HOECHSTENS_MIN = 5;
const NACHSCHAU_GLEICHZEITIG = 10;
const NACHSCHAU_VERSUCHE = 3;
const RATEN = Object.freeze([5, 10, 20, 5]);
const UEBERLAST = 2;
const ERHOLUNG = 3;
const NACHSCHAU = 4;
const EINGEHEND = 0;
const AUSGEHEND = 1;
const KUNDEN = Object.freeze([0, 1, 2]);
const RICHTUNGEN = [
  ["ausgehender", AUSGEHEND],
  ["eingehender", EINGEHEND],
];
const BESTAND = Object.freeze([{ ab: 0, kunden: 1000 }]);
const GRUENE_STUFE = Object.freeze({
  fehlerquoteProzent: 0,
  verloreneAnrufe: 0,
  wartezeitSekunden: 3,
  routen: [{ name: "route_place_call", budgetMs: 1000, istMs: 200 }],
});
const LAEUFT_NOCH = "laeuft_noch";
const NICHT_DA = "nicht_da";
const UMGEBUNG = Object.freeze({
  ART: "stress",
  STAGING_STATUS_TOKEN: "status-token-nur-im-test-0123456789abcdef",
  STAGING_ERSATZ_ZUGANG: ERSATZ_ZUGANG_TESTWERT,
  STAGING_ERSATZ_ADRESSE: ERSATZ,
  GITHUB_SHA: COMMIT,
  STAGING_DATENBANK_URL: DATENBANK_ADRESSE,
  STAGING_METRIK_URL: "https://metriken.example.invalid",
  STAGING_METRIK_TOKEN: "metrik-token-nur-im-test",
});

const json = (wert) => new Response(JSON.stringify(wert), { status: HTTP_OK });
const beginnVon = (start) => JETZT_MS + start * STUFE_MS;

function baueAbfrage(starts) {
  const endwerteNach = [];
  const ersatz = baueErsatz();
  const abfrage = async (url, optionen) => {
    const adresse = new URL(url);
    if (adresse.origin === UMGEBUNG.STAGING_METRIK_URL) {
      const frage = adresse.searchParams.get("query");
      if (frage.includes("last_over_time")) endwerteNach.push(starts.length - 1);
      const reisst = starts.length - 1 === RATEN.indexOf(10) && frage.includes("pool");
      return json({ status: "success", data: { result: [{ value: [0, reisst ? "1" : "0"] }] } });
    }
    if (adresse.origin === ERSATZ) return ersatz.abfrage(url, optionen);
    if (adresse.pathname === "/healthz") return json({ commit: COMMIT });
    if (adresse.pathname === "/auth/login") return new Response(null, { status: HTTP_WEITERLEITUNG, headers: { location: `${ERSATZ}/user_management/authorize?state=s` } });
    return new Response("{}", { status: HTTP_OK, headers: { "x-hermes-anrufe": "attrappe" } });
  };
  return { abfrage, endwerteNach };
}

function nachDerErholung(anrufe, danach) {
  return anrufe
    .filter((anruf) => danach[anruf.iteration] !== NICHT_DA)
    .map((anruf) => {
      const stand = danach[anruf.iteration];
      if (stand === undefined || stand === LAEUFT_NOCH) return anruf;
      return { ...anruf, rueckfrage: null, ende: beginnVon(ERHOLUNG), fall: { endstatus: stand } };
    });
}

async function laufe(t, { ueberlast = {}, danach = {}, vorher = [], bestand = [], nachschau = {}, nachschauScheitert = false } = {}) {
  const ordner = await mkdtemp(join(tmpdir(), "hermes-endstatus-"));
  t.after(() => rm(ordner, { recursive: true, force: true }));
  const starts = [];
  const welten = {
    [UEBERLAST]: () => ({ faelle: ueberlast, fruehereAnrufe: vorher }),
    [NACHSCHAU]: () => ({ ...nachschau, fruehereAnrufe: nachDerErholung(starts[UEBERLAST].anrufe, danach) }),
  };
  const fuehreAus = async (befehl, konfiguration) => {
    const nummer = starts.length;
    const start = { rate: konfiguration.rate };
    starts.push(start);
    if (!Object.hasOwn(welten, nummer)) return GRUENE_STUFE;
    const protokoll = join(ordner, `protokoll-${nummer}.json`);
    const welt = { kunden: KUNDEN, protokoll, token: MCP_TOKEN, eigeneNummer: EIGENE_NUMMER, zusammenfassung: "Tisch reserviert", startMs: beginnVon(nummer), ...welten[nummer]() };
    const k6 = nachschauScheitert && nummer === NACHSCHAU ? K6_SCHEITERT : [process.execPath, K6_ATTRAPPE, JSON.stringify(welt)];
    const ergebnis = await laufeMitDateien(k6, konfiguration);
    Object.assign(start, JSON.parse(await readFile(protokoll, "utf8")));
    return ergebnis;
  };
  const ausgabe = [];
  const schreiben = t.mock.method(process.stderr, "write", (teil) => {
    ausgabe.push(String(teil));
    return true;
  });
  const { abfrage, endwerteNach } = baueAbfrage(starts);
  try {
    const lauf = await fuehreStagingLastlaufAus({ umgebung: UMGEBUNG, abfrage, oeffneDatenbank: gestellterBestand({ bereiche: bestand }), fuehreAus, k6Befehl: ["k6"], jetztMs: () => beginnVon(starts.length) });
    return { ...lauf, ...melde(lauf), starts, endwerteNach, protokollText: ausgabe.join("") };
  } catch (fehler) {
    return assert.fail(`der Stresslauf endet mit einem Ergebnis, brach aber ab: ${fehler.message}\n${ausgabe.join("")}`);
  } finally {
    schreiben.mock.restore();
  }
}

function melde(lauf) {
  const dateien = {};
  const zeilen = [];
  const code = meldeLauf(lauf, { KURVE_DATEI: "kurve.json", GITHUB_STEP_SUMMARY: "zusammenfassung.md" }, {
    schreibe: (pfad, text) => (dateien[pfad] = text),
    haengeAn: (pfad, text) => (dateien[pfad] = (dateien[pfad] ?? "") + text),
    ausgabe: (text) => zeilen.push(text),
  });
  return { code, meldung: zeilen.join("\n"), kurveDatei: dateien["kurve.json"], zusammenfassung: dateien["zusammenfassung.md"] };
}

function pruefeAnrufeOhneEndstatus(lauf, anzahl) {
  const gruende = anzahl === 0 ? [] : ["anrufe_ohne_endstatus"];
  assert.deepEqual(lauf.erholung, { erholt: anzahl === 0, gruende, anrufeOhneEndstatus: anzahl });
  assert.deepEqual(lauf.urteil, { gruen: anzahl === 0, gruende: gruende.map((grund) => `nicht_erholt:${grund}`) });
  assert.equal(lauf.code, anzahl === 0 ? 0 : 1);
  assert.deepEqual(JSON.parse(lauf.meldung).erholung, lauf.erholung);
  assert.match(lauf.zusammenfassung, anzahl === 0 ? /Erholt: ja/ : /Erholt: nein \(.*anrufe_ohne_endstatus/);
  if (anzahl > 0) assert.match(lauf.zusammenfassung, new RegExp(`ohne[ _]Endstatus.*\\b${anzahl}\\b|\\b${anzahl}\\b.*ohne[ _]Endstatus`, "i"), "die Zahl steht in einer Zeile mit den Anrufen ohne Endstatus");
}

const raten = (lauf) => lauf.starts.map(({ rate }) => rate);

function loestAnrufAus({ pfad, koerper }) {
  if (pfad !== "/mcp") return pfad === "/ersatz/eingehend";
  const { params } = JSON.parse(koerper);
  return params.name === "place_call";
}

function anrufeIn(lauf, start) {
  const { anfragen } = lauf.starts[start];
  return anfragen.filter(loestAnrufAus).length;
}

for (const [richtung, kunde] of RICHTUNGEN) {
  test(`Stresslauf: laeuft ein ${richtung} Anruf aus der Ueberlast nach der Erholungsstufe immer noch, gilt Hermes nicht als erholt, und der Lauf endet rot mit der Zahl 1`, async (t) => {
    const lauf = await laufe(t, { ueberlast: { [kunde]: { haengt: true } }, danach: { [kunde]: LAEUFT_NOCH } });
    pruefeAnrufeOhneEndstatus(lauf, 1);
  });

  test(`Stresslauf: endet ein ${richtung} Anruf aus der Ueberlast erst nach der Wartezeit des Kunden, aber vor dem Ende der Erholungsstufe, gilt Hermes als erholt`, async (t) => {
    const lauf = await laufe(t, { ueberlast: { [kunde]: { haengt: true } }, danach: { [kunde]: "completed" } });
    pruefeAnrufeOhneEndstatus(lauf, 0);
    assert.equal(lauf.ueberlast.verloreneAnrufe, 1, "in der Ueberlaststufe selbst gilt er als verloren");
  });

  test(`Stresslauf: war ein ${richtung} Anruf in der Ueberlast angenommen und kennt Hermes ihn danach nicht, zaehlt er als Anruf ohne Endstatus`, async (t) => {
    const lauf = await laufe(t, { ueberlast: { [kunde]: { haengt: true, nieInListe: true } }, danach: { [kunde]: NICHT_DA } });
    pruefeAnrufeOhneEndstatus(lauf, 1);
  });
}

test("Stresslauf: haengen drei Anrufe aus der Ueberlast, ein- wie ausgehend, nennen Ergebnis und Zusammenfassung die Zahl 3", async (t) => {
  const haengt = { haengt: true };
  const lauf = await laufe(t, { ueberlast: { 0: haengt, 1: haengt, 2: haengt } });
  const { anrufe } = lauf.starts[UEBERLAST];
  const richtungen = anrufe.map(({ richtung }) => richtung);
  assert.deepEqual(richtungen, ["eingehend", "ausgehend", "ausgehend"]);
  pruefeAnrufeOhneEndstatus(lauf, 3);
});

const GESCHEITERT = ["failed", "no_answer", "busy", "cancelled"];

for (const endstatus of GESCHEITERT) {
  test(`Stresslauf: ein Anruf aus der Ueberlast, der mit ${endstatus} endet, hat einen Endstatus, egal ob gleich oder erst waehrend der Erholung`, async (t) => {
    const lauf = await laufe(t, { ueberlast: { [EINGEHEND]: { endstatus }, [AUSGEHEND]: { haengt: true } }, danach: { [AUSGEHEND]: endstatus } });
    assert.equal(lauf.ueberlast.verloreneAnrufe, 2, "in der Ueberlaststufe gelten beide als verloren");
    pruefeAnrufeOhneEndstatus(lauf, 0);
  });
}

const meldetHermes = (startFehlertext) => ({ startFehlertext });

const UNKLARE_STARTS = [
  ["ausgehender", AUSGEHEND, "mit 502 beantwortet wird", { startAntwort: "gateway" }],
  ["ausgehender", AUSGEHEND, "keine Antwort bekommt", { startAntwort: "verbindungWeg" }],
  ["ausgehender", AUSGEHEND, "eine unlesbare Antwort bekommt", { startAntwort: "abgeschnitten" }],
  ["ausgehender", AUSGEHEND, "laut Hermes nicht rechtzeitig bestaetigt wurde", meldetHermes(UNKLARE_STARTMELDUNGEN.nichtBestaetigt)],
  ["ausgehender", AUSGEHEND, "in Hermes an einem Serverfehler scheitert", meldetHermes(UNKLARE_STARTMELDUNGEN.serverfehler)],
  ["ausgehender", AUSGEHEND, "in Hermes an einer abgerissenen Verbindung scheitert", meldetHermes(UNKLARE_STARTMELDUNGEN.verbindungWeg)],
  ["ausgehender", AUSGEHEND, "in Hermes eine unvollstaendige Antwort ergibt", meldetHermes(UNKLARE_STARTMELDUNGEN.unvollstaendig)],
  ["ausgehender", AUSGEHEND, "in Hermes eine ungueltige Antwort ergibt", meldetHermes(UNKLARE_STARTMELDUNGEN.ungueltig)],
  ["eingehender", EINGEHEND, "mit 502 beantwortet wird", { startAntwort: "gateway" }],
  ["eingehender", EINGEHEND, "keine Antwort bekommt", { startAntwort: "verbindungWeg" }],
];

for (const [richtung, kunde, name, start] of UNKLARE_STARTS) {
  for (const [folge, stand, anzahl] of [
    ["entstand kein Anruf, zaehlt nichts", NICHT_DA, 0],
    ["entstand doch einer und laeuft noch, zaehlt er", LAEUFT_NOCH, 1],
    ["entstand doch einer und ist beendet, zaehlt nichts", "completed", 0],
  ]) {
    test(`Stresslauf: ein ${richtung} Anruf, dessen Start in der Ueberlast ${name}: ${folge}`, async (t) => {
      const lauf = await laufe(t, { ueberlast: { [kunde]: { ...start, haengt: true } }, danach: { [kunde]: stand } });
      pruefeAnrufeOhneEndstatus(lauf, anzahl);
    });
  }
}

for (const [name, anzahlStoerungen, anzahl] of [
  ["erst beim dritten Versuch lesen, zaehlt der beendete Anruf nicht", NACHSCHAU_VERSUCHE - 1, 0],
  ["auch beim dritten Versuch nicht lesen, zaehlt der Anruf als ohne Endstatus, weil sein Ende nicht belegt ist", NACHSCHAU_VERSUCHE, 1],
]) {
  test(`Stresslauf: laesst sich die Anrufliste eines Kunden nach der Erholung ${name}`, async (t) => {
    const nachschau = { listeGestoert: { art: "gateway", anzahl: anzahlStoerungen } };
    const lauf = await laufe(t, { ueberlast: { [AUSGEHEND]: { haengt: true } }, danach: { [AUSGEHEND]: "completed" }, nachschau });
    pruefeAnrufeOhneEndstatus(lauf, anzahl);
  });
}

test("Stresslauf: scheitert die Nachschau der offenen Anrufe als Ganzes, bleibt das Ergebnis des Laufs erhalten und alle offenen Anrufe zaehlen als ohne Endstatus", async (t) => {
  const lauf = await laufe(t, { ueberlast: { [EINGEHEND]: { haengt: true }, [AUSGEHEND]: { haengt: true } }, nachschauScheitert: true });
  pruefeAnrufeOhneEndstatus(lauf, 2);
  assert.equal(lauf.engpass?.stufe, 10, "der gefundene Engpass geht nicht verloren");
});

function frueherAnruf(index, richtung, ende) {
  const beginn = JETZT_MS - EINE_MINUTE_MS;
  return { kunde: `k6-bestand-${index}@last.invalid`, id: `call_frueher_${index}`, nummer: "+4915199999999", richtung, ausgeloest: beginn, beginn, ende, dauerMs: EINE_MINUTE_MS, rueckfrage: null, gestoerteAbfragen: 0, fall: {} };
}

function pruefeSelberKunde(lauf, kunde) {
  const { anrufe } = lauf.starts[UEBERLAST];
  const neuer = anrufe.find(({ iteration }) => iteration === kunde);
  assert.equal(neuer?.kunde, anrufe[0].kunde, "der aeltere Anruf und der aus der Ueberlast gehoeren demselben Kunden");
}

for (const [richtung, kunde, wert] of [
  ["ausgehender", AUSGEHEND, "ausgehend"],
  ["eingehender", EINGEHEND, "eingehend"],
]) {
  test(`Stresslauf: ein ${richtung} Anruf eines Bestandskunden, der in der Ueberlast verloren geht, zaehlt, auch wenn ein aelterer Anruf desselben Kunden beendet in der Liste steht`, async (t) => {
    const lauf = await laufe(t, {
      bestand: BESTAND,
      vorher: [frueherAnruf(kunde, wert, JETZT_MS)],
      ueberlast: { [kunde]: { haengt: true, nieInListe: true } },
      danach: { [kunde]: NICHT_DA },
    });
    pruefeSelberKunde(lauf, kunde);
    pruefeAnrufeOhneEndstatus(lauf, 1);
  });

  test(`Stresslauf: ein aelterer haengender Anruf eines Bestandskunden zaehlt nicht, wenn sein ${richtung} Anruf aus der Ueberlast beendet ist`, async (t) => {
    const lauf = await laufe(t, {
      bestand: BESTAND,
      vorher: [frueherAnruf(kunde, wert, null)],
      ueberlast: { [kunde]: { haengt: true } },
      danach: { [kunde]: "completed" },
    });
    pruefeSelberKunde(lauf, kunde);
    pruefeAnrufeOhneEndstatus(lauf, 0);
  });
}

test("Stresslauf: haben alle Anrufe der Ueberlast schon in ihrer Stufe einen Endstatus, startet k6 nach der Erholungsstufe nicht noch einmal", async (t) => {
  const lauf = await laufe(t);
  assert.deepEqual(raten(lauf), RATEN);
  pruefeAnrufeOhneEndstatus(lauf, 0);
});

test("Stresslauf: die Nachschau offener Anrufe folgt auf Erholungsstufe und Endwerte, ruft niemanden an und bleibt innerhalb von 5 Minuten und 10 gleichzeitigen Kunden", async (t) => {
  const lauf = await laufe(t, { ueberlast: { [AUSGEHEND]: { haengt: true } } });
  assert.equal(lauf.starts.length, NACHSCHAU + 1, "genau ein weiterer Start von k6 nach der Erholungsstufe");
  assert.deepEqual(raten(lauf).slice(0, NACHSCHAU), RATEN);
  assert.equal(anrufeIn(lauf, UEBERLAST), KUNDEN.length);
  assert.equal(anrufeIn(lauf, NACHSCHAU), 0, "die Nachschau loest keinen Anruf aus");
  assert.deepEqual([...new Set(lauf.endwerteNach)], [ERHOLUNG], "die Endwerte gelten fuer das Ende der Erholungsstufe, nicht fuer die Zeit nach der Nachschau");
  const { szenarien } = lauf.starts[NACHSCHAU];
  assert.deepEqual(Object.keys(szenarien), ["nachschau"]);
  const { vus, maxDuration } = szenarien.nachschau;
  assert.ok(vus <= NACHSCHAU_GLEICHZEITIG, `hoechstens ${NACHSCHAU_GLEICHZEITIG} Kunden gleichzeitig, waren ${vus}`);
  assert.equal(maxDuration, `${NACHSCHAU_HOECHSTENS_MIN}m`, "die Frist im Workflow rechnet mit 5 Minuten Nachschau");
});

test("Stresslauf: weder Protokoll noch Ergebnis nennen Rufnummern, Zugaenge oder einzelne Anrufe der Ueberlast", async (t) => {
  const lauf = await laufe(t, { ueberlast: { [EINGEHEND]: { haengt: true }, [AUSGEHEND]: { haengt: true } } });
  assert.equal(lauf.erholung.anrufeOhneEndstatus, 2);
  const { anrufe } = lauf.starts[UEBERLAST];
  const ausgegeben = [lauf.meldung, lauf.kurveDatei, lauf.zusammenfassung];
  for (const text of [...ausgegeben, lauf.protokollText]) {
    for (const geheim of [...anrufe.map(({ nummer }) => nummer), EIGENE_NUMMER, MCP_TOKEN, ERSATZ_ZUGANG_TESTWERT]) assert.ok(!text.includes(geheim), `${geheim} steht in: ${text}`);
  }
  for (const text of ausgegeben) {
    for (const { id, kunde } of anrufe) assert.ok(!text.includes(id) && !text.includes(kunde), `ein einzelner Anruf steht in: ${text}`);
  }
});
