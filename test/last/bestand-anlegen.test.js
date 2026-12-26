import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import pg from "pg";
import { parse } from "yaml";

import { STAGING_ADRESSE } from "../../scripts/last/ziel.mjs";
import { ERSATZ_ZUGANG_TESTWERT } from "../gemeinsam/erfundene-geheimnisse.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import { laeuft, textMitAusdruecken } from "../helpers/workflow-ausdruck.js";
import { makePgStoreMitSperre } from "../pg-helpers.js";
import { baueErsatz, kenntDenWegNicht } from "./ersatz-attrappe.js";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const STATUS_TOKEN = "status-token-nur-im-test-0123456789abcdef";
const ERSATZ = "https://ersatz-bestand.example.invalid";
const DATENBANK_KENNWORT = "bestand-kennwort-nur-im-test";
const DATENBANK_ADRESSE = `postgres://hermes:${DATENBANK_KENNWORT}@datenbank-bestand.example.invalid:5432/hermes`;
const UNERREICHBARE_DATENBANK = `postgres://hermes:${DATENBANK_KENNWORT}@127.0.0.1:1/hermes`;
const AUSGABE_DATEI = "/tmp/github-output-bestand";
const ZUSAMMENFASSUNG_DATEI = "/tmp/github-summary-bestand";
const START_MS = 1_800_000_000_000;
const EINE_STUNDE_MS = 3_600_000;
const EINE_STUNDE_S = 3600;
const HTTP_OK = 200;
const HTTP_WEITERLEITUNG = 302;
const STANDARD_GESPRAECH_MS = 50_000;
const GROESSE_VORHER = 400_000_000;
const GROESSE_NACHHER = 600_000_000;
const STAGING_SPEICHER_5_GB = 5_000_000_000;
const ACHTZIG_PROZENT_VON_5_GB = 4_000_000_000;
const KNAPP_UNTER_4_GB = 3_999_999_999;
const KNAPP_UEBER_ALTER_1_GB_GRENZE = 800_000_001;
const SOLL = Object.freeze({ S1: { kunden: 1000, anrufe: 50 }, S2: { kunden: 10_000, anrufe: 50 }, S3: { kunden: 100_000, anrufe: 5 } });
const ZWEITER_TEIL = 1;
const S1_ANRUFE_GEZAEHLT = 48_000;
const KEINE_TESTKUNDEN = Object.freeze({ kunden: 0, anrufe: 0, ohneAnruf: 0, naechsteNummer: 0 });

const UMGEBUNG = Object.freeze({
  STAGING_STATUS_TOKEN: STATUS_TOKEN,
  STAGING_ERSATZ_ZUGANG: ERSATZ_ZUGANG_TESTWERT,
  STAGING_ERSATZ_ADRESSE: ERSATZ,
  STAGING_DATENBANK_URL: DATENBANK_ADRESSE,
  GITHUB_SHA: COMMIT,
  KUNDEN_VORHER: "0",
  ANRUFE_VORHER: "0",
  NUMMER_AB: "0",
  GITHUB_OUTPUT: AUSGABE_DATEI,
  GITHUB_STEP_SUMMARY: ZUSAMMENFASSUNG_DATEI,
});

const stufenModul = await import("../../scripts/last/bestand-stufen.mjs").catch(() => ({}));
const bestandModul = await import("../../scripts/last/bestand.mjs").catch(() => ({}));
const datenbankModul = await import("../../scripts/last/bestand-datenbank.mjs").catch(() => ({}));
const WORKFLOW_TEXT = (() => {
  try {
    return readFileSync(new URL("../../.github/workflows/bestand.yml", import.meta.url), "utf8");
  } catch {
    return "";
  }
})();
const STAGING_WORKFLOW = parse(readFileSync(new URL("../../.github/workflows/staging.yml", import.meta.url), "utf8"));

function funktion(modul, datei, name) {
  assert.equal(typeof modul[name], "function", `${datei} exportiert ${name}`);
  return modul[name];
}

const fuehreBestandAus = (modus, optionen) => funktion(bestandModul, "scripts/last/bestand.mjs", "fuehreBestandAus")(modus, optionen);
const teileVon = (stufe) => funktion(stufenModul, "scripts/last/bestand-stufen.mjs", "teileVon")(stufe);

function grenzeBytes() {
  const grenze = stufenModul.GROESSE_GRENZE_BYTES;
  assert.equal(typeof grenze, "number", "scripts/last/bestand-stufen.mjs exportiert die Groessengrenze GROESSE_GRENZE_BYTES");
  return grenze;
}

const loginNach = (ursprung) => new Response(null, { status: HTTP_WEITERLEITUNG, headers: { location: `${ursprung}/user_management/authorize?client_id=c&state=s` } });

const STANDARD_AUFBAU = Object.freeze({
  anrufe: "attrappe",
  commit: COMMIT,
  ersatz: {},
  loginZiel: ERSATZ,
  adresse: undefined,
  bestand: KEINE_TESTKUNDEN,
  groesse: GROESSE_VORHER,
  umgebung: {},
  jetztMs: START_MS,
});

const loginAntwort = (loginZiel) => (loginZiel === null ? new Response("<html></html>", { status: HTTP_OK }) : loginNach(loginZiel));
const mitAdresse = (adresse) => (adresse === undefined ? {} : { adresse });

function aufbau(einstellungen = {}) {
  const { anrufe, commit, ersatz: ersatzFall, loginZiel, adresse, bestand, groesse, umgebung, jetztMs } = { ...STANDARD_AUFBAU, ...einstellungen };
  const ersatz = baueErsatz(ersatzFall);
  const stand = { ersatz, urls: [], k6: [], datenbanken: [], datenbankAufrufe: [], angehaengt: [], ausgabe: [] };
  const staging = {
    "/healthz": () => new Response(JSON.stringify({ ok: true, commit }), { status: HTTP_OK }),
    "/intern/status": (anfrage) => {
      const kopf = anrufe === null || anfrage.headers.authorization !== `Bearer ${STATUS_TOKEN}` ? {} : { "x-hermes-anrufe": anrufe };
      return new Response("{}", { status: HTTP_OK, headers: kopf });
    },
    "/auth/login": () => loginAntwort(loginZiel),
  };
  const abfrage = async (url, anfrage) => {
    stand.urls.push(url);
    const adresse = new URL(url);
    if (adresse.origin === ERSATZ) return ersatz.abfrage(url, anfrage);
    return staging[adresse.pathname](anfrage);
  };
  const oeffneDatenbank = async (adresse) => {
    stand.datenbanken.push(adresse);
    return {
      groesse: async () => {
        stand.datenbankAufrufe.push("groesse");
        return groesse;
      },
      zaehleBestand: async () => {
        stand.datenbankAufrufe.push("zaehleBestand");
        return bestand;
      },
      schliessen: async () => {
        stand.datenbankAufrufe.push("schliessen");
      },
    };
  };
  const fuehreAus = async (befehl, konfiguration) => {
    stand.k6.push({ befehl, konfiguration, werte: ersatz.werte() });
    return { fehlerquoteProzent: 0 };
  };
  const optionen = {
    umgebung: { ...UMGEBUNG, ...umgebung },
    abfrage,
    oeffneDatenbank,
    fuehreAus,
    k6Befehl: ["k6"],
    jetztMs: () => jetztMs,
    haengeAn: (datei, text) => stand.angehaengt.push({ datei, text }),
    ausgabe: (zeile) => stand.ausgabe.push(zeile),
    ...mitAdresse(adresse),
  };
  return { stand, optionen };
}

function ausgabeWerte(stand) {
  const zeilen = stand.angehaengt.filter(({ datei }) => datei === AUSGABE_DATEI).flatMap(({ text }) => text.split("\n"));
  return Object.fromEntries(zeilen.filter((zeile) => zeile.includes("=")).map((zeile) => [zeile.slice(0, zeile.indexOf("=")), zeile.slice(zeile.indexOf("=") + 1)]));
}

function ergebnisZeile(stand) {
  const zeilen = stand.ausgabe.filter((zeile) => typeof zeile === "string" && zeile.trim().startsWith("{"));
  assert.equal(zeilen.length, 1, `das Ergebnis steht als genau eine JSON-Zeile in der Ausgabe, waren ${JSON.stringify(stand.ausgabe)}`);
  return JSON.parse(zeilen[0]);
}

const pfade = (stand) => stand.urls.map((url) => new URL(url).pathname);

test("Bestand H2 Vorbereiten: Staging gleicher Stand, ohne echte Telefonie, am Ersatz angebunden und ohne Testkunden, die Teile der Stufe, die Groesse vorher und der Beginn gehen in die Job-Ausgabe", async () => {
  const { stand, optionen } = aufbau({ umgebung: { BESTAND: "S2" } });
  await fuehreBestandAus("vorbereiten", optionen);
  assert.deepEqual(pfade(stand), ["/healthz", "/intern/status", "/auth/login"], "dieselben Pruefungen von Staging wie der Staging-Lastlauf, in derselben Reihenfolge");
  assert.ok(stand.urls.every((url) => [new URL(STAGING_ADRESSE).origin, ERSATZ].includes(new URL(url).origin)), "angefragt werden nur Staging und der Ersatz");
  assert.deepEqual(stand.datenbanken, [DATENBANK_ADRESSE], "die Datenbank kommt nur aus STAGING_DATENBANK_URL");
  assert.deepEqual(stand.k6, [], "die Vorbereitung startet kein k6");
  const werte = ausgabeWerte(stand);
  assert.deepEqual(JSON.parse(werte.teile ?? "null"), teileVon("S2").map(({ teil }) => teil), "teile nennt die Teilnummern der Stufe S2 als JSON-Liste");
  assert.equal(Number(werte.groesse_vorher), GROESSE_VORHER, "groesse_vorher ist pg_database_size vor dem Anlegen");
  assert.equal(Number(werte.beginn_ms), START_MS, "beginn_ms ist die Uhrzeit der Vorbereitung");
  assert.equal(werte.kunden_vorher, "0", "kunden_vorher nennt die Testkunden vor dem Anlegen");
});

const FREMDES_ZIEL = "https://hermes-produktion.example.invalid";
const HTTP_FEHLER = 503;

const ZIEL_ABBRUCH = ["das Ziel ist nicht die Staging-Adresse", { adresse: FREMDES_ZIEL }, /ziel_nicht_erlaubt/];

const VORBEREITEN_ABBRUECHE = [
  ["Staging meldet echte Telefonie", { anrufe: "echt" }, /anrufe_nicht_belegt_ohne_echte_telefonie/],
  ["Staging meldet die Anruflage gar nicht", { anrufe: null }, /anrufe_nicht_belegt_ohne_echte_telefonie/],
  ["Staging meldet einen anderen Stand", { commit: "f".repeat(40) }, /stand_unerwartet/],
  ZIEL_ABBRUCH,
  ["der Login von Staging leitet nicht zum Ersatz weiter", { loginZiel: FREMDES_ZIEL }, /ersatz_nicht_angebunden/],
  ["der Login von Staging leitet gar nicht weiter", { loginZiel: null }, /ersatz_nicht_angebunden/],
];

for (const [name, abweichung, grund] of VORBEREITEN_ABBRUECHE) {
  test(`Bestand H2 Vorbereiten bricht vor dem ersten Kunden ab, ohne k6 und ohne Datenbankzugriff: ${name}`, async () => {
    const { stand, optionen } = aufbau({ ...abweichung, umgebung: { BESTAND: "S1" } });
    await assert.rejects(fuehreBestandAus("vorbereiten", optionen), grund);
    assert.deepEqual(stand.k6, [], "k6 startet nicht");
    assert.deepEqual(stand.datenbanken, [], "die Datenbank wird nicht geoeffnet");
    assert.equal(ausgabeWerte(stand).teile, undefined, "ohne bestandene Pruefung gibt es keine Teile fuer das Anlegen");
  });
}

test("Bestand H2 Vorbereiten: bei einem fremden Ziel wird weder Staging noch der Ersatz angefragt", async () => {
  const { stand, optionen } = aufbau({ adresse: FREMDES_ZIEL, umgebung: { BESTAND: "S1" } });
  await assert.rejects(fuehreBestandAus("vorbereiten", optionen), /ziel_nicht_erlaubt/);
  assert.deepEqual(stand.urls, [], "die Ziel-Sperre greift vor der ersten Anfrage");
});

test("Bestand Vorbereiten: am Ersatz gelten 50 s Gespraechsdauer eines laufenden Lastlaufs, das Vorbereiten laesst sie stehen und gibt die Teile trotzdem aus", async () => {
  const vorher = { fehlerquote: 2, rueckfrageAnteil: 0, gespraechMs: STANDARD_GESPRAECH_MS };
  const { stand, optionen } = aufbau({ ersatz: { vorher }, umgebung: { BESTAND: "S1" } });
  await fuehreBestandAus("vorbereiten", optionen);
  assert.deepEqual(stand.ersatz.werte(), vorher, "die Werte des laufenden Lastlaufs gelten weiter");
  assert.deepEqual(stand.ersatz.aufrufe.filter((weg) => !weg.startsWith("GET ")), [], "das Vorbereiten aendert am Ersatz nichts");
  assert.deepEqual(JSON.parse(ausgabeWerte(stand).teile ?? "null"), teileVon("S1").map(({ teil }) => teil));
});

for (const name of ["STAGING_STATUS_TOKEN", "STAGING_ERSATZ_ZUGANG", "STAGING_ERSATZ_ADRESSE", "STAGING_DATENBANK_URL", "GITHUB_SHA"]) {
  test(`Bestand H2 Vorbereiten: fehlt ${name}, bricht es vor jeder Wirkung ab und nennt nur den Namen`, async () => {
    const { stand, optionen } = aufbau({ umgebung: { BESTAND: "S1", [name]: "  " } });
    await assert.rejects(fuehreBestandAus("vorbereiten", optionen), new RegExp(`${name}_fehlt`));
    assert.deepEqual(stand.urls, [], "Staging und Ersatz werden nicht angefragt");
    assert.deepEqual(stand.datenbanken, [], "die Datenbank wird nicht geoeffnet");
    assert.deepEqual(stand.k6, []);
  });
}

const vorhandene = (stufe, kunden) => ({ kunden, anrufe: kunden * SOLL[stufe].anrufe, ohneAnruf: 0, naechsteNummer: kunden });

const S1_ABGEBROCHEN = 181;
const S2_ZUR_HAELFTE = 4000;

const STARTBESTAENDE = [
  { name: "leerer Datenbank", stufe: "S1", bestand: vorhandene("S1", 0) },
  { name: "leerer Datenbank", stufe: "S2", bestand: vorhandene("S1", 0) },
  { name: "leerer Datenbank", stufe: "S3", bestand: vorhandene("S2", 0) },
  { name: "vollstaendigem S1", stufe: "S2", bestand: vorhandene("S1", SOLL.S1.kunden), teile: 8 },
  { name: "vollstaendigem S2", stufe: "S3", bestand: vorhandene("S2", SOLL.S2.kunden), teile: 14 },
  { name: "abgebrochenem S1 mit 181 Kunden ohne Luecke", stufe: "S1", bestand: { kunden: S1_ABGEBROCHEN, anrufe: 851, ohneAnruf: 48, naechsteNummer: S1_ABGEBROCHEN } },
  { name: "abgebrochenem S1 mit 181 Kunden, verstreut bis Nummer 999, 48 davon ohne Anruf", stufe: "S1", bestand: { kunden: S1_ABGEBROCHEN, anrufe: 851, ohneAnruf: 48, naechsteNummer: SOLL.S1.kunden } },
  { name: "abgebrochenem S2 mit 4000 Kunden, hoechste Nummer 5999", stufe: "S2", bestand: { ...vorhandene("S2", S2_ZUR_HAELFTE), naechsteNummer: 6000 } },
];

for (const { name, stufe, bestand, teile } of STARTBESTAENDE) {
  const fehlend = SOLL[stufe].kunden - bestand.kunden;
  test(`Bestand Stufen: ${stufe} auf ${name} legt genau die ${fehlend} fehlenden Kunden an, jeden einmal, ab der ersten freien Nummer ${bestand.naechsteNummer}`, async () => {
    const vorbereitung = aufbau({ bestand, umgebung: { BESTAND: stufe } });
    const code = await fuehreBestandAus("vorbereiten", vorbereitung.optionen);
    assert.equal(code, 0, "die Vorbereitung endet gruen");
    const werte = ausgabeWerte(vorbereitung.stand);
    assert.equal(werte.kunden_vorher, String(bestand.kunden), "die Vorbereitung gibt die vorhandenen Testkunden an die folgenden Jobs weiter");
    assert.equal(werte.nummer_ab, String(bestand.naechsteNummer), "die Vorbereitung gibt die erste freie Kundennummer an die folgenden Jobs weiter");
    assert.equal(werte.anrufe_vorher, String(bestand.anrufe), "die Vorbereitung gibt die Anrufe der vorhandenen Testkunden an den Abschluss weiter");
    const nummern = JSON.parse(werte.teile);
    if (teile !== undefined) assert.deepEqual(nummern, [...Array(teile).keys()], `${stufe} braucht nur ${teile} Teile fuer die fehlenden Kunden`);
    let naechster = bestand.naechsteNummer;
    for (const nummer of nummern) {
      const { stand, optionen } = aufbau({ umgebung: { BESTAND: stufe, TEIL: String(nummer), KUNDEN_VORHER: werte.kunden_vorher, NUMMER_AB: werte.nummer_ab } });
      await fuehreBestandAus("teil", optionen);
      const { bestand: teil } = stand.k6[0].konfiguration;
      assert.equal(teil.kundenAb, naechster, `Teil ${nummer} beginnt bei der naechsten freien Nummer und ueberspringt keine`);
      assert.ok(teil.kunden > 0, `Teil ${nummer} hat Kunden`);
      naechster += teil.kunden;
    }
    assert.equal(naechster - bestand.naechsteNummer, fehlend, `die Teile legen zusammen genau die ${fehlend} fehlenden Kunden an, keinen vorhandenen noch einmal`);
  });
}

for (const stufe of ["S1", "S2"]) {
  test(`Bestand Stufen: ${stufe} mit schon vollem Bestand endet gruen ohne Teile, startet kein k6 und laesst den Abschluss den Bestand melden`, async () => {
    const { stand, optionen } = aufbau({ bestand: vorhandene(stufe, SOLL[stufe].kunden), umgebung: { BESTAND: stufe } });
    const code = await fuehreBestandAus("vorbereiten", optionen);
    assert.equal(code, 0, "ein voller Bestand ist kein Abbruch");
    const werte = ausgabeWerte(stand);
    assert.deepEqual(JSON.parse(werte.teile ?? "null"), [], "es gibt keinen Teil zum Anlegen");
    assert.equal(werte.kunden_vorher, String(SOLL[stufe].kunden));
    assert.deepEqual(stand.k6, [], "k6 startet nicht");
  });
}

const UNPASSENDE_BESTAENDE = [
  ["S1", SOLL.S1.kunden + 1, "mehr als S1 verlangt"],
  ["S2", SOLL.S1.kunden - 1, "weniger als S1 hinterlaesst"],
  ["S2", SOLL.S2.kunden + 1, "mehr als S2 verlangt"],
  ["S3", SOLL.S1.kunden, "weniger als S2 hinterlaesst"],
  ["S3", SOLL.S2.kunden - 1, "weniger als S2 hinterlaesst"],
];

for (const [stufe, kunden, warum] of UNPASSENDE_BESTAENDE) {
  test(`Bestand Stufen: ${stufe} bricht bei ${kunden} vorhandenen Testkunden vor dem ersten Kunden ab, weil das ${warum}`, async () => {
    const { stand, optionen } = aufbau({ bestand: vorhandene("S1", kunden), umgebung: { BESTAND: stufe } });
    await assert.rejects(fuehreBestandAus("vorbereiten", optionen), (fehler) => {
      assert.match(fehler.message, /bestand_passt_nicht/);
      assert.match(fehler.message, new RegExp(`\\b${kunden}\\b`), "die Meldung nennt die gefundene Zahl");
      return true;
    });
    assert.deepEqual(stand.k6, [], "k6 startet nicht");
    assert.equal(ausgabeWerte(stand).teile, undefined, "ohne passenden Bestand gibt es keine Teile fuer das Anlegen");
  });
}

test("Bestand Stufen: eine Teilnummer hinter dem letzten fehlenden Kunden ist unbekannt und startet kein k6", async () => {
  const { stand, optionen } = aufbau({ umgebung: { BESTAND: "S2", TEIL: "8", KUNDEN_VORHER: String(SOLL.S1.kunden), NUMMER_AB: String(SOLL.S1.kunden) } });
  await assert.rejects(fuehreBestandAus("teil", optionen), /teil_unbekannt/);
  assert.deepEqual(stand.k6, []);
});

test("Bestand Stufen: kommt die Zahl der vorhandenen Kunden beim Teil nicht an, startet kein k6, statt wieder bei Kunde 0 zu beginnen", async () => {
  const { stand, optionen } = aufbau({ umgebung: { BESTAND: "S2", TEIL: "0", KUNDEN_VORHER: "" } });
  await assert.rejects(fuehreBestandAus("teil", optionen), /KUNDEN_VORHER_fehlt/);
  assert.deepEqual(stand.k6, []);
});

test("Bestand Stufen: kommt die erste freie Nummer beim Teil nicht an, startet kein k6, statt Kunden unter vorhandenen Nummern anzulegen", async () => {
  const { stand, optionen } = aufbau({ umgebung: { BESTAND: "S1", TEIL: "0", KUNDEN_VORHER: String(S1_ABGEBROCHEN), NUMMER_AB: "" } });
  await assert.rejects(fuehreBestandAus("teil", optionen), /NUMMER_AB_fehlt/);
  assert.deepEqual(stand.k6, []);
});

test("Bestand H2 Teil: nach erneuter Pruefung von Ziel und Telefonie und dem Einstellen des Ersatzes startet k6 mit genau den Kunden des Teils", async () => {
  const { stand, optionen } = aufbau({ umgebung: { BESTAND: "S2", TEIL: String(ZWEITER_TEIL) } });
  await fuehreBestandAus("teil", optionen);
  assert.ok(pfade(stand).includes("/intern/status"), "der Teil prueft die Telefonie erneut");
  assert.ok(pfade(stand).includes("/status"), "der Teil liest die Werte des Ersatzes zurueck");
  assert.ok(!pfade(stand).includes("/healthz"), "der Teil prueft den Stand nicht, Staging darf zwischen den Teilen neu gebaut sein");
  assert.equal(stand.k6.length, 1, "genau ein k6-Lauf je Teil");
  const eintrag = teileVon("S2")[ZWEITER_TEIL];
  const [{ befehl, konfiguration }] = stand.k6;
  assert.deepEqual(befehl, ["k6"]);
  assert.deepEqual(konfiguration, {
    bestand: { stufe: "S2", teil: ZWEITER_TEIL, kundenAb: eintrag.kundenAb, kunden: eintrag.kunden, anrufe: SOLL.S2.anrufe },
    ziele: [new URL(STAGING_ADRESSE).origin],
    ersatz: ERSATZ,
    ersatzZugang: ERSATZ_ZUGANG_TESTWERT,
  });
});

const TEIL_ABBRUECHE = [
  ["Staging meldet echte Telefonie", { anrufe: "echt" }, /anrufe_nicht_belegt_ohne_echte_telefonie/],
  ["Staging meldet die Anruflage gar nicht", { anrufe: null }, /anrufe_nicht_belegt_ohne_echte_telefonie/],
  ["der Ersatz antwortet auf /status mit einem Fehler", { ersatz: { status: () => new Response("{}", { status: HTTP_FEHLER }) } }, /ersatz_nicht_erreichbar/],
  ["der Ersatz kennt das Setzen der Werte nicht", { ersatz: { setzen: kenntDenWegNicht } }, /ersatz_veraltet/],
  ["der Ersatz bestaetigt die Gespraechsdauer nicht", { ersatz: { status: (stand) => Response.json({ ...stand, gespraechMs: STANDARD_GESPRAECH_MS }) } }, /ersatz_einstellungen_nicht_bestaetigt/],
  ZIEL_ABBRUCH,
];

for (const [name, abweichung, grund] of TEIL_ABBRUECHE) {
  test(`Bestand H2 Teil bricht vor seinem ersten Kunden ab, ohne k6 und ohne Datenbankzugriff: ${name}`, async () => {
    const { stand, optionen } = aufbau({ ...abweichung, umgebung: { BESTAND: "S2", TEIL: String(ZWEITER_TEIL) } });
    await assert.rejects(fuehreBestandAus("teil", optionen), grund);
    assert.deepEqual(stand.k6, [], "k6 startet nicht");
    assert.deepEqual(stand.datenbanken, [], "die Datenbank wird nicht geoeffnet");
  });
}

test("Bestand Teil: kennt der Ersatz das Setzen der Werte nicht, nennt die Job-Ausgabe grund ersatz_veraltet und was zu tun ist", async () => {
  const { stand, optionen } = aufbau({ ersatz: { setzen: kenntDenWegNicht }, umgebung: { BESTAND: "S2", TEIL: String(ZWEITER_TEIL) } });
  await assert.rejects(fuehreBestandAus("teil", optionen), /ersatz_veraltet/);
  assert.match(ausgabeWerte(stand).grund ?? "", /^ersatz_veraltet: .*Ersatz-Server.*ausgeliefert/);
});

test("Bestand Teil: bestaetigt der Ersatz die Werte nicht, nennt die Job-Ausgabe grund Name, Soll und Ist in einer Zeile", async () => {
  const status = (stand) => Response.json({ ...stand, gespraechMs: STANDARD_GESPRAECH_MS });
  const { stand, optionen } = aufbau({ ersatz: { status }, umgebung: { BESTAND: "S2", TEIL: String(ZWEITER_TEIL) } });
  await assert.rejects(fuehreBestandAus("teil", optionen), /ersatz_einstellungen_nicht_bestaetigt/);
  const [{ text }] = stand.angehaengt.filter(({ datei }) => datei === AUSGABE_DATEI);
  assert.match(text, /^grund=ersatz_einstellungen_nicht_bestaetigt: .+\n$/, "ein weiterer Zeilenumbruch wuerde die Job-Ausgabe zerstoeren");
  for (const teil of ["gespraechMs", "2000", String(STANDARD_GESPRAECH_MS)]) assert.ok(text.includes(teil), `${teil} fehlt in: ${text}`);
});

test("Bestand Teil: jeder Teil stellt den Ersatz auf 2 s Gespraechsdauer zurueck, auch wenn zwischen zwei Teilen ein Lastlauf lief", async () => {
  const { stand, optionen } = aufbau({ ersatz: { vorher: { fehlerquote: 2, rueckfrageAnteil: 0, gespraechMs: STANDARD_GESPRAECH_MS } }, umgebung: { BESTAND: "S2", TEIL: String(ZWEITER_TEIL) } });
  await fuehreBestandAus("teil", optionen).catch((fehler) => assert.fail(`der Teil stellt den Ersatz selbst ein, brach aber ab: ${fehler.message}`));
  assert.deepEqual(stand.k6.map(({ werte }) => werte), [{ fehlerquote: 0, rueckfrageAnteil: 10, gespraechMs: 2000 }], "diese Werte gelten, wenn k6 startet");
});

test("Bestand Teil: meldet Staging echte Telefonie, wird am Ersatz nichts veraendert", async () => {
  const { stand, optionen } = aufbau({ anrufe: "echt", umgebung: { BESTAND: "S2", TEIL: String(ZWEITER_TEIL) } });
  await assert.rejects(fuehreBestandAus("teil", optionen), /anrufe_nicht_belegt_ohne_echte_telefonie/);
  assert.deepEqual(stand.ersatz.aufrufe, []);
});

test("Bestand H2 Teil: bei einem fremden Ziel sperrt der Teil erneut, bevor Staging, der Ersatz oder die Datenbank angefragt wird", async () => {
  const { stand, optionen } = aufbau({ adresse: FREMDES_ZIEL, umgebung: { BESTAND: "S2", TEIL: String(ZWEITER_TEIL) } });
  await assert.rejects(fuehreBestandAus("teil", optionen), /ziel_nicht_erlaubt/);
  assert.deepEqual([stand.urls, stand.datenbanken, stand.k6], [[], [], []], "die Ziel-Sperre greift im Teil vor der ersten Anfrage");
});

test("Bestand H2 Teil: erreicht die Datenbank die Groessengrenze, startet der Teil nicht und nennt groessengrenze", async () => {
  const { stand, optionen } = aufbau({ groesse: grenzeBytes(), umgebung: { BESTAND: "S2", TEIL: String(ZWEITER_TEIL) } });
  await assert.rejects(fuehreBestandAus("teil", optionen), /groessengrenze/);
  assert.deepEqual(stand.k6, [], "ueber der Groessengrenze startet k6 nicht");
  assert.ok(stand.datenbankAufrufe.includes("groesse"), "die Groesse wird vor dem Teil gemessen");
  assert.equal(ausgabeWerte(stand).grund, "groessengrenze", "der Teil gibt den Grund groessengrenze als Job-Ausgabe grund weiter");
});

test("Bestand H2 Teil: knapp unter der Groessengrenze startet der Teil", async () => {
  const { stand, optionen } = aufbau({ groesse: grenzeBytes() - 1, umgebung: { BESTAND: "S2", TEIL: String(ZWEITER_TEIL) } });
  await fuehreBestandAus("teil", optionen);
  assert.equal(stand.k6.length, 1);
});

test("Bestand H2 Teil: ohne STAGING_DATENBANK_URL keine Anfrage, keine Datenbank und kein k6", async () => {
  const { stand, optionen } = aufbau({ umgebung: { BESTAND: "S2", TEIL: "0", STAGING_DATENBANK_URL: "" } });
  await assert.rejects(fuehreBestandAus("teil", optionen), /STAGING_DATENBANK_URL_fehlt/);
  assert.deepEqual([stand.urls, stand.datenbanken, stand.k6], [[], [], []]);
});

test("Bestand H2 Groessengrenze: die Speichergroesse der Staging-Datenbank steht als 5 GB in bestand-stufen.mjs, die Grenze liegt bei 80 Prozent davon", () => {
  assert.equal(stufenModul.STAGING_SPEICHER_BYTES, STAGING_SPEICHER_5_GB, "scripts/last/bestand-stufen.mjs exportiert STAGING_SPEICHER_BYTES = 5 GB");
  assert.equal(grenzeBytes(), ACHTZIG_PROZENT_VON_5_GB, "die Groessengrenze ist 80 % der Speichergroesse");
});

test("Bestand H2 Teil: bei 5 GB Speicher legt der Bestand bis knapp unter 4 GB an", async () => {
  const { stand, optionen } = aufbau({ groesse: KNAPP_UNTER_4_GB, umgebung: { BESTAND: "S2", TEIL: String(ZWEITER_TEIL) } });
  await fuehreBestandAus("teil", optionen);
  assert.equal(stand.k6.length, 1, "bei 3_999_999_999 Bytes startet k6 genau einmal");
});

test("Bestand H2 Teil: bei 4 GB gemessener Groesse bricht der Teil mit groessengrenze ab", async () => {
  const { stand, optionen } = aufbau({ groesse: ACHTZIG_PROZENT_VON_5_GB, umgebung: { BESTAND: "S2", TEIL: String(ZWEITER_TEIL) } });
  await assert.rejects(fuehreBestandAus("teil", optionen), /groessengrenze/);
  assert.deepEqual(stand.k6, [], "bei 4 GB startet k6 nicht");
  assert.equal(ausgabeWerte(stand).grund, "groessengrenze", "die Job-Ausgabe lautet grund=groessengrenze");
});

test("Bestand H2 Teil: ueber der alten 1-GB-Grenze (800_000_001 Bytes) startet der Teil", async () => {
  const { stand, optionen } = aufbau({ groesse: KNAPP_UEBER_ALTER_1_GB_GRENZE, umgebung: { BESTAND: "S2", TEIL: String(ZWEITER_TEIL) } });
  await fuehreBestandAus("teil", optionen);
  assert.equal(stand.k6.length, 1, "die alte Grenze von 80 % aus 1 GB haelt den Teil nicht mehr auf");
});

function abschluss({ kunden, anrufe, ohneAnruf = 0 }) {
  return aufbau({
    bestand: { kunden, anrufe, ohneAnruf },
    groesse: GROESSE_NACHHER,
    jetztMs: START_MS + EINE_STUNDE_MS,
    umgebung: { BESTAND: "S1", GROESSE_VORHER: String(GROESSE_VORHER), BEGINN_MS: String(START_MS) },
  });
}

test("Bestand H2 Abschluss: das Ergebnis nennt Stufe, Soll, gezaehlte Kunden und Anrufe, Laufzeit seit Beginn und die Groesse vorher und nachher", async () => {
  const { stand, optionen } = abschluss({ kunden: SOLL.S1.kunden, anrufe: S1_ANRUFE_GEZAEHLT });
  const code = await fuehreBestandAus("abschliessen", optionen);
  assert.equal(code, 0, "mit allen Soll-Kunden ist der Lauf gruen");
  const ergebnis = ergebnisZeile(stand);
  const felder = ["stufe", "sollKunden", "sollAnrufe", "kunden", "anrufe", "laufzeitS", "groesseVorherBytes", "groesseNachherBytes"];
  assert.deepEqual(Object.fromEntries(felder.map((feld) => [feld, ergebnis[feld]])), {
    stufe: "S1",
    sollKunden: SOLL.S1.kunden,
    sollAnrufe: SOLL.S1.kunden * SOLL.S1.anrufe,
    kunden: SOLL.S1.kunden,
    anrufe: S1_ANRUFE_GEZAEHLT,
    laufzeitS: EINE_STUNDE_S,
    groesseVorherBytes: GROESSE_VORHER,
    groesseNachherBytes: GROESSE_NACHHER,
  });
  assert.deepEqual(stand.urls, [], "der Abschluss fragt Staging nicht an");
  assert.deepEqual(stand.k6, []);
  const zusammenfassungen = stand.angehaengt.filter(({ datei }) => datei === ZUSAMMENFASSUNG_DATEI);
  const zusammenfassung = zusammenfassungen.map(({ text }) => text).join("");
  for (const wert of ["S1", String(S1_ANRUFE_GEZAEHLT), String(EINE_STUNDE_S), String(GROESSE_VORHER), String(GROESSE_NACHHER)]) {
    assert.ok(zusammenfassung.includes(wert), `die Zusammenfassung des Workflow-Laufs nennt ${wert}`);
  }
});

test("Bestand H2 Abschluss: liegen die angelegten Kunden unter dem Soll, ist der Lauf rot und nennt die tatsaechliche Zahl", async () => {
  const { stand, optionen } = abschluss({ kunden: SOLL.S1.kunden - 1, anrufe: S1_ANRUFE_GEZAEHLT });
  const code = await fuehreBestandAus("abschliessen", optionen);
  assert.notEqual(code, 0, "weniger Testkunden als das Soll machen den Lauf rot");
  assert.equal(ergebnisZeile(stand).kunden, SOLL.S1.kunden - 1);
});

const S2_TEILE_VOR_DER_GRENZE = 6;

function zusammenfassungVon(stand) {
  const eintraege = stand.angehaengt.filter(({ datei }) => datei === ZUSAMMENFASSUNG_DATEI);
  return eintraege.map(({ text }) => text).join("");
}

test("Bestand H2 Abschluss: hat ein Teil an der Groessengrenze abgebrochen, nennen JSON-Zeile und Zusammenfassung groessengrenze und die bis dahin angelegten Kunden, und der Lauf ist rot", async () => {
  const angelegt = teileVon("S2")
    .slice(0, S2_TEILE_VOR_DER_GRENZE)
    .reduce((summe, { kunden }) => summe + kunden, 0);
  const { stand, optionen } = aufbau({
    bestand: { kunden: angelegt, anrufe: angelegt * SOLL.S2.anrufe, ohneAnruf: 0 },
    groesse: GROESSE_NACHHER,
    jetztMs: START_MS + EINE_STUNDE_MS,
    umgebung: { BESTAND: "S2", GROESSE_VORHER: String(GROESSE_VORHER), BEGINN_MS: String(START_MS), ANLEGEN_ERGEBNIS: "failure", ANLEGEN_GRUND: "groessengrenze" },
  });
  const code = await fuehreBestandAus("abschliessen", optionen);
  assert.notEqual(code, 0, "ein Abbruch an der Groessengrenze macht den Lauf rot");
  const ergebnis = ergebnisZeile(stand);
  assert.equal(ergebnis.kunden, angelegt, "das Ergebnis nennt die bis zur Grenze angelegten Kunden");
  assert.ok(JSON.stringify(ergebnis).includes("groessengrenze"), `die JSON-Zeile nennt den Grund groessengrenze, war ${JSON.stringify(ergebnis)}`);
  const zusammenfassung = zusammenfassungVon(stand);
  assert.ok(zusammenfassung.includes("groessengrenze"), "die Zusammenfassung des Workflow-Laufs nennt den Grund groessengrenze");
});

const HALBER_BESTAND_S2 = 5000;
const ANRUFE_S1 = 50_000;
const ANRUFE_S2 = 500_000;
const S1_ABGEBROCHEN_ANRUFE = 851;
const S1_ABGEBROCHEN_OHNE_ANRUF = 48;
const S1_FORTGESETZT_SOLL_ANRUFE = 41_801;
const S1_EIN_KUNDE_OHNE_ANRUF_ANRUFE = 49_950;
const ABSCHLUESSE = [
  { name: "S1 auf leerer Datenbank", stufe: "S1", vorher: 0, anrufeVorher: 0, gezaehlt: 1000, neu: 1000, anrufe: ANRUFE_S1, sollAnrufe: ANRUFE_S1, gruen: true },
  { name: "S2 nach S1", stufe: "S2", vorher: 1000, anrufeVorher: ANRUFE_S1, gezaehlt: 10_000, neu: 9000, anrufe: ANRUFE_S2, sollAnrufe: ANRUFE_S2, gruen: true },
  { name: "S2 nach S1, bei 5000 Kunden abgebrochen", stufe: "S2", vorher: 1000, anrufeVorher: ANRUFE_S1, gezaehlt: HALBER_BESTAND_S2, neu: 4000, anrufe: 250_000, sollAnrufe: ANRUFE_S2, gruen: false },
  { name: "S2 nach S1, in dem ein Kunde ohne Anruf blieb", stufe: "S2", vorher: 1000, anrufeVorher: S1_EIN_KUNDE_OHNE_ANRUF_ANRUFE, ohneAnruf: 1, gezaehlt: 10_000, neu: 9000, anrufe: 499_950, sollAnrufe: 499_950, gruen: false },
  { name: "S3 nach S2", stufe: "S3", vorher: 10_000, anrufeVorher: ANRUFE_S2, gezaehlt: 100_000, neu: 90_000, anrufe: 950_000, sollAnrufe: 950_000, gruen: true },
  { name: "S3 auf leerer Datenbank", stufe: "S3", vorher: 0, anrufeVorher: 0, gezaehlt: 100_000, neu: 100_000, anrufe: 500_000, sollAnrufe: 500_000, gruen: true },
  {
    name: "S1, fortgesetzt nach Abbruch bei 181 Kunden mit 851 Anrufen, 48 ohne Anruf",
    stufe: "S1",
    vorher: S1_ABGEBROCHEN,
    anrufeVorher: S1_ABGEBROCHEN_ANRUFE,
    ohneAnruf: S1_ABGEBROCHEN_OHNE_ANRUF,
    gezaehlt: 1000,
    neu: 819,
    anrufe: S1_FORTGESETZT_SOLL_ANRUFE,
    sollAnrufe: S1_FORTGESETZT_SOLL_ANRUFE,
    gruen: false,
  },
  { name: "S1 auf schon vollem Bestand, anlegen uebersprungen", stufe: "S1", vorher: 1000, anrufeVorher: ANRUFE_S1, gezaehlt: 1000, neu: 0, anrufe: ANRUFE_S1, sollAnrufe: ANRUFE_S1, anlegen: "skipped", gruen: true },
  { name: "S1 auf schon vollem Bestand mit einem Kunden ohne Anruf, anlegen uebersprungen", stufe: "S1", vorher: 1000, anrufeVorher: S1_EIN_KUNDE_OHNE_ANRUF_ANRUFE, ohneAnruf: 1, gezaehlt: 1000, neu: 0, anrufe: S1_EIN_KUNDE_OHNE_ANRUF_ANRUFE, sollAnrufe: S1_EIN_KUNDE_OHNE_ANRUF_ANRUFE, anlegen: "skipped", gruen: false },
];

for (const { name, stufe, vorher, anrufeVorher, ohneAnruf = 0, gezaehlt, neu, anrufe, sollAnrufe, anlegen = "success", gruen } of ABSCHLUESSE) {
  test(`Bestand Stufen: der Abschluss von ${name} nennt ${vorher} vorhandene, ${neu} neue und ${gezaehlt} gezaehlte Kunden, ${ohneAnruf} ohne Anruf, Soll ${sollAnrufe} Anrufe aus ${anrufeVorher} vorhandenen plus denen der neuen Kunden, und ist ${gruen ? "gruen" : "rot"}`, async () => {
    const { stand, optionen } = aufbau({
      bestand: { kunden: gezaehlt, anrufe, ohneAnruf },
      groesse: GROESSE_NACHHER,
      jetztMs: START_MS + EINE_STUNDE_MS,
      umgebung: { BESTAND: stufe, KUNDEN_VORHER: String(vorher), ANRUFE_VORHER: String(anrufeVorher), GROESSE_VORHER: String(GROESSE_VORHER), BEGINN_MS: String(START_MS), ANLEGEN_ERGEBNIS: anlegen },
    });
    const code = await fuehreBestandAus("abschliessen", optionen);
    const ergebnis = ergebnisZeile(stand);
    assert.deepEqual(
      { kundenVorher: ergebnis.kundenVorher, kundenNeu: ergebnis.kundenNeu, kunden: ergebnis.kunden, ohneAnruf: ergebnis.ohneAnruf, sollAnrufe: ergebnis.sollAnrufe },
      { kundenVorher: vorher, kundenNeu: neu, kunden: gezaehlt, ohneAnruf, sollAnrufe },
    );
    const zusammenfassung = zusammenfassungVon(stand);
    for (const zahl of [vorher, neu, gezaehlt, ohneAnruf, sollAnrufe]) assert.match(zusammenfassung, new RegExp(`\\b${zahl}\\b`), `die Zusammenfassung nennt ${zahl}`);
    assert.equal(code === 0, gruen);
  });
}

test("Bestand Stufen: ein nach Abbruch fortgesetztes S1 meldet im Abschluss das Anruf-Soll aus den 851 vorhandenen Anrufen plus 50 je neuem Kunden, mit den Zahlen aus der Vorbereitung", async () => {
  const vorhanden = { kunden: S1_ABGEBROCHEN, anrufe: S1_ABGEBROCHEN_ANRUFE, ohneAnruf: S1_ABGEBROCHEN_OHNE_ANRUF, naechsteNummer: SOLL.S1.kunden };
  const vorbereitung = aufbau({ bestand: vorhanden, umgebung: { BESTAND: "S1" } });
  await fuehreBestandAus("vorbereiten", vorbereitung.optionen);
  const werte = ausgabeWerte(vorbereitung.stand);
  const nachher = { kunden: SOLL.S1.kunden, anrufe: S1_FORTGESETZT_SOLL_ANRUFE, ohneAnruf: S1_ABGEBROCHEN_OHNE_ANRUF };
  const { stand, optionen } = aufbau({
    bestand: nachher,
    groesse: GROESSE_NACHHER,
    jetztMs: START_MS + EINE_STUNDE_MS,
    umgebung: { BESTAND: "S1", KUNDEN_VORHER: werte.kunden_vorher, ANRUFE_VORHER: werte.anrufe_vorher, GROESSE_VORHER: werte.groesse_vorher, BEGINN_MS: werte.beginn_ms, ANLEGEN_ERGEBNIS: "success" },
  });
  const code = await fuehreBestandAus("abschliessen", optionen);
  const ergebnis = ergebnisZeile(stand);
  assert.equal(ergebnis.sollAnrufe, S1_FORTGESETZT_SOLL_ANRUFE, "Soll = 851 vorhandene Anrufe + 819 neue Kunden x 50");
  assert.equal(ergebnis.kundenNeu, SOLL.S1.kunden - S1_ABGEBROCHEN);
  assert.equal(ergebnis.ohneAnruf, S1_ABGEBROCHEN_OHNE_ANRUF, "die Kunden ohne Anruf aus dem Abbruch stehen ehrlich im Ergebnis");
  assert.notEqual(code, 0, "Kunden ohne Anruf lassen den Abschluss rot");
});

const NEUE_KUNDEN_S2 = SOLL.S2.kunden - SOLL.S1.kunden;
const NEUE_OHNE_ANRUF = NEUE_KUNDEN_S2 - 1;

test("Bestand Stufen: haben fast alle neuen Kunden von S2 keinen Anruf, ist der Abschluss rot und nennt ihre Zahl, auch wenn die Anrufe aus S1 in der Summe reichen", async () => {
  const { stand, optionen } = aufbau({
    bestand: { kunden: SOLL.S2.kunden, anrufe: ANRUFE_S1 + 1, ohneAnruf: NEUE_OHNE_ANRUF },
    groesse: GROESSE_NACHHER,
    jetztMs: START_MS + EINE_STUNDE_MS,
    umgebung: { BESTAND: "S2", KUNDEN_VORHER: String(SOLL.S1.kunden), ANRUFE_VORHER: String(ANRUFE_S1), GROESSE_VORHER: String(GROESSE_VORHER), BEGINN_MS: String(START_MS) },
  });
  const code = await fuehreBestandAus("abschliessen", optionen);
  assert.notEqual(code, 0, "Kunden ohne Anruf machen den Lauf rot");
  assert.equal(ergebnisZeile(stand).ohneAnruf, NEUE_OHNE_ANRUF, "die JSON-Zeile nennt die Kunden ohne Anruf");
  assert.match(zusammenfassungVon(stand), new RegExp(`\\b${NEUE_OHNE_ANRUF}\\b`), "die Zusammenfassung nennt die Kunden ohne Anruf");
});

const S1_BESTAENDE = [
  { name: "alle 1000 Kunden mit Anruf, aber weniger Anrufe als das Soll", bestand: { kunden: 1000, anrufe: S1_ANRUFE_GEZAEHLT, ohneAnruf: 0, naechsteNummer: 1000 }, s1Gruen: true, s2Grund: null },
  { name: "1000 Kunden, einer davon ohne Anruf", bestand: { kunden: 1000, anrufe: 49_950, ohneAnruf: 1, naechsteNummer: 1000 }, s1Gruen: false, s2Grund: null },
  { name: "ein Kunde mehr als das Soll", bestand: { kunden: 1001, anrufe: 50_050, ohneAnruf: 0, naechsteNummer: 1001 }, s1Gruen: false, s2Grund: null },
  { name: "ein Kunde weniger als das Soll", bestand: { kunden: 999, anrufe: 49_950, ohneAnruf: 0, naechsteNummer: 999 }, s1Gruen: false, s2Grund: /bestand_passt_nicht/ },
];

for (const { name, bestand, s1Gruen, s2Grund } of S1_BESTAENDE) {
  const erwartung = `der Abschluss von S1 ist ${s1Gruen ? "gruen" : "rot"}, und S2 ${s2Grund === null ? "startet darauf" : "bricht vor dem ersten Kunden ab"}`;
  test(`Bestand Stufen: ${name}: ${erwartung}`, async () => {
    const ende = abschluss(bestand);
    const code = await fuehreBestandAus("abschliessen", ende.optionen);
    const { stand, optionen } = aufbau({ bestand, umgebung: { BESTAND: "S2" } });
    const start = fuehreBestandAus("vorbereiten", optionen);
    if (s2Grund === null) {
      await start;
      assert.equal(ausgabeWerte(stand).kunden_vorher, String(bestand.kunden), "S2 setzt auf diesem Bestand auf, Kunden ohne Anruf sperren nicht");
    } else {
      await assert.rejects(start, s2Grund);
      assert.equal(ausgabeWerte(stand).teile, undefined, "es gibt keine Teile fuer das Anlegen");
    }
    assert.deepEqual(stand.k6, [], "die Vorbereitung startet kein k6");
    assert.equal(code === 0, s1Gruen, "der Abschluss von S1 ist genau dann gruen, wenn alle Kunden mit Anruf da sind");
  });
}

test("Bestand Stufen: kommt die Zahl der vorhandenen Kunden beim Abschluss nicht an, bricht er ab, statt alle Kunden als neu zu melden", async () => {
  const { stand, optionen } = aufbau({ umgebung: { BESTAND: "S1", KUNDEN_VORHER: "", GROESSE_VORHER: "1", BEGINN_MS: String(START_MS) } });
  await assert.rejects(fuehreBestandAus("abschliessen", optionen), /KUNDEN_VORHER_fehlt/);
  assert.deepEqual(stand.ausgabe, [], "es gibt kein Ergebnis mit falschen Zahlen");
});

test("Bestand Stufen: kommen die Anrufe der vorhandenen Kunden beim Abschluss nicht an, bricht er ab, statt ein falsches Anruf-Soll zu melden", async () => {
  const { stand, optionen } = aufbau({ umgebung: { BESTAND: "S1", KUNDEN_VORHER: String(S1_ABGEBROCHEN), ANRUFE_VORHER: "", GROESSE_VORHER: "1", BEGINN_MS: String(START_MS) } });
  await assert.rejects(fuehreBestandAus("abschliessen", optionen), /ANRUFE_VORHER_fehlt/);
  assert.deepEqual(stand.ausgabe, [], "es gibt kein Ergebnis mit falschen Zahlen");
  assert.deepEqual(stand.angehaengt, [], "es gibt keine Zusammenfassung mit falschen Zahlen");
});

test("Bestand H2 Abschluss: ohne STAGING_DATENBANK_URL wird keine Datenbank geoeffnet", async () => {
  const { stand, optionen } = aufbau({ umgebung: { BESTAND: "S1", GROESSE_VORHER: "1", BEGINN_MS: String(START_MS), STAGING_DATENBANK_URL: "" } });
  await assert.rejects(fuehreBestandAus("abschliessen", optionen), /STAGING_DATENBANK_URL_fehlt/);
  assert.deepEqual(stand.datenbanken, []);
});

test("Bestand H2 Geheimnis: scheitert die Verbindung zur Datenbank, nennen weder Fehler noch Ausgabe die Adresse", async () => {
  const { optionen, stand } = aufbau({ umgebung: { BESTAND: "S1", STAGING_DATENBANK_URL: UNERREICHBARE_DATENBANK } });
  const { oeffneDatenbank, ...ohneDatenbank } = optionen;
  assert.equal(typeof oeffneDatenbank, "function");
  const meldung = await fuehreBestandAus("vorbereiten", ohneDatenbank).then(
    () => assert.fail("eine unerreichbare Datenbank bricht die Vorbereitung ab"),
    (fehler) => String(fehler?.message ?? fehler),
  );
  assert.match(meldung, /datenbank_nicht_erreichbar/);
  const alles = [meldung, ...stand.ausgabe, ...stand.angehaengt.map(({ text }) => text)].join("\n");
  for (const teil of [UNERREICHBARE_DATENBANK, DATENBANK_KENNWORT, "127.0.0.1"]) assert.ok(!alles.includes(teil), `${teil} erscheint in keiner Ausgabe`);
});

test("Bestand H2 Geheimnis: auch die Datenbank-Hilfe selbst nennt bei einem Fehler des Treibers nur einen festen Grund", async () => {
  const oeffne = funktion(datenbankModul, "scripts/last/bestand-datenbank.mjs", "oeffneBestandDatenbank");
  const meldung = await Promise.resolve()
    .then(() => oeffne(UNERREICHBARE_DATENBANK))
    .then(
      async (offen) => {
        await offen?.schliessen?.();
        return assert.fail("eine unerreichbare Datenbank laesst sich nicht oeffnen");
      },
      (fehler) => String(fehler?.message ?? fehler),
    );
  assert.match(meldung, /datenbank_nicht_erreichbar|datenbank_fehler/);
  for (const teil of [DATENBANK_KENNWORT, "127.0.0.1"]) assert.ok(!meldung.includes(teil), `${teil} erscheint nicht in der Meldung`);
});

const UNSICHERE_TLS_ANGABEN = [
  ["sslmode=disable", "?sslmode=disable"],
  ["zuerst require, dann disable", "?sslmode=require&sslmode=disable"],
  ["zuerst disable, dann require", "?sslmode=disable&sslmode=require"],
  ["zweimal require", "?sslmode=require&sslmode=require"],
  ["ssl=false neben sslmode=verify-full", "?ssl=false&sslmode=verify-full"],
  ["uselibpqcompat neben sslmode=require", "?uselibpqcompat=true&sslmode=require"],
  ["einem eigenen sslrootcert", "?sslmode=verify-full&sslrootcert=/tmp/fremde-ca.pem"],
  ["einem eigenen sslcert", "?sslmode=verify-full&sslcert=/tmp/fremdes-zertifikat.pem"],
  ["einem eigenen sslkey", "?sslmode=verify-full&sslkey=/tmp/fremder-schluessel.pem"],
];

for (const [name, abfrageteil] of UNSICHERE_TLS_ANGABEN) {
  test(`Bestand H2 Datenbank: eine Adresse mit ${name} wird ohne Verbindungsversuch als datenbank_ohne_tls abgelehnt`, async () => {
    const oeffne = funktion(datenbankModul, "scripts/last/bestand-datenbank.mjs", "oeffneBestandDatenbank");
    const meldung = await Promise.resolve()
      .then(() => oeffne(`${UNERREICHBARE_DATENBANK}${abfrageteil}`))
      .then(
        async (offen) => {
          await offen?.schliessen?.();
          return assert.fail("eine Adresse, die TLS abschwaechen kann, wird nicht geoeffnet");
        },
        (fehler) => String(fehler?.message ?? fehler),
      );
    assert.match(meldung, /datenbank_ohne_tls/, "die Verbindung ohne sicheres TLS wird vor dem Verbindungsversuch abgelehnt");
    for (const teil of [DATENBANK_KENNWORT, "127.0.0.1"]) assert.ok(!meldung.includes(teil), `${teil} erscheint nicht in der Meldung`);
  });
}

test("Bestand H2 Datenbank: eine Adresse mit genau einem sslmode=verify-full wird nicht als unsicher abgelehnt", async () => {
  const oeffne = funktion(datenbankModul, "scripts/last/bestand-datenbank.mjs", "oeffneBestandDatenbank");
  const meldung = await Promise.resolve()
    .then(() => oeffne(`${UNERREICHBARE_DATENBANK}?sslmode=verify-full`))
    .then(
      async (offen) => {
        await offen?.schliessen?.();
        return assert.fail("die Datenbank ist im Test nicht erreichbar");
      },
      (fehler) => String(fehler?.message ?? fehler),
    );
  assert.match(meldung, /datenbank_nicht_erreichbar/, "die Adresse besteht die TLS-Pruefung und scheitert erst an der Verbindung");
});

const MANDANT_SQL = "INSERT INTO tenant (id, status, idp_subject, country) VALUES ($1, 'active', $1, 'DE')";
const KONTO_SQL = "INSERT INTO account (sub, email, tenant_id) VALUES ($1, $2, $3)";
const ANRUF_SQL = `INSERT INTO call (id, tenant_id, stream_token, direction, status, from_e164, to_e164, goal, started_at, max_duration_s, provider)
  VALUES ($1, $2, $3, 'outbound', 'completed', '+4930555000401', '+4915112345678', 'Bestand', '2026-01-01T00:00:00Z', 600, 'telnyx')`;

const DATENBESTAND = [
  { mandant: "bestand-a", konten: ["k6-bestand-0@last.invalid"], anrufe: 3 },
  { mandant: "bestand-b", konten: ["k6-bestand-1@last.invalid"], anrufe: 2 },
  { mandant: "bestand-c", konten: ["k6-bestand-3@last.invalid"], anrufe: 0 },
  { mandant: "c-kunde", konten: ["k6-1800000000000-0-kunde-1@last.invalid"], anrufe: 4 },
  { mandant: "gemischt", konten: ["k6-bestand-10@last.invalid", "fremd@beispiel.invalid"], anrufe: 1 },
  { mandant: "punkt-statt-platzhalter", konten: ["k6-bestand-70@last-invalid"], anrufe: 1 },
  { mandant: "ohne-konto", konten: [], anrufe: 2 },
  { mandant: "fremd-ohne-anruf", konten: ["kunde@beispiel.invalid"], anrufe: 0 },
];
const TESTMANDANTEN = ["bestand-a", "bestand-b", "bestand-c"];
const ANRUFE_DER_TESTMANDANTEN = 5;
const ERSTE_FREIE_NUMMER = 11;

async function verbunden(adresse) {
  const verbindung = new pg.Client({ connectionString: adresse });
  await verbindung.connect();
  return verbindung;
}

async function befuellteDatenbank(t, datenbestand = DATENBESTAND) {
  const db = await echteDatenbankMitRolle(t);
  if (!db) return null;
  const verbindung = await verbunden(db.adresse);
  try {
    const runner = { withClient: (arbeit) => arbeit({ query: (text, werte) => verbindung.query(text, werte), exec: (sql) => verbindung.query(sql) }) };
    await makePgStoreMitSperre(runner).init();
    for (const { mandant, konten, anrufe } of datenbestand) {
      await verbindung.query("SELECT set_config('app.current_tenant', $1, false)", [mandant]);
      await verbindung.query(MANDANT_SQL, [mandant]);
      for (const [stelle, email] of konten.entries()) await verbindung.query(KONTO_SQL, [`${mandant}-sub-${stelle}`, email, mandant]);
      for (let anruf = 0; anruf < anrufe; anruf += 1) await verbindung.query(ANRUF_SQL, [`${mandant}-anruf-${anruf}`, mandant, `${mandant}-token-${anruf}`]);
    }
  } finally {
    await verbindung.end();
  }
  return db;
}

async function mitFrischerVerbindung(db, arbeit) {
  const verbindung = await verbunden(db.adresse);
  try {
    return await arbeit(verbindung);
  } finally {
    await verbindung.end();
  }
}

test("Bestand H2 Datenbank: die Auswahl trifft genau die Mandanten, deren Konten alle k6-bestand-<zahl>@last.invalid tragen", async (t) => {
  const db = await befuellteDatenbank(t);
  if (!db) return;
  const testmandanten = funktion(datenbankModul, "scripts/last/bestand-datenbank.mjs", "testmandanten");
  const gewaehlt = await mitFrischerVerbindung(db, (verbindung) => testmandanten(verbindung));
  assert.deepEqual([...gewaehlt].sort(), TESTMANDANTEN, "C-Kunde, gemischter Mandant, Mandant ohne Konto und eine E-Mail mit anderem Zeichen statt Punkt gehoeren nicht dazu");
});

test("Bestand H2 Datenbank: die Zaehlung unter RLS je Mandant nennt die Testkunden, genau ihre Anrufe und den einen Testkunden ohne Anruf", async (t) => {
  const db = await befuellteDatenbank(t);
  if (!db) return;
  const zaehleBestand = funktion(datenbankModul, "scripts/last/bestand-datenbank.mjs", "zaehleBestand");
  const zahl = await mitFrischerVerbindung(db, (verbindung) => zaehleBestand(verbindung));
  assert.deepEqual(zahl, { kunden: TESTMANDANTEN.length, anrufe: ANRUFE_DER_TESTMANDANTEN, ohneAnruf: 1, naechsteNummer: ERSTE_FREIE_NUMMER }, "die Rolle ohne BYPASSRLS sieht die Anrufe nur mit gesetztem Mandanten, fremde Mandanten ohne Anruf zaehlen nicht mit");
});

test("Bestand Stufen Datenbank: die erste freie Nummer liegt hinter der hoechsten Testkunden-E-Mail, als Zahl verglichen und auch im gemischten Mandanten, nicht hinter einer E-Mail mit anderem Zeichen statt Punkt", async (t) => {
  const db = await befuellteDatenbank(t);
  if (!db) return;
  const zaehleBestand = funktion(datenbankModul, "scripts/last/bestand-datenbank.mjs", "zaehleBestand");
  const { naechsteNummer } = await mitFrischerVerbindung(db, (verbindung) => zaehleBestand(verbindung));
  assert.equal(naechsteNummer, ERSTE_FREIE_NUMMER, "k6-bestand-10 im gemischten Mandanten ist belegt, 10 ist groesser als 3, k6-bestand-70@last-invalid ist kein Testkunde");
});

test("Bestand Stufen Datenbank: liegen Nummern verstreut bis 1000, ist die erste freie Nummer 1001, nicht die Zahl der Kunden", async (t) => {
  const verstreut = [0, 5, 999, 1000].map((nummer) => ({ mandant: `bestand-${nummer}`, konten: [`k6-bestand-${nummer}@last.invalid`], anrufe: 1 }));
  const db = await befuellteDatenbank(t, verstreut);
  if (!db) return;
  const zaehleBestand = funktion(datenbankModul, "scripts/last/bestand-datenbank.mjs", "zaehleBestand");
  const zahl = await mitFrischerVerbindung(db, (verbindung) => zaehleBestand(verbindung));
  assert.deepEqual(zahl, { kunden: verstreut.length, anrufe: verstreut.length, ohneAnruf: 0, naechsteNummer: 1001 });
});

test("Bestand Stufen Datenbank: ohne jeden Testkunden ist die erste freie Nummer 0", async (t) => {
  const db = await befuellteDatenbank(t, [{ mandant: "fremd", konten: ["kunde@beispiel.invalid"], anrufe: 1 }]);
  if (!db) return;
  const zaehleBestand = funktion(datenbankModul, "scripts/last/bestand-datenbank.mjs", "zaehleBestand");
  const zahl = await mitFrischerVerbindung(db, (verbindung) => zaehleBestand(verbindung));
  assert.deepEqual(zahl, { kunden: 0, anrufe: 0, ohneAnruf: 0, naechsteNummer: 0 });
});

test("Bestand Stufen Datenbank: auch bei mehreren hundert Testkunden zaehlt jeder ohne Anruf, der erste wie der letzte", async (t) => {
  const anzahl = 401;
  const viele = Array.from({ length: anzahl }, (_, nummer) => ({
    mandant: `bestand-${String(nummer).padStart(3, "0")}`,
    konten: [`k6-bestand-${nummer}@last.invalid`],
    anrufe: nummer === 0 || nummer === anzahl - 1 ? 0 : 1,
  }));
  const db = await befuellteDatenbank(t, viele);
  if (!db) return;
  const zaehleBestand = funktion(datenbankModul, "scripts/last/bestand-datenbank.mjs", "zaehleBestand");
  const zahl = await mitFrischerVerbindung(db, (verbindung) => zaehleBestand(verbindung));
  assert.deepEqual(zahl, { kunden: anzahl, anrufe: anzahl - 2, ohneAnruf: 2, naechsteNummer: anzahl });
});

test("Bestand H2 Datenbank: die Groesse ist pg_database_size der aktuellen Datenbank in Bytes", async (t) => {
  const db = await befuellteDatenbank(t);
  if (!db) return;
  const groesse = funktion(datenbankModul, "scripts/last/bestand-datenbank.mjs", "groesse");
  await mitFrischerVerbindung(db, async (verbindung) => {
    const gemessen = await groesse(verbindung);
    const { rows } = await verbindung.query("SELECT pg_database_size(current_database())::text AS bytes");
    assert.equal(gemessen, Number(rows[0].bytes));
  });
});

const WORKFLOW = WORKFLOW_TEXT === "" ? {} : parse(WORKFLOW_TEXT);
const JOBS = WORKFLOW.jobs ?? {};

function job(name) {
  assert.ok(JOBS[name], `.github/workflows/bestand.yml hat den Job ${name}`);
  return JOBS[name];
}

function namenIn(wert, muster) {
  const treffer = [...JSON.stringify(wert ?? {}).matchAll(muster)];
  return [...new Set(treffer.map((fund) => fund[1]))].sort();
}

test("Bestand H2 Workflow: manuell mit der Eingabe bestand S1, S2, S3 oder loeschen, eigene Concurrency-Gruppe ohne Abbruch, nur Leserechte", () => {
  const eingaben = WORKFLOW.on?.workflow_dispatch?.inputs;
  const eingabe = eingaben?.bestand;
  assert.ok(eingabe, "workflow_dispatch hat die Eingabe bestand");
  assert.equal(eingabe.type, "choice");
  assert.deepEqual(eingabe.options, ["S1", "S2", "S3", "loeschen"]);
  assert.deepEqual(WORKFLOW.permissions, { contents: "read" });
  assert.deepEqual(WORKFLOW.concurrency, { group: "staging-bestand", "cancel-in-progress": false });
  assert.ok(!/https?:\/\//.test(WORKFLOW_TEXT), "der Workflow nennt keine Adresse im Klartext");
});

test("Bestand H2 Workflow: vorbereiten gibt Teile, Groesse und Beginn aus, anlegen laeuft je Teil nacheinander mit der Job-Frist aus der Stufentabelle", () => {
  const vorbereiten = job("vorbereiten");
  assert.deepEqual(Object.keys(vorbereiten.outputs ?? {}).sort(), ["anrufe_vorher", "beginn_ms", "groesse_vorher", "kunden_vorher", "nummer_ab", "teile"]);
  assert.match(JSON.stringify(vorbereiten.steps), /node scripts\/last\/bestand\.mjs vorbereiten/);
  const anlegen = job("anlegen");
  assert.equal(anlegen.needs, "vorbereiten");
  assert.equal(anlegen["timeout-minutes"], stufenModul.JOB_FRIST_MIN, "timeout-minutes des Teil-Jobs ist JOB_FRIST_MIN aus scripts/last/bestand-stufen.mjs");
  assert.equal(anlegen.strategy?.["max-parallel"], 1, "die Teile laufen nacheinander");
  assert.equal(anlegen.strategy?.["fail-fast"], true);
  assert.match(String(anlegen.strategy?.matrix?.teil), /^\$\{\{ fromJSON\(needs\.vorbereiten\.outputs\.teile\) \}\}$/);
  assert.match(JSON.stringify(anlegen.steps), /node scripts\/last\/bestand\.mjs teil/);
  const lastlaufSchritte = STAGING_WORKFLOW.jobs.lastlauf.steps;
  const k6Staging = lastlaufSchritte.find((schritt) => String(schritt.uses).startsWith("grafana/setup-k6-action@"));
  const k6Bestand = (anlegen.steps ?? []).find((schritt) => String(schritt.uses).startsWith("grafana/setup-k6-action@"));
  assert.deepEqual(k6Bestand, k6Staging, "k6 kommt aus derselben gepinnten Action und Version wie im Staging-Lastlauf");
  const abschliessen = job("abschliessen");
  assert.deepEqual([abschliessen.needs].flat().sort(), ["anlegen", "vorbereiten"]);
  assert.match(String(abschliessen.if), /always\(\)/);
  assert.match(String(abschliessen.if), /needs\.vorbereiten\.result == 'success'/);
  assert.match(JSON.stringify(abschliessen.steps), /node scripts\/last\/bestand\.mjs abschliessen/);
});

test("Bestand H2 Workflow: der Grund eines abgebrochenen Teils und das Ergebnis des Anlegens kommen beim Abschluss an", () => {
  const anlegen = job("anlegen");
  const teilSchritt = (anlegen.steps ?? []).find((schritt) => /node scripts\/last\/bestand\.mjs teil/.test(String(schritt.run)));
  assert.ok(teilSchritt?.id, "der Schritt mit bestand.mjs teil hat eine id, damit seine Ausgabe grund lesbar ist");
  const messSchritt = (anlegen.steps ?? []).find((schritt) => /node scripts\/last\/abfragen\.mjs zuruecksetzen/.test(String(schritt.run)));
  assert.ok(messSchritt?.id, "der Schritt mit abfragen.mjs zuruecksetzen hat eine id, damit seine Ausgabe grund lesbar ist");
  const grundBei = (steps) => textMitAusdruecken(anlegen.outputs?.grund, { steps });
  assert.equal(grundBei({ [messSchritt.id]: { outputs: {} }, [teilSchritt.id]: { outputs: { grund: "groessengrenze" } } }), "groessengrenze", "anlegen gibt den Grund des Teils weiter");
  assert.equal(grundBei({ [messSchritt.id]: { outputs: { grund: "abfragen_leserecht_fehlt" } }, [teilSchritt.id]: { outputs: {} } }), "abfragen_leserecht_fehlt", "anlegen gibt den Grund weiter, aus dem nicht gemessen werden kann");
  assert.equal(grundBei({ [messSchritt.id]: { outputs: {} }, [teilSchritt.id]: { outputs: {} } }), "", "ohne Abbruch gibt es keinen Grund");
  const abschlussSchritt = (job("abschliessen").steps ?? []).find((schritt) => /node scripts\/last\/bestand\.mjs abschliessen/.test(String(schritt.run)));
  assert.equal(abschlussSchritt?.env?.ANLEGEN_GRUND, "${{ needs.anlegen.outputs.grund }}", "der Abschluss bekommt den Grund des abgebrochenen Teils");
  assert.equal(abschlussSchritt?.env?.ANLEGEN_ERGEBNIS, "${{ needs.anlegen.result }}", "der Abschluss bekommt das Ergebnis des Anlegens");
});

test("Bestand Stufen Workflow: ohne fehlende Kunden laeuft anlegen nicht, der Abschluss meldet den Bestand trotzdem", () => {
  const nach = (teile) => ({ needs: { vorbereiten: { result: "success", outputs: { teile } } } });
  assert.equal(laeuft(job("anlegen").if, nach("[]")), false, "eine leere Teile-Liste laesst anlegen aus, statt die Matrix scheitern zu lassen");
  assert.equal(laeuft(job("anlegen").if, nach("[0,1]")), true, "mit Teilen laeuft anlegen");
  const ohneAnlegen = { needs: { vorbereiten: { result: "success", outputs: { teile: "[]" } }, anlegen: { result: "skipped" } } };
  assert.equal(laeuft(job("abschliessen").if, ohneAnlegen), true, "der Abschluss laeuft auch, wenn anlegen uebersprungen wurde");
});

test("Bestand Stufen Workflow: die erste freie Nummer kommt aus der Vorbereitung bei jedem Teil an", () => {
  assert.equal(job("vorbereiten").outputs?.nummer_ab, "${{ steps.vorbereiten.outputs.nummer_ab }}");
  const schritt = (job("anlegen").steps ?? []).find(({ run }) => String(run).includes("node scripts/last/bestand.mjs teil"));
  assert.equal(schritt?.env?.NUMMER_AB, "${{ needs.vorbereiten.outputs.nummer_ab }}", "anlegen bekommt die erste freie Nummer");
});

test("Bestand Stufen Workflow: die Anrufe der vorhandenen Kunden kommen aus der Vorbereitung beim Abschluss an", () => {
  assert.equal(job("vorbereiten").outputs?.anrufe_vorher, "${{ steps.vorbereiten.outputs.anrufe_vorher }}");
  const schritt = (job("abschliessen").steps ?? []).find(({ run }) => String(run).includes("node scripts/last/bestand.mjs abschliessen"));
  assert.equal(schritt?.env?.ANRUFE_VORHER, "${{ needs.vorbereiten.outputs.anrufe_vorher }}", "der Abschluss bekommt die Anrufe der vorhandenen Kunden");
});

test("Bestand Stufen Workflow: die Zahl der vorhandenen Kunden kommt aus der Vorbereitung bei jedem Teil und beim Abschluss an", () => {
  assert.equal(job("vorbereiten").outputs?.kunden_vorher, "${{ steps.vorbereiten.outputs.kunden_vorher }}");
  for (const [name, modus] of [
    ["anlegen", "teil"],
    ["abschliessen", "abschliessen"],
  ]) {
    const schritt = (job(name).steps ?? []).find(({ run }) => String(run).includes(`node scripts/last/bestand.mjs ${modus}`));
    assert.equal(schritt?.env?.KUNDEN_VORHER, "${{ needs.vorbereiten.outputs.kunden_vorher }}", `${name} bekommt die Zahl der vorhandenen Kunden`);
  }
});

test("Bestand H2 Workflow: jeder Job liest nur die Secrets und Variablen, die er braucht, die Datenbankadresse nur aus dem Secret STAGING_DATENBANK_URL", () => {
  const pruefend = { secrets: ["STAGING_DATENBANK_URL", "STAGING_ERSATZ_ZUGANG", "STAGING_STATUS_TOKEN"], vars: ["STAGING_ERSATZ_ADRESSE"] };
  for (const name of ["vorbereiten", "anlegen"]) {
    const inhalt = job(name);
    assert.deepEqual({ secrets: namenIn(inhalt, /secrets\.(\w+)/g), vars: namenIn(inhalt, /vars\.(\w+)/g) }, pruefend, `${name} liest Status-Token, Ersatz und Datenbank`);
  }
  const abschliessen = job("abschliessen");
  assert.deepEqual({ secrets: namenIn(abschliessen, /secrets\.(\w+)/g), vars: namenIn(abschliessen, /vars\.(\w+)/g) }, { secrets: ["STAGING_DATENBANK_URL"], vars: [] }, "der Abschluss braucht nur die Datenbank");
  assert.match(WORKFLOW_TEXT, /STAGING_DATENBANK_URL: \$\{\{ secrets\.STAGING_DATENBANK_URL \}\}/);
});
