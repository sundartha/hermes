import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import pg from "pg";
import { parse } from "yaml";

import { ANTEILE } from "../../scripts/last/arten.mjs";
import { STAGING_ADRESSE } from "../../scripts/last/ziel.mjs";
import { ERSATZ_ZUGANG_TESTWERT } from "../gemeinsam/erfundene-geheimnisse.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import { makePgStoreMitSperre } from "../pg-helpers.js";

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
const KURZES_GESPRAECH_MS = 1500;
const STANDARD_GESPRAECH_MS = 50_000;
const GROESSE_VORHER = 400_000_000;
const GROESSE_NACHHER = 600_000_000;
const ACHTZIG_PROZENT_VON_1_GB_DEZIMAL = 800_000_000;
const ACHTZIG_PROZENT_VON_1_GB_BINAER = 0.8 * 2 ** 30;
const SOLL = Object.freeze({ S1: { kunden: 1000, anrufe: 50 }, S2: { kunden: 10_000, anrufe: 50 }, S3: { kunden: 100_000, anrufe: 5 } });
const ZWEITER_TEIL = 1;
const S1_ANRUFE_GEZAEHLT = 48_000;
const KEINE_TESTKUNDEN = Object.freeze({ kunden: 0, anrufe: 0 });

const UMGEBUNG = Object.freeze({
  STAGING_STATUS_TOKEN: STATUS_TOKEN,
  STAGING_ERSATZ_ZUGANG: ERSATZ_ZUGANG_TESTWERT,
  STAGING_ERSATZ_ADRESSE: ERSATZ,
  STAGING_DATENBANK_URL: DATENBANK_ADRESSE,
  GITHUB_SHA: COMMIT,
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

const ersatzKoerper = (gespraechMs) => ({ cpu: 1, offeneAnfragen: 0, fehlerquote: 0, gespraechMs, rueckfrageAnteil: ANTEILE.rueckfrageProzent, unbekanntePfade: [] });
const loginZumErsatz = () => new Response(null, { status: HTTP_WEITERLEITUNG, headers: { location: `${ERSATZ}/user_management/authorize?client_id=c&state=s` } });

function aufbau({ anrufe = "attrappe", commit = COMMIT, gespraechMs = KURZES_GESPRAECH_MS, bestand = KEINE_TESTKUNDEN, groesse = GROESSE_VORHER, umgebung = {}, jetztMs = START_MS } = {}) {
  const stand = { urls: [], k6: [], datenbanken: [], datenbankAufrufe: [], angehaengt: [], ausgabe: [] };
  const staging = {
    "/healthz": () => new Response(JSON.stringify({ ok: true, commit }), { status: HTTP_OK }),
    "/intern/status": (anfrage) => {
      const kopf = anrufe === null || anfrage.headers.authorization !== `Bearer ${STATUS_TOKEN}` ? {} : { "x-hermes-anrufe": anrufe };
      return new Response("{}", { status: HTTP_OK, headers: kopf });
    },
    "/auth/login": () => loginZumErsatz(),
  };
  const abfrage = async (url, anfrage) => {
    stand.urls.push(url);
    const adresse = new URL(url);
    if (adresse.origin === ERSATZ && adresse.pathname === "/status") return new Response(JSON.stringify(ersatzKoerper(gespraechMs)), { status: HTTP_OK });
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
    stand.k6.push({ befehl, konfiguration });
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
  assert.deepEqual(pfade(stand), ["/healthz", "/intern/status", "/status", "/auth/login"], "dieselben Pruefungen wie der Staging-Lastlauf, in derselben Reihenfolge");
  assert.ok(stand.urls.every((url) => [new URL(STAGING_ADRESSE).origin, ERSATZ].includes(new URL(url).origin)), "angefragt werden nur Staging und der Ersatz");
  assert.deepEqual(stand.datenbanken, [DATENBANK_ADRESSE], "die Datenbank kommt nur aus STAGING_DATENBANK_URL");
  assert.deepEqual(stand.k6, [], "die Vorbereitung startet kein k6");
  const werte = ausgabeWerte(stand);
  assert.deepEqual(JSON.parse(werte.teile ?? "null"), teileVon("S2").map(({ teil }) => teil), "teile nennt die Teilnummern der Stufe S2 als JSON-Liste");
  assert.equal(Number(werte.groesse_vorher), GROESSE_VORHER, "groesse_vorher ist pg_database_size vor dem Anlegen");
  assert.equal(Number(werte.beginn_ms), START_MS, "beginn_ms ist die Uhrzeit der Vorbereitung");
});

const VORBEREITEN_ABBRUECHE = [
  ["Staging meldet echte Telefonie", { anrufe: "echt" }, /anrufe_nicht_belegt_ohne_echte_telefonie/],
  ["Staging meldet die Anruflage gar nicht", { anrufe: null }, /anrufe_nicht_belegt_ohne_echte_telefonie/],
  ["Staging meldet einen anderen Stand", { commit: "f".repeat(40) }, /stand_unerwartet/],
  ["der Ersatz laeuft noch mit der Standard-Gespraechsdauer von 50 s", { gespraechMs: STANDARD_GESPRAECH_MS }, /gespraech_zu_lang/],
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

test("Bestand H2 Vorbereiten: eine Gespraechsdauer genau an der vorausgesetzten Grenze ist erlaubt", async () => {
  const grenze = stufenModul.GESPRAECH_MS_HOECHSTENS;
  const { stand, optionen } = aufbau({ gespraechMs: grenze, umgebung: { BESTAND: "S1" } });
  await fuehreBestandAus("vorbereiten", optionen);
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

test("Bestand H2 Vorbereiten: enthaelt die Datenbank schon Testkunden, bricht es mit Hinweis auf loeschen ab und gibt keine Teile aus", async () => {
  const { stand, optionen } = aufbau({ bestand: { kunden: SOLL.S1.kunden, anrufe: S1_ANRUFE_GEZAEHLT }, umgebung: { BESTAND: "S2" } });
  await assert.rejects(fuehreBestandAus("vorbereiten", optionen), /bestand_vorhanden/);
  assert.deepEqual(stand.k6, []);
  assert.equal(ausgabeWerte(stand).teile, undefined, "ein zweites Anlegen verdoppelt den Bestand nicht stillschweigend");
});

test("Bestand H2 Teil: nach erneuter Pruefung von Ziel, Telefonie und Gespraechsdauer startet k6 mit genau den Kunden des Teils", async () => {
  const { stand, optionen } = aufbau({ umgebung: { BESTAND: "S2", TEIL: String(ZWEITER_TEIL) } });
  await fuehreBestandAus("teil", optionen);
  assert.ok(pfade(stand).includes("/intern/status"), "der Teil prueft die Telefonie erneut");
  assert.ok(pfade(stand).includes("/status"), "der Teil prueft die Gespraechsdauer am Ersatz erneut");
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
  ["der Ersatz meldet eine zu lange Gespraechsdauer", { gespraechMs: STANDARD_GESPRAECH_MS }, /gespraech_zu_lang/],
];

for (const [name, abweichung, grund] of TEIL_ABBRUECHE) {
  test(`Bestand H2 Teil bricht vor seinem ersten Kunden ab: ${name}`, async () => {
    const { stand, optionen } = aufbau({ ...abweichung, umgebung: { BESTAND: "S2", TEIL: String(ZWEITER_TEIL) } });
    await assert.rejects(fuehreBestandAus("teil", optionen), grund);
    assert.deepEqual(stand.k6, [], "k6 startet nicht");
  });
}

test("Bestand H2 Teil: erreicht die Datenbank die Groessengrenze, startet der Teil nicht und nennt groessengrenze", async () => {
  const { stand, optionen } = aufbau({ groesse: grenzeBytes(), umgebung: { BESTAND: "S2", TEIL: String(ZWEITER_TEIL) } });
  await assert.rejects(fuehreBestandAus("teil", optionen), /groessengrenze/);
  assert.deepEqual(stand.k6, [], "ueber der Groessengrenze startet k6 nicht");
  assert.ok(stand.datenbankAufrufe.includes("groesse"), "die Groesse wird vor dem Teil gemessen");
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

test("Bestand H2 Groessengrenze: sie liegt bei 80 Prozent von 1 GB", () => {
  const grenze = grenzeBytes();
  assert.ok(grenze >= ACHTZIG_PROZENT_VON_1_GB_DEZIMAL && grenze <= ACHTZIG_PROZENT_VON_1_GB_BINAER, `80 % von 1 GB, war ${grenze}`);
});

function abschluss({ kunden, anrufe }) {
  return aufbau({
    bestand: { kunden, anrufe },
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

const MANDANT_SQL = "INSERT INTO tenant (id, status, idp_subject, country) VALUES ($1, 'active', $1, 'DE')";
const KONTO_SQL = "INSERT INTO account (sub, email, tenant_id) VALUES ($1, $2, $3)";
const ANRUF_SQL = `INSERT INTO call (id, tenant_id, stream_token, direction, status, from_e164, to_e164, goal, started_at, max_duration_s, provider)
  VALUES ($1, $2, $3, 'outbound', 'completed', '+4930555000401', '+4915112345678', 'Bestand', '2026-01-01T00:00:00Z', 600, 'telnyx')`;

const DATENBESTAND = [
  { mandant: "bestand-a", konten: ["k6-bestand-0@last.invalid"], anrufe: 3 },
  { mandant: "bestand-b", konten: ["k6-bestand-1@last.invalid"], anrufe: 2 },
  { mandant: "c-kunde", konten: ["k6-1800000000000-0-kunde-1@last.invalid"], anrufe: 4 },
  { mandant: "gemischt", konten: ["k6-bestand-2@last.invalid", "fremd@beispiel.invalid"], anrufe: 1 },
  { mandant: "punkt-statt-platzhalter", konten: ["k6-bestand-7@last-invalid"], anrufe: 1 },
  { mandant: "ohne-konto", konten: [], anrufe: 2 },
];
const TESTMANDANTEN = ["bestand-a", "bestand-b"];
const ANRUFE_DER_TESTMANDANTEN = 5;

async function verbunden(adresse) {
  const verbindung = new pg.Client({ connectionString: adresse });
  await verbindung.connect();
  return verbindung;
}

async function befuellteDatenbank(t) {
  const db = await echteDatenbankMitRolle(t);
  if (!db) return null;
  const verbindung = await verbunden(db.adresse);
  try {
    const runner = { withClient: (arbeit) => arbeit({ query: (text, werte) => verbindung.query(text, werte), exec: (sql) => verbindung.query(sql) }) };
    await makePgStoreMitSperre(runner).init();
    for (const { mandant, konten, anrufe } of DATENBESTAND) {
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

test("Bestand H2 Datenbank: die Zaehlung unter RLS je Mandant nennt die Testkunden und genau ihre Anrufe, nicht 0", async (t) => {
  const db = await befuellteDatenbank(t);
  if (!db) return;
  const zaehleBestand = funktion(datenbankModul, "scripts/last/bestand-datenbank.mjs", "zaehleBestand");
  const zahl = await mitFrischerVerbindung(db, (verbindung) => zaehleBestand(verbindung));
  assert.deepEqual(zahl, { kunden: TESTMANDANTEN.length, anrufe: ANRUFE_DER_TESTMANDANTEN }, "die Rolle ohne BYPASSRLS sieht die Anrufe nur mit gesetztem Mandanten");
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
  assert.deepEqual(Object.keys(vorbereiten.outputs ?? {}).sort(), ["beginn_ms", "groesse_vorher", "teile"]);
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
