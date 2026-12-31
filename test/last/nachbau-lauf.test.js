import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { STAGING_ROUTEN } from "../../scripts/last/ergebnis.js";
import { STRIPE_REGISTER_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { neuerTempOrdner } from "../gemeinsam/temp-ordner.mjs";
import { ROOT } from "../helpers.js";
import { WERTE_DER_LASTLAEUFE } from "./ersatz-attrappe.js";
import { messeMitBeobachter, ohneDocker, uebrigeContainer } from "./nachbau-hilfe.js";

const ZEITGRENZE_MS = 900_000;
const HTTP_OK = 200;
const HALBE_CPU = 500_000_000;
const MIB = 1024 * 1024;
const HERMES_SPEICHER = 512 * MIB;
const POSTGRES_SPEICHER = 1024 * MIB;
const LAST_DAUER_S = 120;
const GESPRAECH_MS = 5000;
const NUR_IM_STAND_DES_PROGRAMMS = "scripts/last/nachbau-web";
const BUDGETS_MIT_ANBIETER_WARTEZEIT = { route_app_login: 1500, route_place_call: 2000 };
const ZUFAELLIG_OHNE_MESSWERT = "route_rueckfrage";
const ZAHLEN = ["anfragen", "httpFehlgeschlagen", "ablaufFehler", "abgelehnt", "fehlerquoteProzent", "verloreneAnrufe", "wartezeitSekunden", "verpassteStarts"];
const ANBIETER_ADRESSEN = ["ANTHROPIC_BASE_URL", "ELEVENLABS_API_BASE", "EXA_API_BASE", "STRIPE_API_BASE", "TELNYX_API_BASE", "WORKOS_API_BASE"];
const WEGE_OHNE_ERSATZ = ["BREVO_API_KEY", "LLM_API_KEY", "RENDER_API_KEY", "BETTERSTACK_ALERT_URL", "HERZSCHLAG_URL", "METRIKEN_OTLP_URL"];
const JE_ANRUF = ["serverCpuMs", "datenbankCpuMs", "anweisungen", "datenbankZeitMs"];
const HOECHSTENS_ABFRAGEN = 10;
const DATENBANK_IM_TAKT = ["verbindungenOffen", "verbindungenAktiv", "verbindungenWartend", "laengsteTransaktionS", "toteZeilen", "groesseBytes"];
const DATENBANK_ZAEHLER = ["abgebrocheneTransaktionen", "deadlocks", "gescheiterteAblesungen"];
const MINDESTENS_ABLESUNGEN = 10;
const WERT_EINES_KUNDEN = /@last\.invalid|\d{8,}/;
const HTTP_ADRESSE = /https?:\/\/[^\s"',;]+/g;
const PAKETE = join(ROOT, "node_modules");
const VON_ANDEREN_TESTS_BESCHRIEBEN = join(PAKETE, ".cache");
const COMMIT_AUTOR = ["-c", "user.name=nachbau-test", "-c", "user.email=nachbau-test@last.invalid"];

const git = (verzeichnis, ...argumente) => execFileSync("git", ["-C", verzeichnis, ...argumente], { encoding: "utf8" }).trim();

function fremderStand() {
  const verzeichnis = join(neuerTempOrdner(), "stand");
  git(ROOT, "clone", "--quiet", "--shared", ROOT, verzeichnis);
  git(verzeichnis, "rm", "-r", "--quiet", "--ignore-unmatch", NUR_IM_STAND_DES_PROGRAMMS);
  git(verzeichnis, ...COMMIT_AUTOR, "commit", "--quiet", "--allow-empty", "--message", "Stand ohne Nachbau");
  cpSync(PAKETE, join(verzeichnis, "node_modules"), { recursive: true, verbatimSymlinks: true, filter: (pfad) => pfad !== VON_ANDEREN_TESTS_BESCHRIEBEN });
  return { verzeichnis, commit: git(verzeichnis, "rev-parse", "HEAD") };
}

function pruefeErgebnis(ergebnis, { commit, neueAnrufe }) {
  for (const feld of ZAHLEN) assert.equal(typeof ergebnis[feld], "number", `${feld} steht als Zahl in der Ergebnisdatei`);
  assert.deepEqual(ergebnis.routen.map(({ name }) => name).sort(), Object.keys(STAGING_ROUTEN).sort(), "die Ergebnisdatei nennt jede Route des Kundenwegs");
  const budgets = Object.fromEntries(ergebnis.routen.map(({ name, budgetMs }) => [name, budgetMs]));
  assert.deepEqual(budgets, { ...STAGING_ROUTEN, ...BUDGETS_MIT_ANBIETER_WARTEZEIT }, "die Budgets enthalten die nachgespielte Wartezeit auf die Anbieter, wie bei einem Lastlauf gegen Staging");
  const ohneMesswert = ergebnis.routen.filter(({ istMs }) => typeof istMs !== "number").map(({ name }) => name);
  assert.deepEqual(ohneMesswert.filter((name) => name !== ZUFAELLIG_OHNE_MESSWERT), [], "jede Route wurde im Lauf benutzt");
  assert.equal(ergebnis.commit, commit, "commit ist der Stand im angegebenen Verzeichnis, nicht der des Programms");
  assert.ok(ergebnis.anrufe > 0, "im Lauf entstehen Anrufe");
  assert.equal(ergebnis.anrufe, neueAnrufe, "anrufe ist die Zahl der Anrufe, die im Lauf in der Datenbank entstanden sind");
  assert.ok(ergebnis.dauerS >= LAST_DAUER_S, `dauerS umfasst die 2 Minuten Last, war ${ergebnis.dauerS}`);
}

function pruefeKennzahlen({ jeAnruf, serverSpeicherHoechstMb, abfragen }) {
  for (const feld of JE_ANRUF) assert.ok(jeAnruf?.[feld] > 0, `jeAnruf.${feld} ist gemessen, war ${jeAnruf?.[feld]}`);
  assert.ok(serverSpeicherHoechstMb >= 1 && serverSpeicherHoechstMb <= HERMES_SPEICHER / MIB, `der höchste Arbeitsspeicher von Hermes liegt zwischen 1 und 512 MB, war ${serverSpeicherHoechstMb}`);
  assert.ok(abfragen.length > 0 && abfragen.length <= HOECHSTENS_ABFRAGEN, `die Ergebnisdatei nennt höchstens zehn Abfragen, waren ${abfragen.length}`);
  for (const { text, aufrufe, zeitMs } of abfragen) {
    assert.ok(aufrufe > 0 && zeitMs > 0, `Aufrufe und Zeit stehen als Zahl da: ${text}`);
    assert.doesNotMatch(text, WERT_EINES_KUNDEN, "kein Text enthält Werte aus Anfragen");
  }
}

function pruefeDatenbankwerte({ ressourcen }) {
  const datenbank = ressourcen?.datenbank;
  assert.ok(datenbank, `die Ergebnisdatei nennt unter ressourcen.datenbank Verbindungen, Sperren, Transaktionen und Fehler der Datenbank, war: ${JSON.stringify(ressourcen)}`);
  for (const name of DATENBANK_IM_TAKT) {
    const { durchschnitt, hoechst, messungen } = datenbank[name] ?? {};
    assert.ok(durchschnitt >= 0 && hoechst >= durchschnitt, `${name} hat Durchschnitt und Höchstwert, war: ${JSON.stringify(datenbank[name])}`);
    assert.ok(messungen >= MINDESTENS_ABLESUNGEN, `${name} wird während der 2 Minuten Last alle 10 Sekunden abgelesen, waren ${messungen} Ablesungen`);
  }
  for (const name of DATENBANK_ZAEHLER) assert.ok(datenbank[name]?.wert >= 0, `${name} steht als Zahl da, war: ${JSON.stringify(datenbank[name])}`);
  assert.equal(datenbank.gescheiterteAblesungen.wert, 0, "jede Ablesung gelingt");
  assert.ok(datenbank.groesseBytes.hoechst > 0, "die Datenbank hat eine Größe");
  assert.ok(datenbank.verbindungenOffen.hoechst >= 1, "gemessen wird die Datenbank, mit der Hermes verbunden ist");
}

function pruefeGrenzen({ nanoCpus, speicher, speicherMitAuslagerung }, name, hoechstens) {
  assert.ok(nanoCpus > 0 && nanoCpus <= HALBE_CPU, `${name} bekommt höchstens 0,5 CPU, hatte ${nanoCpus} Milliardstel`);
  assert.ok(speicher > 0 && speicher <= hoechstens, `${name} bekommt höchstens ${hoechstens / MIB} MB, hatte ${speicher} Byte`);
  assert.equal(speicherMitAuslagerung, speicher, `${name} bekommt keinen zusätzlichen Auslagerungsspeicher`);
}

function pruefeAdressen({ container, hermesAdresse, ersatzAdresse }) {
  const { umgebung } = container.hermes;
  const eigene = [new URL(hermesAdresse).origin, new URL(ersatzAdresse).origin];
  for (const adresse of eigene) assert.equal(new URL(adresse).hostname, "127.0.0.1");
  const fremde = Object.entries(umgebung).flatMap(([name, wert]) =>
    (wert.match(HTTP_ADRESSE) ?? []).filter((adresse) => !eigene.includes(new URL(adresse).origin)).map((adresse) => `${name}: ${adresse}`),
  );
  assert.deepEqual(fremde, [], "keine Einstellung zeigt auf eine Adresse außerhalb des Aufbaus");
  for (const name of ANBIETER_ADRESSEN) assert.equal(new URL(umgebung[name]).origin, eigene[1], `${name} zeigt auf den Ersatz-Server`);
}

function pruefeZugaenge({ container }) {
  assert.deepEqual(WEGE_OHNE_ERSATZ.filter((name) => container.hermes.umgebung[name]), [], "Dienste mit fester Adresse im Code haben keinen Schlüssel und keine Adresse");
  for (const teil of Object.values(container)) {
    assert.ok(!Object.values(teil.umgebung).includes(STRIPE_REGISTER_SCHLUESSEL), `ein Schlüssel aus der Umgebung des Aufrufers kommt nicht im Container ${teil.name} an`);
  }
}

test("Nachbau: ein Aufruf misst einen fremden Stand in Render-Größe mit eigener Datenbank und ohne Weg nach außen, schreibt die Ergebnisdatei und räumt seine Container weg", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (ohneDocker(t)) return;
  const stand = fremderStand();
  const { lauf, ergebnisDatei, beobachtung } = await messeMitBeobachter(t, { verzeichnis: stand.verzeichnis, last: "k6", umgebung: { STRIPE_SECRET_KEY: STRIPE_REGISTER_SCHLUESSEL } });

  const { container, rolle } = beobachtung;
  assert.equal(lauf.status, 0, `der Nachbau endet mit 0:\n${lauf.ausgabe}`);
  const ergebnis = JSON.parse(readFileSync(ergebnisDatei, "utf8"));

  await t.test("nach dem Ende gibt es keinen Container des Aufbaus mehr, auch keinen gestoppten", () => {
    assert.deepEqual(uebrigeContainer(beobachtung), []);
  });
  await t.test("der Lasttreiber fährt vergleich mit Gesprächen von 5 Sekunden", () => {
    assert.deepEqual({ art: beobachtung.art, gespraechMs: beobachtung.gespraechMs }, { art: "vergleich", gespraechMs: GESPRAECH_MS });
  });
  await t.test("beim Start der Last gelten am Ersatz-Server dieselben Werte wie bei einem Lastlauf gegen Staging", () => {
    assert.deepEqual(beobachtung.ersatzWerte, WERTE_DER_LASTLAEUFE);
  });
  await t.test("ein Web-Besuch auf /app/ bekommt eine Seite", () => {
    assert.equal(beobachtung.appStatus, HTTP_OK);
  });
  await t.test("Hermes bekommt höchstens 0,5 CPU und 512 MB", () => pruefeGrenzen(container.hermes.grenzen, "Hermes", HERMES_SPEICHER));
  await t.test("Postgres bekommt höchstens 0,5 CPU und 1024 MB", () => pruefeGrenzen(container.postgres.grenzen, "Postgres", POSTGRES_SPEICHER));
  await t.test("keine Einstellung zeigt auf eine Adresse außerhalb des Aufbaus", () => pruefeAdressen(beobachtung));
  await t.test("kein Dienst mit fester Adresse hat einen Zugang, und kein Schlüssel des Aufrufers kommt in einem Container an", () => pruefeZugaenge(beobachtung));
  await t.test("die Mandantentrennung gilt für die Rolle, mit der Hermes verbunden ist", () => {
    assert.deepEqual({ superuser: rolle.superuser, bypassrls: rolle.bypassrls }, { superuser: false, bypassrls: false }, `Rolle ${rolle.name}`);
  });
  await t.test("die Ergebnisdatei gehört zum gemessenen Stand und nennt Routen, Budgets und die Anrufe des Laufs", () => {
    pruefeErgebnis(ergebnis, { commit: stand.commit, neueAnrufe: beobachtung.neueAnrufe });
  });
  await t.test("die Ergebnisdatei nennt die Kosten je Anruf und die teuersten Abfragen ohne Werte von Kunden", () => pruefeKennzahlen(ergebnis));
  await t.test("die Ergebnisdatei nennt Verbindungen, Sperren, Transaktionen und Fehler der Datenbank", () => pruefeDatenbankwerte(ergebnis));
});
