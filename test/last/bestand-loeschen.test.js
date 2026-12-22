import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { after, test } from "node:test";
import pg from "pg";
import { parse } from "yaml";

import { renderZugang } from "../../tools/deploy-weg/netz.mjs";
import { GROESSE_GRENZE_BYTES } from "../../scripts/last/bestand-stufen.mjs";
import { STAGING_ADRESSE } from "../../scripts/last/ziel.mjs";
import { fristSignal } from "../gemeinsam/antwortfrist.mjs";
import { POSTGRES_VARIABLE } from "../gemeinsam/echtes-postgres.js";
import { RENDER_ABGLEICH_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import { EREIGNISSE, laeuft, textMitAusdruecken, workflow } from "../helpers/workflow-ausdruck.js";
import { makePgStoreMitSperre } from "../pg-helpers.js";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const ANDERER_COMMIT = "f".repeat(40);
const RENDER_SCHLUESSEL = RENDER_ABGLEICH_SCHLUESSEL;
const DATENBANK_KENNWORT = "bestand-loeschen-kennwort-nur-im-test";
const DATENBANK_ADRESSE = `postgres://hermes:${DATENBANK_KENNWORT}@datenbank-loeschen.example.invalid:5432/hermes`;
const UNERREICHBARE_DATENBANK = `postgres://hermes:${DATENBANK_KENNWORT}@127.0.0.1:1/hermes`;
const ZUSAMMENFASSUNG_DATEI = "/tmp/github-summary-bestand-loeschen";
const FREMDES_ZIEL = "https://hermes-produktion.example.invalid";
const HTTP_OK = 200;
const HTTP_FEHLER = 500;
const HTTP_AUSGESETZT = 503;
const START_MS = 1_800_000_000_000;
const GROESSE_VORHER = 700_000_000;
const GROESSE_NACHHER = 690_000_000;
const ZWEI_TESTKUNDEN = 2;
const EIN_REST = 1;
const ERST_BEIM_DRITTEN_MAL_AUSGESETZT = 3;
const NIE = Number.POSITIVE_INFINITY;
const DIENST_ID = "srv-bestandloeschen";

const UMGEBUNG = Object.freeze({
  BESTAND: "loeschen",
  RENDER_API_KEY: RENDER_SCHLUESSEL,
  STAGING_DATENBANK_URL: DATENBANK_ADRESSE,
  GITHUB_SHA: COMMIT,
  GITHUB_STEP_SUMMARY: ZUSAMMENFASSUNG_DATEI,
});

const bestandModul = await import("../../scripts/last/bestand.mjs").catch(() => ({}));
const datenbankModul = await import("../../scripts/last/bestand-datenbank.mjs").catch(() => ({}));
const WORKFLOW_TEXT = (() => {
  try {
    return readFileSync(new URL("../../.github/workflows/bestand.yml", import.meta.url), "utf8");
  } catch {
    return "";
  }
})();

function funktion(modul, datei, name) {
  assert.equal(typeof modul[name], "function", `${datei} exportiert ${name}`);
  return modul[name];
}

const fuehreBestandAus = (modus, optionen) => funktion(bestandModul, "scripts/last/bestand.mjs", "fuehreBestandAus")(modus, optionen);
const loescheBestand = (verbindung, optionen) => funktion(datenbankModul, "scripts/last/bestand-datenbank.mjs", "loescheBestand")(verbindung, optionen);

function nichtAusgesetztFehler() {
  const Fehler = datenbankModul.BestandDatenbankFehler ?? Error;
  return new Fehler("staging_nicht_ausgesetzt");
}

const STANDARD_LOESCHEN = Object.freeze({
  kunden: ZWEI_TESTKUNDEN,
  rest: 0,
  ausgesetztAbAbfrage: 1,
  healthzTrotzAussetzen: false,
  ausgesetztBeimCommit: true,
  loeschFehler: null,
  vorbereitenFehler: null,
  kommtZurueck: true,
  commitDanach: COMMIT,
  umgebung: {},
  adresse: undefined,
  statusAbfrage: undefined,
});

function renderAttrappe(einstellungen, stand) {
  const zustand = { ausgesetzt: false, abfragenSeitAussetzen: 0, fortgesetzt: false };
  const render = {
    aussetzen: async () => {
      stand.ablauf.push("render:aussetzen");
      zustand.ausgesetzt = true;
    },
    fortsetzen: async () => {
      stand.ablauf.push("render:fortsetzen");
      zustand.ausgesetzt = false;
      zustand.fortgesetzt = true;
    },
    istAusgesetzt: async () => {
      zustand.abfragenSeitAussetzen += zustand.ausgesetzt ? 1 : 0;
      const loeschtGerade = stand.ablauf.includes("db:loeschen");
      const gemeldet = zustand.ausgesetzt && zustand.abfragenSeitAussetzen >= einstellungen.ausgesetztAbAbfrage && (!loeschtGerade || einstellungen.ausgesetztBeimCommit);
      stand.ablauf.push(`render:istAusgesetzt:${gemeldet}`);
      return gemeldet;
    },
    ausgesetztStatus: async () => {
      const status = einstellungen.statusAbfrage === undefined ? zustand.ausgesetzt : einstellungen.statusAbfrage;
      stand.ablauf.push(`render:ausgesetztStatus:${status}`);
      return status;
    },
  };
  return { render, zustand };
}

function healthzAntwort(einstellungen, zustand) {
  const laeuftVorher = !zustand.ausgesetzt && !zustand.fortgesetzt;
  const laeuftWieder = zustand.fortgesetzt && einstellungen.kommtZurueck;
  if (laeuftVorher || laeuftWieder || (zustand.ausgesetzt && einstellungen.healthzTrotzAussetzen)) {
    const commit = zustand.fortgesetzt ? einstellungen.commitDanach : COMMIT;
    return new Response(JSON.stringify({ ok: true, commit }), { status: HTTP_OK, headers: { "content-type": "application/json" } });
  }
  return new Response("", { status: HTTP_AUSGESETZT });
}

function datenbankAttrappe(einstellungen, stand) {
  const zustand = { kunden: einstellungen.kunden, groessen: [GROESSE_VORHER, GROESSE_NACHHER] };
  return async (adresse) => {
    stand.datenbanken.push(adresse);
    return {
      groesse: async () => (zustand.groessen.length > 1 ? zustand.groessen.shift() : zustand.groessen[0]),
      zaehleBestand: async () => {
        stand.ablauf.push("db:zaehlen");
        return { kunden: zustand.kunden, anrufe: zustand.kunden };
      },
      bereiteLoeschenVor: async () => {
        stand.ablauf.push("db:vorbereiten");
        if (einstellungen.vorbereitenFehler) throw einstellungen.vorbereitenFehler;
        return { mandanten: zustand.kunden };
      },
      loescheBestand: async ({ vorCommit }) => {
        stand.ablauf.push("db:loeschen");
        if (einstellungen.loeschFehler) throw einstellungen.loeschFehler;
        if (!(await vorCommit())) throw nichtAusgesetztFehler();
        const geloescht = zustand.kunden - einstellungen.rest;
        zustand.kunden = einstellungen.rest;
        stand.ablauf.push("db:commit");
        return geloescht;
      },
      schliessen: async () => undefined,
    };
  };
}

function loeschAufbau(abweichung = {}) {
  const einstellungen = { ...STANDARD_LOESCHEN, ...abweichung };
  const stand = { ablauf: [], datenbanken: [], renderSchluessel: [], urls: [], angehaengt: [], ausgabe: [] };
  const uhr = { jetzt: START_MS };
  const { render, zustand } = renderAttrappe(einstellungen, stand);
  const abfrage = async (url) => {
    stand.urls.push(url);
    const antwort = healthzAntwort(einstellungen, zustand);
    stand.ablauf.push(`healthz:${antwort.status}`);
    return antwort;
  };
  const optionen = {
    umgebung: { ...UMGEBUNG, ...einstellungen.umgebung },
    abfrage,
    oeffneDatenbank: datenbankAttrappe(einstellungen, stand),
    oeffneRender: async (schluessel) => {
      stand.renderSchluessel.push(schluessel);
      return render;
    },
    jetztMs: () => uhr.jetzt,
    warten: async (ms) => {
      uhr.jetzt += ms;
    },
    haengeAn: (datei, text) => stand.angehaengt.push({ datei, text }),
    ausgabe: (zeile) => stand.ausgabe.push(zeile),
    ...(einstellungen.adresse === undefined ? {} : { adresse: einstellungen.adresse }),
  };
  return { stand, optionen };
}

async function ausgang(lauf) {
  try {
    return { code: await lauf, fehler: null };
  } catch (fehler) {
    return { code: null, fehler };
  }
}

function ergebnisZeile(stand) {
  const zeilen = stand.ausgabe.filter((zeile) => typeof zeile === "string" && zeile.trim().startsWith("{"));
  assert.equal(zeilen.length, 1, `das Ergebnis steht als genau eine JSON-Zeile in der Ausgabe, waren ${JSON.stringify(stand.ausgabe)}`);
  return JSON.parse(zeilen[0]);
}

function zusammenfassungVon(stand) {
  const eintraege = stand.angehaengt.filter(({ datei }) => datei === ZUSAMMENFASSUNG_DATEI);
  return eintraege.map(({ text }) => text).join("");
}

const stelle = (stand, eintrag) => stand.ablauf.indexOf(eintrag);

test("Bestand H3 Loeschen: Hermes wird ausgesetzt, erst dann geloescht und danach fortgesetzt, das Ergebnis nennt Zahl und Groessen", async () => {
  const { stand, optionen } = loeschAufbau();
  const { code, fehler } = await ausgang(fuehreBestandAus("loeschen", optionen));
  assert.equal(fehler, null, `loeschen laeuft ohne Fehler durch, war ${fehler?.message}`);
  assert.equal(code, 0, "nach vollstaendigem Loeschen und gleichem Stand ist der Lauf gruen");
  assert.deepEqual(stand.renderSchluessel, [RENDER_SCHLUESSEL], "Render wird nur mit RENDER_API_KEY angesprochen");
  assert.deepEqual(stand.datenbanken, [DATENBANK_ADRESSE], "die Datenbank kommt nur aus STAGING_DATENBANK_URL");
  const aussetzen = stelle(stand, "render:aussetzen");
  const loeschen = stelle(stand, "db:loeschen");
  const fortsetzen = stelle(stand, "render:fortsetzen");
  assert.ok(aussetzen >= 0 && aussetzen < loeschen && loeschen < fortsetzen, `Reihenfolge aussetzen, loeschen, fortsetzen, war ${stand.ablauf.join(" ")}`);
  assert.ok(stand.ablauf.slice(aussetzen, loeschen).includes(`healthz:${HTTP_AUSGESETZT}`), "vor dem Loeschen antwortet healthz nicht mehr");
  assert.ok(stand.ablauf.slice(fortsetzen).includes(`healthz:${HTTP_OK}`), "nach dem Fortsetzen wartet der Lauf, bis Hermes wieder antwortet");
  assert.ok(stand.urls.every((url) => new URL(url).origin === new URL(STAGING_ADRESSE).origin), "angefragt wird nur Staging");
  const ergebnis = ergebnisZeile(stand);
  assert.deepEqual(
    { geloescht: ergebnis.geloescht, groesseVorherBytes: ergebnis.groesseVorherBytes, groesseNachherBytes: ergebnis.groesseNachherBytes },
    { geloescht: ZWEI_TESTKUNDEN, groesseVorherBytes: GROESSE_VORHER, groesseNachherBytes: GROESSE_NACHHER },
  );
  const zusammenfassung = zusammenfassungVon(stand);
  for (const wert of [String(ZWEI_TESTKUNDEN), String(GROESSE_VORHER), String(GROESSE_NACHHER)]) {
    assert.ok(zusammenfassung.includes(wert), `die Zusammenfassung des Workflow-Laufs nennt ${wert}`);
  }
});

test("Bestand H3 Loeschen: geloescht wird erst, wenn Render den Dienst als ausgesetzt meldet", async () => {
  const { stand, optionen } = loeschAufbau({ ausgesetztAbAbfrage: ERST_BEIM_DRITTEN_MAL_AUSGESETZT });
  const { code } = await ausgang(fuehreBestandAus("loeschen", optionen));
  assert.equal(code, 0);
  const ersteMeldung = stelle(stand, "render:istAusgesetzt:true");
  assert.ok(ersteMeldung >= 0 && ersteMeldung < stelle(stand, "db:loeschen"), `vor dem Loeschen meldet Render ausgesetzt, war ${stand.ablauf.join(" ")}`);
  const nein = stand.ablauf.filter((eintrag) => eintrag === "render:istAusgesetzt:false").length;
  assert.ok(nein >= ERST_BEIM_DRITTEN_MAL_AUSGESETZT - 1, "der Lauf fragt Render erneut, bis der Dienst ausgesetzt ist");
});

const ABBRUECHE_VOR_DEM_LOESCHEN = [
  ["Render meldet den Dienst innerhalb der Frist nie als ausgesetzt", { ausgesetztAbAbfrage: NIE }],
  ["healthz antwortet trotz Aussetzen weiter", { healthzTrotzAussetzen: true }],
];

for (const [name, abweichung] of ABBRUECHE_VOR_DEM_LOESCHEN) {
  test(`Bestand H3 Loeschen: ${name}, dann wird nichts geloescht, Hermes wird fortgesetzt und der Lauf ist rot`, async () => {
    const { stand, optionen } = loeschAufbau(abweichung);
    const { code } = await ausgang(fuehreBestandAus("loeschen", optionen));
    assert.notEqual(code, 0, "der Lauf ist rot");
    assert.equal(stelle(stand, "db:loeschen"), -1, "ohne bestaetigtes Aussetzen wird nicht geloescht");
    assert.ok(stelle(stand, "render:fortsetzen") > stelle(stand, "render:aussetzen"), "Hermes bleibt nicht ausgesetzt");
  });
}

test("Bestand H3 Loeschen: meldet Render vor dem COMMIT den Dienst nicht mehr als ausgesetzt, wird nicht committet, Hermes fortgesetzt und der Lauf ist rot", async () => {
  const { stand, optionen } = loeschAufbau({ ausgesetztBeimCommit: false });
  const { code } = await ausgang(fuehreBestandAus("loeschen", optionen));
  assert.notEqual(code, 0, "der Lauf ist rot");
  const loeschen = stelle(stand, "db:loeschen");
  assert.ok(stand.ablauf.slice(loeschen).includes("render:istAusgesetzt:false"), "vor dem COMMIT fragt der Lauf Render erneut");
  assert.equal(stelle(stand, "db:commit"), -1);
  assert.ok(stelle(stand, "render:fortsetzen") > loeschen, "Hermes wird trotzdem fortgesetzt");
});

test("Bestand H3 Loeschen: scheitert das Loeschen, wird Hermes trotzdem fortgesetzt und der Lauf ist rot", async () => {
  const fehler = new (datenbankModul.BestandDatenbankFehler ?? Error)("datenbank_fehler");
  const { stand, optionen } = loeschAufbau({ loeschFehler: fehler });
  const { code } = await ausgang(fuehreBestandAus("loeschen", optionen));
  assert.notEqual(code, 0, "der Lauf ist rot");
  assert.ok(stelle(stand, "render:fortsetzen") > stelle(stand, "db:loeschen"), "Hermes bleibt nicht ausgesetzt");
});

test("Bestand H3 Loeschen: scheitert die Vorbereitung des Loeschens, wird Hermes nicht ausgesetzt, nichts geloescht und der Lauf ist rot", async () => {
  const fehler = new (datenbankModul.BestandDatenbankFehler ?? Error)("datenbank_fehler");
  const { stand, optionen } = loeschAufbau({ vorbereitenFehler: fehler });
  const { code } = await ausgang(fuehreBestandAus("loeschen", optionen));
  assert.notEqual(code, 0, "der Lauf ist rot");
  assert.ok(stelle(stand, "db:vorbereiten") >= 0, `das Loeschen wird vor dem Aussetzen vorbereitet, war ${stand.ablauf.join(" ")}`);
  assert.equal(stelle(stand, "render:aussetzen"), -1, "fuer einen vorhersehbaren Fehler wird Hermes nicht ausgesetzt");
  assert.equal(stelle(stand, "db:loeschen"), -1, "ohne Vorbereitung wird nicht geloescht");
  assert.equal(ergebnisZeile(stand).grund, "datenbank_fehler", "das Ergebnis nennt den festen Grund");
});

const ROTE_NACHLAEUFE = [
  ["nach dem Loeschen ist noch ein Testkunde da", { rest: EIN_REST }],
  ["Hermes antwortet nach dem Fortsetzen nicht mehr", { kommtZurueck: false }],
  ["Hermes antwortet nach dem Fortsetzen mit einem anderen Stand", { commitDanach: ANDERER_COMMIT }],
];

for (const [name, abweichung] of ROTE_NACHLAEUFE) {
  test(`Bestand H3 Loeschen ist rot: ${name}`, async () => {
    const { stand, optionen } = loeschAufbau(abweichung);
    const { code } = await ausgang(fuehreBestandAus("loeschen", optionen));
    assert.notEqual(code, 0, "der Lauf ist rot");
    assert.ok(stelle(stand, "render:fortsetzen") >= 0, "Hermes wird fortgesetzt");
  });
}

test("Bestand H3 Loeschen: ohne Testkunden wird Hermes nicht ausgesetzt, das Ergebnis ist 0 und der Lauf gruen", async () => {
  const { stand, optionen } = loeschAufbau({ kunden: 0 });
  const { code, fehler } = await ausgang(fuehreBestandAus("loeschen", optionen));
  assert.equal(fehler, null, `ohne Testkunden laeuft loeschen ohne Fehler durch, war ${fehler?.message}`);
  assert.equal(code, 0);
  assert.equal(stelle(stand, "render:aussetzen"), -1, "ohne Testkunden wird Hermes nicht ausgesetzt");
  assert.equal(stelle(stand, "db:loeschen"), -1);
  assert.equal(ergebnisZeile(stand).geloescht, 0);
});

for (const name of ["RENDER_API_KEY", "STAGING_DATENBANK_URL"]) {
  test(`Bestand H3 Loeschen: fehlt ${name}, gibt es keine Wirkung und die Meldung nennt nur den Namen`, async () => {
    const { stand, optionen } = loeschAufbau({ umgebung: { [name]: "  " } });
    const { code, fehler } = await ausgang(fuehreBestandAus("loeschen", optionen));
    assert.ok(code === null, "der Lauf bricht ab");
    assert.match(String(fehler?.message), new RegExp(`${name}_fehlt`));
    assert.deepEqual([stand.datenbanken, stand.renderSchluessel, stand.ablauf], [[], [], []], "weder Datenbank noch Render noch Staging werden angesprochen");
  });
}

test("Bestand H3 Loeschen: bei einem fremden Ziel sperrt der Lauf, bevor Datenbank oder Render angesprochen werden", async () => {
  const { stand, optionen } = loeschAufbau({ adresse: FREMDES_ZIEL });
  const { fehler } = await ausgang(fuehreBestandAus("loeschen", optionen));
  assert.match(String(fehler?.message), /ziel_nicht_erlaubt/);
  assert.deepEqual([stand.datenbanken, stand.renderSchluessel, stand.ablauf], [[], [], []]);
});

test("Bestand H3 Loeschen: scheitert die Verbindung zur Datenbank, wird Hermes nicht ausgesetzt und keine Ausgabe nennt die Adresse", async () => {
  const { stand, optionen } = loeschAufbau({ umgebung: { STAGING_DATENBANK_URL: UNERREICHBARE_DATENBANK } });
  const { oeffneDatenbank, ...ohneDatenbank } = optionen;
  assert.equal(typeof oeffneDatenbank, "function");
  const { code, fehler } = await ausgang(fuehreBestandAus("loeschen", ohneDatenbank));
  assert.ok(code === null || code !== 0, "der Lauf ist rot");
  const meldung = String(fehler?.message ?? "");
  assert.match(meldung, /datenbank_nicht_erreichbar/);
  assert.equal(stelle(stand, "render:aussetzen"), -1, "ohne Datenbank wird Hermes nicht ausgesetzt");
  const alles = [meldung, ...stand.ausgabe, ...stand.angehaengt.map(({ text }) => text)].join("\n");
  for (const teil of [UNERREICHBARE_DATENBANK, DATENBANK_KENNWORT, "127.0.0.1"]) assert.ok(!alles.includes(teil), `${teil} erscheint in keiner Ausgabe`);
});

const FORTSETZEN_UMGEBUNG = Object.freeze({ BESTAND: "loeschen", RENDER_API_KEY: RENDER_SCHLUESSEL });

function fortsetzenAufbau(abweichung = {}) {
  const { umgebung, ...rest } = abweichung;
  const aufbau = loeschAufbau(rest);
  aufbau.optionen.umgebung = { ...FORTSETZEN_UMGEBUNG, ...umgebung };
  return aufbau;
}

test("Bestand H3 Fortsetzen: meldet Render den Dienst als ausgesetzt, wird Hermes fortgesetzt und der Schritt ist gruen", async () => {
  const { stand, optionen } = fortsetzenAufbau({ statusAbfrage: true });
  const { code, fehler } = await ausgang(fuehreBestandAus("fortsetzen", optionen));
  assert.equal(fehler, null, `fortsetzen laeuft ohne Fehler durch, war ${fehler?.message}`);
  assert.equal(code, 0);
  assert.deepEqual(stand.renderSchluessel, [RENDER_SCHLUESSEL], "Render wird nur mit RENDER_API_KEY angesprochen");
  assert.ok(stelle(stand, "render:fortsetzen") >= 0, `ein ausgesetztes Staging wird fortgesetzt, war ${stand.ablauf.join(" ")}`);
  assert.equal(stelle(stand, "render:aussetzen"), -1, "fortsetzen setzt nie aus");
  assert.deepEqual(stand.datenbanken, [], "fortsetzen spricht die Datenbank nicht an");
});

test("Bestand H3 Fortsetzen: meldet Render den Dienst als nicht ausgesetzt, geschieht nichts und der Schritt ist gruen", async () => {
  const { stand, optionen } = fortsetzenAufbau({ statusAbfrage: false });
  const { code, fehler } = await ausgang(fuehreBestandAus("fortsetzen", optionen));
  assert.equal(fehler, null, `fortsetzen laeuft ohne Fehler durch, war ${fehler?.message}`);
  assert.equal(code, 0);
  assert.equal(stelle(stand, "render:fortsetzen"), -1, "ein laufendes Staging wird nicht angefasst");
  assert.equal(stelle(stand, "render:aussetzen"), -1);
});

test("Bestand H3 Fortsetzen: ist der Zustand bei Render unbekannt, ist der Schritt rot mit ausgesetzt_unbekannt", async () => {
  const { stand, optionen } = fortsetzenAufbau({ statusAbfrage: null });
  const { code, fehler } = await ausgang(fuehreBestandAus("fortsetzen", optionen));
  assert.ok(code === null || code !== 0, "bei unbekanntem Zustand ist der Schritt rot, nicht still gruen");
  assert.match(String(fehler?.message), /ausgesetzt_unbekannt/, "die Meldung nennt den festen Grund ausgesetzt_unbekannt");
  assert.equal(stelle(stand, "render:aussetzen"), -1);
});

test("Bestand H3 Fortsetzen: fehlt RENDER_API_KEY, gibt es keine Wirkung und die Meldung nennt nur den Namen", async () => {
  const { stand, optionen } = fortsetzenAufbau({ statusAbfrage: true, umgebung: { RENDER_API_KEY: "  " } });
  const { code, fehler } = await ausgang(fuehreBestandAus("fortsetzen", optionen));
  assert.ok(code === null, "der Schritt bricht ab");
  assert.match(String(fehler?.message), /RENDER_API_KEY_fehlt/);
  assert.deepEqual([stand.renderSchluessel, stand.ablauf], [[], []], "Render wird nicht angesprochen");
});

test("Bestand H3 Fortsetzen: bei einem fremden Ziel sperrt der Schritt, bevor Render angesprochen wird", async () => {
  const { stand, optionen } = fortsetzenAufbau({ statusAbfrage: true, adresse: FREMDES_ZIEL });
  const { fehler } = await ausgang(fuehreBestandAus("fortsetzen", optionen));
  assert.match(String(fehler?.message), /ziel_nicht_erlaubt/);
  assert.deepEqual([stand.renderSchluessel, stand.ablauf], [[], []]);
});

const renderServer = [];

after(() => {
  for (const server of renderServer) server.close();
});

async function renderApiAttrappe(dienstAntwort) {
  const anfragen = [];
  const server = createServer((anfrage, antwort) => {
    anfragen.push({ zeile: `${anfrage.method} ${anfrage.url}`, autorisierung: anfrage.headers.authorization });
    anfrage.resume();
    anfrage.on("end", () => {
      const istDienst = anfrage.method === "GET" && anfrage.url === `/services/${DIENST_ID}`;
      const { status, koerper } = istDienst ? dienstAntwort : { status: HTTP_OK, koerper: {} };
      antwort.writeHead(status, { "content-type": "application/json" });
      antwort.end(JSON.stringify(koerper));
    });
  });
  renderServer.push(server);
  await new Promise((fertig) => server.listen(0, "127.0.0.1", fertig));
  const zugang = renderZugang({ renderUrl: `http://127.0.0.1:${server.address().port}`, renderSchluessel: RENDER_SCHLUESSEL, serviceId: DIENST_ID });
  return { zugang, anfragen };
}

const NICHT_AUSGESETZT = Object.freeze({ status: HTTP_OK, koerper: { id: DIENST_ID, suspended: "not_suspended" } });

test("Bestand H3 Render: aussetzen und fortsetzen rufen suspend und resume des Dienstes mit dem Render-Schluessel", async () => {
  const { zugang, anfragen } = await renderApiAttrappe(NICHT_AUSGESETZT);
  assert.equal(typeof zugang.aussetzen, "function", "renderZugang hat aussetzen");
  assert.equal(typeof zugang.fortsetzen, "function", "renderZugang hat fortsetzen");
  await zugang.aussetzen();
  await zugang.fortsetzen();
  assert.deepEqual(
    anfragen.map(({ zeile }) => zeile),
    [`POST /services/${DIENST_ID}/suspend`, `POST /services/${DIENST_ID}/resume`],
  );
  assert.ok(anfragen.every(({ autorisierung }) => autorisierung === `Bearer ${RENDER_SCHLUESSEL}`));
});

const AUSGESETZT_FAELLE = [
  ["Render meldet suspended", { status: HTTP_OK, koerper: { id: DIENST_ID, suspended: "suspended" } }, true],
  ["Render meldet not_suspended", NICHT_AUSGESETZT, false],
  ["Render antwortet mit einem Fehler", { status: HTTP_FEHLER, koerper: { suspended: "suspended" } }, false],
];

for (const [name, dienstAntwort, erwartet] of AUSGESETZT_FAELLE) {
  test(`Bestand H3 Render: istAusgesetzt liest den Dienst, ${name}`, async () => {
    const { zugang, anfragen } = await renderApiAttrappe(dienstAntwort);
    assert.equal(typeof zugang.istAusgesetzt, "function", "renderZugang hat istAusgesetzt");
    assert.equal(await zugang.istAusgesetzt(), erwartet);
    assert.deepEqual(anfragen.map(({ zeile }) => zeile), [`GET /services/${DIENST_ID}`]);
  });
}

const STATUS_FAELLE = [
  ["Render meldet suspended", { status: HTTP_OK, koerper: { id: DIENST_ID, suspended: "suspended" } }, true],
  ["Render meldet not_suspended", NICHT_AUSGESETZT, false],
  ["Render antwortet mit einem Fehler, der Zustand ist unbekannt", { status: HTTP_FEHLER, koerper: { suspended: "suspended" } }, null],
];

for (const [name, dienstAntwort, erwartet] of STATUS_FAELLE) {
  test(`Bestand H3 Render: ausgesetztStatus liest den Dienst, ${name}`, async () => {
    const { zugang, anfragen } = await renderApiAttrappe(dienstAntwort);
    assert.equal(typeof zugang.ausgesetztStatus, "function", "renderZugang hat ausgesetztStatus");
    assert.equal(await zugang.ausgesetztStatus(), erwartet);
    assert.deepEqual(anfragen.map(({ zeile }) => zeile), [`GET /services/${DIENST_ID}`]);
  });
}

const STAGING_DIENST = "hermes-staging";
const HTTP_NICHT_GEFUNDEN = 404;
const RENDER_DIENSTE = Object.freeze([{ service: { id: DIENST_ID, name: STAGING_DIENST } }, { service: { id: "srv-anderer", name: "hermes-produktion" } }]);

function renderAntwort(render, methode, pfad) {
  const dienst = `/services/${DIENST_ID}`;
  if (methode === "GET" && pfad === "/services") return { status: HTTP_OK, koerper: render.dienste };
  if (methode === "GET" && pfad === dienst) return { status: HTTP_OK, koerper: { id: DIENST_ID, name: STAGING_DIENST, suspended: render.ausgesetzt ? "suspended" : "not_suspended" } };
  if (methode === "POST" && pfad === `${dienst}/suspend`) return { status: render.suspendStatus, koerper: {}, ausgesetzt: true };
  if (methode === "POST" && pfad === `${dienst}/resume`) return { status: render.resumeStatus, koerper: {}, ausgesetzt: false };
  return { status: HTTP_NICHT_GEFUNDEN, koerper: {} };
}

async function renderServerFuerLauf({ dienste = RENDER_DIENSTE, suspendStatus = HTTP_OK, resumeStatus = HTTP_OK, ausgesetzt = false } = {}) {
  const render = { dienste, suspendStatus, resumeStatus, ausgesetzt, anfragen: [], fremd: [] };
  const server = createServer((anfrage, antwort) => {
    const url = new URL(anfrage.url, "http://127.0.0.1");
    render.anfragen.push({ methode: anfrage.method, pfad: url.pathname, name: url.searchParams.get("name"), autorisierung: anfrage.headers.authorization });
    anfrage.resume();
    anfrage.on("end", () => {
      const { status, koerper, ausgesetzt: danach } = renderAntwort(render, anfrage.method, url.pathname);
      if (danach !== undefined) render.ausgesetzt = danach;
      antwort.writeHead(status, { "content-type": "application/json" });
      antwort.end(JSON.stringify(koerper));
    });
  });
  renderServer.push(server);
  await new Promise((fertig) => server.listen(0, "127.0.0.1", fertig));
  render.adresse = `http://127.0.0.1:${server.address().port}`;
  return render;
}

const RENDER_API = "https://api.render.com/v1";

function leiteRenderUm(t, render) {
  const echterAbruf = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (adresse, init) => {
    const ziel = String(adresse);
    if (!ziel.startsWith(`${RENDER_API}/`)) {
      render.fremd.push(ziel);
      return Promise.reject(new Error("nur Render ist erreichbar"));
    }
    return echterAbruf(render.adresse + ziel.slice(RENDER_API.length), { ...init, signal: AbortSignal.any([fristSignal(), ...(init?.signal ? [init.signal] : [])]) });
  });
}

function laufGegenRenderServer(t, render, abweichung = {}) {
  const aufbau = loeschAufbau(abweichung);
  const { oeffneRender, ...ohneRenderAttrappe } = aufbau.optionen;
  assert.equal(typeof oeffneRender, "function");
  leiteRenderUm(t, render);
  const optionen = {
    ...ohneRenderAttrappe,
    abfrage: async (url) => {
      aufbau.stand.urls.push(url);
      const antwort = render.ausgesetzt
        ? new Response("", { status: HTTP_AUSGESETZT })
        : new Response(JSON.stringify({ ok: true, commit: COMMIT }), { status: HTTP_OK, headers: { "content-type": "application/json" } });
      aufbau.stand.ablauf.push(`healthz:${antwort.status}`);
      return antwort;
    },
  };
  return { stand: aufbau.stand, optionen };
}

const renderZeilen = (render) => render.anfragen.filter(({ methode }) => methode === "POST").map(({ methode, pfad }) => `${methode} ${pfad}`);

test("Bestand H3 Render-Weg: loeschen findet hermes-staging beim Render-Server, setzt genau diesen Dienst aus und wieder fort und ist gruen", async (t) => {
  const render = await renderServerFuerLauf();
  const { stand, optionen } = laufGegenRenderServer(t, render);
  const { code, fehler } = await ausgang(fuehreBestandAus("loeschen", optionen));
  assert.equal(fehler, null, `loeschen ueber den Render-Server laeuft ohne Fehler durch, war ${fehler?.message}`);
  assert.equal(code, 0, "nach Aussetzen, Loeschen und Fortsetzen ist der Lauf gruen");
  const suche = render.anfragen.find(({ methode, pfad }) => methode === "GET" && pfad === "/services");
  assert.equal(suche?.name, STAGING_DIENST, "der Dienst wird ueber den festen Namen hermes-staging gesucht");
  assert.deepEqual(renderZeilen(render), [`POST /services/${DIENST_ID}/suspend`, `POST /services/${DIENST_ID}/resume`], "ausgesetzt und fortgesetzt wird genau der gefundene Dienst");
  assert.ok(render.anfragen.every(({ autorisierung }) => autorisierung === `Bearer ${RENDER_SCHLUESSEL}`), "jede Anfrage an Render traegt den RENDER_API_KEY");
  assert.deepEqual(render.fremd, [], "ueber fetch wird nur die Render-API angesprochen");
  assert.ok(stelle(stand, "db:loeschen") > stelle(stand, "db:zaehlen"), "geloescht wird erst nach bestaetigtem Aussetzen");
  assert.equal(ergebnisZeile(stand).geloescht, ZWEI_TESTKUNDEN);
});

test("Bestand H3 Render-Weg: antwortet Render auf suspend mit einem Fehler, wird nichts geloescht, Hermes fortgesetzt und der Lauf ist rot", async (t) => {
  const render = await renderServerFuerLauf({ suspendStatus: HTTP_FEHLER });
  const { stand, optionen } = laufGegenRenderServer(t, render);
  const { code } = await ausgang(fuehreBestandAus("loeschen", optionen));
  assert.notEqual(code, 0, "eine Antwort ausserhalb 2xx auf suspend macht den Lauf rot");
  assert.equal(stelle(stand, "db:loeschen"), -1, "ohne bestaetigtes Aussetzen (Antwort ausserhalb 2xx) wird nicht geloescht");
  assert.deepEqual(renderZeilen(render).at(-1), `POST /services/${DIENST_ID}/resume`, "Hermes bleibt nicht ausgesetzt");
});

test("Bestand H3 Render-Weg: antwortet Render auf resume mit einem Fehler, ist der Lauf rot", async (t) => {
  const render = await renderServerFuerLauf({ resumeStatus: HTTP_FEHLER });
  const { optionen } = laufGegenRenderServer(t, render);
  const { code } = await ausgang(fuehreBestandAus("loeschen", optionen));
  assert.notEqual(code, 0, "eine Antwort ausserhalb 2xx auf resume macht den Lauf rot");
});

test("Bestand H3 Render-Weg: kennt Render keinen Dienst hermes-staging, wird nichts ausgesetzt und nichts geloescht", async (t) => {
  const render = await renderServerFuerLauf({ dienste: [RENDER_DIENSTE[1]] });
  const { stand, optionen } = laufGegenRenderServer(t, render);
  const { code } = await ausgang(fuehreBestandAus("loeschen", optionen));
  assert.notEqual(code, 0, "ohne Dienst hermes-staging ist der Lauf rot");
  assert.deepEqual(renderZeilen(render), [], "weder suspend noch resume, auch nicht fuer einen anderen Dienst");
  assert.equal(stelle(stand, "db:loeschen"), -1);
});

test("Bestand H3 Render-Weg: fortsetzen setzt einen bei Render ausgesetzten hermes-staging ueber seine gefundene Kennung fort", async (t) => {
  const render = await renderServerFuerLauf({ ausgesetzt: true });
  const { stand, optionen } = laufGegenRenderServer(t, render);
  optionen.umgebung = { ...FORTSETZEN_UMGEBUNG };
  const { code, fehler } = await ausgang(fuehreBestandAus("fortsetzen", optionen));
  assert.equal(fehler, null, `fortsetzen ueber den Render-Server laeuft ohne Fehler durch, war ${fehler?.message}`);
  assert.equal(code, 0);
  assert.deepEqual(renderZeilen(render), [`POST /services/${DIENST_ID}/resume`]);
  assert.deepEqual(stand.datenbanken, []);
});

const AUSGABE_DATEI = "/tmp/github-output-bestand-loeschen";

function mitAusgabeDatei(abweichung = {}) {
  const aufbau = loeschAufbau({ ...abweichung, umgebung: { GITHUB_OUTPUT: AUSGABE_DATEI } });
  const anhaengen = aufbau.optionen.haengeAn;
  aufbau.optionen.haengeAn = (datei, text) => {
    if (datei === AUSGABE_DATEI) aufbau.stand.ablauf.push(`ausgabe:${text}`);
    anhaengen(datei, text);
  };
  return aufbau;
}

const AUSGESETZT_MARKE = "ausgabe:ausgesetzt=true\n";

test("Bestand H3 Loeschen: vor dem Aussetzen steht ausgesetzt=true in GITHUB_OUTPUT, damit der Fortsetzen-Schritt auch nach einem Abbruch laeuft", async () => {
  const { stand, optionen } = mitAusgabeDatei();
  const { code } = await ausgang(fuehreBestandAus("loeschen", optionen));
  assert.equal(code, 0);
  const marke = stelle(stand, AUSGESETZT_MARKE);
  assert.ok(marke >= 0 && marke < stelle(stand, "render:aussetzen"), `ausgesetzt=true steht vor render:aussetzen in GITHUB_OUTPUT, war ${stand.ablauf.join(" ")}`);
});

test("Bestand H3 Loeschen: ohne Testkunden steht ausgesetzt=true nicht in GITHUB_OUTPUT", async () => {
  const { stand, optionen } = mitAusgabeDatei({ kunden: 0 });
  const { code } = await ausgang(fuehreBestandAus("loeschen", optionen));
  assert.equal(code, 0);
  assert.equal(stelle(stand, AUSGESETZT_MARKE), -1, "ohne Aussetzen wird auch kein Fortsetzen angestossen");
});

const WORKFLOW = WORKFLOW_TEXT === "" ? {} : parse(WORKFLOW_TEXT);
const JOBS = WORKFLOW.jobs ?? {};
const LOESCHEN_JOB_FRIST_MIN = 300;

function namenIn(wert, muster) {
  const treffer = [...JSON.stringify(wert ?? {}).matchAll(muster)];
  return [...new Set(treffer.map((fund) => fund[1]))].sort();
}

test("Bestand H3 Workflow: bei bestand loeschen laeuft nur der Job loeschen mit Render-Schluessel und Datenbank", () => {
  const loeschen = JOBS.loeschen;
  assert.ok(loeschen, ".github/workflows/bestand.yml hat den Job loeschen");
  assert.match(String(loeschen.if), /inputs\.bestand == 'loeschen'/, "loeschen laeuft nur bei bestand == 'loeschen'");
  assert.match(String(JOBS.vorbereiten?.if), /inputs\.bestand != 'loeschen'/, "das Anlegen laeuft bei loeschen nicht");
  assert.equal(loeschen["timeout-minutes"], LOESCHEN_JOB_FRIST_MIN);
  assert.match(JSON.stringify(loeschen.steps), /node scripts\/last\/bestand\.mjs loeschen/);
  assert.deepEqual(
    { secrets: namenIn(loeschen, /secrets\.(\w+)/g), vars: namenIn(loeschen, /vars\.(\w+)/g) },
    { secrets: ["RENDER_API_KEY", "STAGING_DATENBANK_URL"], vars: [] },
    "loeschen liest nur den Render-Schluessel und die Datenbank",
  );
});

test("Bestand H3 Workflow: nach dem Loeschen setzt ein eigener Schritt Staging auch bei Fehlern fort und bekommt nur den Render-Schluessel", () => {
  const schritte = JOBS.loeschen?.steps ?? [];
  const fortsetzen = schritte.find((schritt) => /node scripts\/last\/bestand\.mjs fortsetzen/.test(String(schritt.run)));
  assert.ok(fortsetzen, "der Job loeschen hat einen Schritt mit node scripts/last/bestand.mjs fortsetzen");
  assert.ok(schritte.indexOf(fortsetzen) > schritte.findIndex((schritt) => /bestand\.mjs loeschen/.test(String(schritt.run))), "der Schritt laeuft nach dem Loeschen");
  assert.match(String(fortsetzen.if), /always\(\)/, "der Schritt laeuft auch, wenn das Loeschen rot ist");
  assert.deepEqual(namenIn(fortsetzen, /secrets\.(\w+)/g), ["RENDER_API_KEY"], "fortsetzen liest nur den Render-Schluessel");
});

test("Bestand H3 Workflow: der Fortsetzen-Schritt haengt an der Ausgabe ausgesetzt des Loeschschritts", () => {
  const schritte = JOBS.loeschen?.steps ?? [];
  const loeschen = schritte.find((schritt) => /bestand\.mjs loeschen/.test(String(schritt.run)));
  const fortsetzen = schritte.find((schritt) => /bestand\.mjs fortsetzen/.test(String(schritt.run)));
  assert.ok(loeschen?.id, "der Loeschschritt hat eine id, damit seine Ausgabe lesbar ist");
  assert.match(String(fortsetzen?.if), new RegExp(`steps\\.${loeschen.id}\\.outputs\\.ausgesetzt == 'true'`), "fortgesetzt wird nur, wenn der Loeschschritt ausgesetzt=true gemeldet hat");
});

const HANDSTART = { event_name: "workflow_dispatch", ref: "refs/heads/master", repository: "sundartha/hermes" };
const STUFEN = ["S1", "S2", "S3"];

function laufendeJobs(jobs, kontext) {
  const ergebnisse = {};
  const offen = new Set(Object.keys(jobs));
  while (offen.size > 0) {
    const bereit = [...offen].filter((name) => [].concat(jobs[name].needs ?? []).every((vorjob) => vorjob in ergebnisse));
    assert.ok(bereit.length > 0, "die Jobs in bestand.yml haengen nicht im Kreis voneinander ab");
    for (const name of bereit) {
      const vorjobe = [].concat(jobs[name].needs ?? []);
      const alleErfolgreich = vorjobe.every((vorjob) => ergebnisse[vorjob] === "success");
      const status = { always: () => true, success: () => alleErfolgreich, failure: () => false, cancelled: () => false };
      const needs = Object.fromEntries(vorjobe.map((vorjob) => [vorjob, { result: ergebnisse[vorjob], outputs: {} }]));
      ergebnisse[name] = laeuft(jobs[name].if, { ...kontext, needs }, status) ? "success" : "skipped";
      offen.delete(name);
    }
  }
  return Object.keys(ergebnisse).filter((name) => ergebnisse[name] === "success").sort();
}

test("Bestand H3 Workflow: bei bestand loeschen laeuft genau der Job loeschen, ohne Vorjob, der wegen eines Anlegens oder eines wartenden Staging-Laufs abbricht", () => {
  const kontext = { github: HANDSTART, inputs: { bestand: "loeschen" } };
  assert.deepEqual(laufendeJobs(JOBS, kontext), ["loeschen"], "bei loeschen startet kein weiterer Job in bestand.yml");
  assert.equal(JOBS.loeschen?.needs, undefined, "der Job loeschen wartet auf keinen Vorjob");
});

function abbrechendeGruppen(datei) {
  const gruppen = [datei.concurrency, ...Object.values(datei.jobs).map((job) => job.concurrency)];
  return gruppen.filter((gruppe) => gruppe?.["cancel-in-progress"] === true).length;
}

function gruppeVon(concurrency, kontext) {
  return textMitAusdruecken(concurrency?.group, kontext);
}

function stagingGruppen() {
  const staging = workflow("staging.yml");
  return {
    nachtlauf: gruppeVon(staging.concurrency, { github: EREIGNISSE.schedule }),
    push: gruppeVon(staging.concurrency, { github: EREIGNISSE.push }),
    handstart: gruppeVon(staging.concurrency, { github: HANDSTART, inputs: { lastlauf: true } }),
    lastlauf: gruppeVon(staging.jobs.lastlauf?.concurrency, { github: HANDSTART, inputs: { lastlauf: true, art: "last" } }),
    abbrechend: abbrechendeGruppen(staging),
  };
}

function bestandGruppen(bestand) {
  const bestandWorkflow = workflow("bestand.yml");
  const kontext = { github: HANDSTART, inputs: { bestand } };
  return {
    workflow: gruppeVon(bestandWorkflow.concurrency, kontext),
    loeschen: gruppeVon(bestandWorkflow.jobs.loeschen?.concurrency, kontext),
    abbrechend: abbrechendeGruppen(bestandWorkflow),
  };
}

test("Bestand H3 Workflow: bei bestand loeschen liegt der Lauf in der Gruppe des Nachtlaufs von staging.yml, der Nachtlauf wartet also", () => {
  const { nachtlauf } = stagingGruppen();
  assert.equal(bestandGruppen("loeschen").workflow, nachtlauf, `die Workflow-Gruppe von bestand.yml bei loeschen ist die Gruppe des Nachtlaufs ${nachtlauf}`);
});

test("Bestand H3 Workflow: der Job loeschen liegt in der Gruppe der Push-Laeufe und des Lastlaufs von staging.yml, beide warten also", () => {
  const { push, lastlauf } = stagingGruppen();
  assert.equal(lastlauf, push, "in staging.yml teilen Push-Lauf und Lastlauf eine Gruppe");
  assert.equal(bestandGruppen("loeschen").loeschen, push, `der Job loeschen liegt in der Push-Gruppe ${push}`);
});

test("Bestand H3 Workflow: keine Gruppe in bestand.yml und staging.yml bricht einen laufenden oder wartenden Lauf ab", () => {
  assert.equal(stagingGruppen().abbrechend, 0, "staging.yml hat keine Gruppe mit cancel-in-progress wahr");
  for (const bestand of [...STUFEN, "loeschen"]) {
    assert.equal(bestandGruppen(bestand).abbrechend, 0, `bestand.yml hat bei ${bestand} keine Gruppe mit cancel-in-progress wahr`);
  }
});

test("Bestand H3 Workflow: bei S1, S2 und S3 bleibt die Gruppe staging-bestand und haelt weder Nachtlauf noch Push noch Lastlauf auf", () => {
  const { nachtlauf, push, handstart, lastlauf } = stagingGruppen();
  for (const stufe of STUFEN) {
    const gruppe = bestandGruppen(stufe).workflow;
    assert.equal(gruppe, "staging-bestand", `bei ${stufe} ist die Workflow-Gruppe staging-bestand`);
    assert.ok(![nachtlauf, push, handstart, lastlauf].includes(gruppe), `bei ${stufe} teilt bestand.yml keine Gruppe mit staging.yml`);
  }
});

const MANDANT_SQL =`INSERT INTO tenant (id, status, idp_subject, country, stripe_subscription_id, stripe_plan_slug)
  VALUES ($1, 'active', $1, 'DE', $1 || '-abo', 'starter')`;
const KONTO_SQL = "INSERT INTO account (sub, email, tenant_id) VALUES ($1, $2, $3)";
const SITZUNG_SQL = "INSERT INTO session (id, sub, tenant_id, expires_at) VALUES ($1 || '-sitzung', $1, $2, '2099-01-01T00:00:00Z')";
const NUMMER_SQL = "INSERT INTO number (id, tenant_id, e164, provider, status, country) VALUES ($1 || '-nummer', $1, $2, 'telnyx', 'active', 'DE')";
const ANRUF_SQL = `INSERT INTO call (id, tenant_id, stream_token, direction, status, from_e164, to_e164, goal, started_at, max_duration_s, provider)
  VALUES ($1, $2, $1 || '-token', 'outbound', 'completed', '+4930555000401', '+4915112345678', 'Bestand', '2026-01-01T00:00:00Z', 600, 'telnyx')`;
const TRANSKRIPT_SQL = "INSERT INTO transcript_segment (call_id, tenant_id, role, text, at) VALUES ($1, $2, 'agent', 'Hallo', '2026-01-01T00:00:01Z')";
const RESERVIERUNG_SQL = "INSERT INTO budget_reservierung (call_id, tenant_id, cents, ablauf_um) VALUES ($1, $2, 50, '2099-01-01T00:00:00Z')";
const VERBRAUCH_SQL = "INSERT INTO usage_event (id, tenant_id, call_id, kind, quantity, cost_cents, occurred_at) VALUES ($1 || '-verbrauch', $2, $1, 'call_minutes', 1, 5, '2026-01-01T00:01:00Z')";
const PROTOKOLL_SQL = "INSERT INTO audit_log (actor_sub, tenant_id, action, detail) VALUES ($1, $2, 'bestand.test', 'angelegt')";

const DATENBESTAND = [
  { mandant: "testmandant-a", konten: ["k6-bestand-0@last.invalid"], nummer: "+4930555000901", anrufe: 3 },
  { mandant: "testmandant-b", konten: ["k6-bestand-1@last.invalid"], nummer: "+4930555000902", anrufe: 2 },
  { mandant: "c-kunde", konten: ["k6-1800000000000-0-kunde-1@last.invalid"], nummer: "+4930555000903", anrufe: 2 },
  { mandant: "probe-auftraggeber", konten: ["probe-auftraggeber@beispiel.invalid"], nummer: "+4930555000904", anrufe: 1 },
  { mandant: "gemischt", konten: ["k6-bestand-2@last.invalid", "fremd@beispiel.invalid"], nummer: "+4930555000905", anrufe: 1 },
];
const TESTMANDANTEN = ["testmandant-a", "testmandant-b"];
const GLOBALE_ZAEHLER = Object.freeze(["nummer_lebend_zahl", "nummer_schluessel"]);

async function verbunden(adresse) {
  const verbindung = new pg.Client({ connectionString: adresse });
  await verbindung.connect();
  return verbindung;
}

async function mitVerbindung(adresse, arbeit) {
  const verbindung = await verbunden(adresse);
  try {
    return await arbeit(verbindung);
  } finally {
    await verbindung.end();
  }
}

function verwaltungsAdresse(db) {
  const adresse = new URL(process.env[POSTGRES_VARIABLE]);
  adresse.pathname = new URL(db.adresse).pathname;
  return adresse.href;
}

async function anrufeAnlegen(verbindung, mandant, anrufe) {
  for (let anruf = 0; anruf < anrufe; anruf += 1) {
    const kennung = `${mandant}-anruf-${anruf}`;
    for (const sql of [ANRUF_SQL, TRANSKRIPT_SQL, RESERVIERUNG_SQL, VERBRAUCH_SQL]) await verbindung.query(sql, [kennung, mandant]);
  }
}

async function mandantAnlegen(verbindung, { mandant, konten, nummer, anrufe }) {
  await verbindung.query("SELECT set_config('app.current_tenant', $1, false)", [mandant]);
  await verbindung.query(MANDANT_SQL, [mandant]);
  for (const [platz, email] of konten.entries()) {
    const sub = `${mandant}-sub-${platz}`;
    await verbindung.query(KONTO_SQL, [sub, email, mandant]);
    await verbindung.query(SITZUNG_SQL, [sub, mandant]);
    await verbindung.query(PROTOKOLL_SQL, [sub, mandant]);
  }
  await verbindung.query(NUMMER_SQL, [mandant, nummer]);
  await anrufeAnlegen(verbindung, mandant, anrufe);
}

async function befuellteDatenbank(t) {
  const db = await echteDatenbankMitRolle(t);
  if (!db) return null;
  await mitVerbindung(db.adresse, async (verbindung) => {
    const runner = { withClient: (arbeit) => arbeit({ query: (text, werte) => verbindung.query(text, werte), exec: (sql) => verbindung.query(sql) }) };
    await makePgStoreMitSperre(runner).init();
    for (const eintrag of DATENBESTAND) await mandantAnlegen(verbindung, eintrag);
  });
  return db;
}

async function alleZeilen(verwaltung) {
  const { rows: tabellen } = await verwaltung.query(
    "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name",
  );
  const zeilen = {};
  for (const { table_name: tabelle } of tabellen) {
    const { rows } = await verwaltung.query(`SELECT to_jsonb(zeile)::text AS inhalt FROM ${verwaltung.escapeIdentifier(tabelle)} zeile`);
    zeilen[tabelle] = rows.map(({ inhalt }) => inhalt).sort();
  }
  return zeilen;
}

async function sicherheitsLage(verwaltung) {
  const { rows: tabellen } = await verwaltung.query(
    "SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' ORDER BY relname",
  );
  const { rows: regeln } = await verwaltung.query("SELECT tablename, policyname, qual, with_check FROM pg_policies WHERE schemaname = 'public' ORDER BY tablename, policyname");
  return { tabellen, regeln };
}

function kennungenVon(mandanten) {
  const eintraege = DATENBESTAND.filter(({ mandant }) => mandanten.includes(mandant));
  return eintraege.flatMap(({ mandant, konten }) => [mandant, ...konten, ...konten.map((_, platz) => `${mandant}-sub-${platz}`)]);
}

function gehoertZu(inhalt, kennungen) {
  return kennungen.some((kennung) => inhalt.includes(JSON.stringify(kennung)));
}

function ohneZeilenVon(zeilen, kennungen) {
  return Object.fromEntries(
    Object.entries(zeilen)
      .filter(([tabelle]) => !GLOBALE_ZAEHLER.includes(tabelle))
      .map(([tabelle, inhalte]) => [tabelle, inhalte.filter((inhalt) => !gehoertZu(inhalt, kennungen))]),
  );
}

async function zeilenUnterRls(verbindung, mandant) {
  const { rows: tabellen } = await verbindung.query(
    "SELECT table_name FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'tenant_id' ORDER BY table_name",
  );
  await verbindung.query("SELECT set_config('app.current_tenant', $1, false)", [mandant]);
  const funde = [];
  for (const { table_name: tabelle } of tabellen) {
    const { rows } = await verbindung.query(`SELECT count(*)::int AS zahl FROM ${verbindung.escapeIdentifier(tabelle)} WHERE tenant_id = $1`, [mandant]);
    if (rows[0].zahl > 0) funde.push(`${tabelle}: ${rows[0].zahl}`);
  }
  return funde;
}

const immerAusgesetzt = async () => true;

test("Bestand H3 Datenbank: loeschen entfernt die Testmandanten vollstaendig, auch aus RLS-Tabellen ohne Fremdschluessel und audit_log, und laesst jede andere Zeile unveraendert", async (t) => {
  const db = await befuellteDatenbank(t);
  if (!db) return;
  const kennungen = kennungenVon(TESTMANDANTEN);
  const verwaltungsadresse = verwaltungsAdresse(db);
  const vorher = await mitVerbindung(verwaltungsadresse, alleZeilen);
  const lageVorher = await mitVerbindung(verwaltungsadresse, sicherheitsLage);
  assert.ok(vorher.budget_reservierung.some((inhalt) => gehoertZu(inhalt, kennungen)), "die Testmandanten haben Zeilen in budget_reservierung");
  assert.ok(vorher.audit_log.some((inhalt) => gehoertZu(inhalt, kennungen)), "die Testmandanten haben Zeilen in audit_log");
  const geloescht = await mitVerbindung(db.adresse, (verbindung) => loescheBestand(verbindung, { vorCommit: immerAusgesetzt }));
  assert.equal(geloescht, TESTMANDANTEN.length, "die Rueckgabe ist die Zahl geloeschter Testmandanten");
  const nachher = await mitVerbindung(verwaltungsadresse, alleZeilen);
  const reste = Object.entries(nachher).flatMap(([tabelle, inhalte]) => inhalte.filter((inhalt) => gehoertZu(inhalt, kennungen)).map((inhalt) => `${tabelle}: ${inhalt}`));
  assert.deepEqual(reste, [], "keine Zeile irgendeiner Tabelle traegt noch Kennung, sub oder E-Mail eines Testmandanten");
  for (const mandant of TESTMANDANTEN) {
    assert.deepEqual(await mitVerbindung(db.adresse, (verbindung) => zeilenUnterRls(verbindung, mandant)), [], `unter RLS sieht ${mandant} keine Zeile mehr`);
  }
  assert.deepEqual(ohneZeilenVon(nachher, kennungen), ohneZeilenVon(vorher, kennungen), "jede Zeile anderer Mandanten und Konten ist unveraendert, auch C-Kunde, Probe-Auftraggeber und der gemischte Mandant");
  assert.deepEqual(await mitVerbindung(verwaltungsadresse, sicherheitsLage), lageVorher, "RLS, FORCE ROW LEVEL SECURITY und Policies bleiben unveraendert");
});

test("Bestand H3 Datenbank: liefert vorCommit nicht ausgesetzt, wird nichts committet und alles ist noch da", async (t) => {
  const db = await befuellteDatenbank(t);
  if (!db) return;
  const verwaltungsadresse = verwaltungsAdresse(db);
  const vorher = await mitVerbindung(verwaltungsadresse, alleZeilen);
  const meldung = await mitVerbindung(db.adresse, (verbindung) => loescheBestand(verbindung, { vorCommit: async () => false })).then(
    () => assert.fail("ohne ausgesetztes Staging bricht das Loeschen ab"),
    (fehler) => String(fehler?.message ?? fehler),
  );
  assert.match(meldung, /staging_nicht_ausgesetzt/);
  assert.deepEqual(await mitVerbindung(verwaltungsadresse, alleZeilen), vorher, "nach dem ROLLBACK ist jede Zeile noch da");
});

test("Bestand H3 Datenbank: scheitert das Loeschen an einem Fremdschluessel, wird zurueckgerollt und nur ein fester Grund genannt", async (t) => {
  const db = await befuellteDatenbank(t);
  if (!db) return;
  await mitVerbindung(db.adresse, async (verbindung) => {
    await verbindung.query("CREATE TABLE fremder_bezug (call_id text NOT NULL REFERENCES call(id))");
    await verbindung.query("INSERT INTO fremder_bezug (call_id) VALUES ('testmandant-a-anruf-0')");
  });
  const verwaltungsadresse = verwaltungsAdresse(db);
  const vorher = await mitVerbindung(verwaltungsadresse, alleZeilen);
  const meldung = await mitVerbindung(db.adresse, (verbindung) => loescheBestand(verbindung, { vorCommit: immerAusgesetzt })).then(
    () => assert.fail("ein verletzter Fremdschluessel bricht das Loeschen ab"),
    (fehler) => String(fehler?.message ?? fehler),
  );
  assert.match(meldung, /^datenbank_fehler$/, `nur der feste Grund, nicht die Meldung des Treibers, war ${meldung}`);
  assert.deepEqual(await mitVerbindung(verwaltungsadresse, alleZeilen), vorher, "kein Mandant bleibt halb geloescht");
});

const MASSEN_MANDANT_SQL = `INSERT INTO tenant (id, status, idp_subject, country)
  SELECT 'massen-' || nr, 'active', 'massen-' || nr, 'DE' FROM generate_series(0, $1::int - 1) AS nr`;
const MASSEN_KONTO_SQL = `INSERT INTO account (sub, email, tenant_id)
  SELECT 'massen-' || nr || '-sub', 'k6-bestand-' || (100 + nr) || '@last.invalid', 'massen-' || nr FROM generate_series(0, $1::int - 1) AS nr`;
const MASSEN_ANRUF_SQL = `INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at, provider)
  SELECT 'massen-' || nr || '-anruf', 'massen-' || nr, 'massen-' || nr || '-token', 'outbound', 'completed', '2026-01-01T00:00:00Z', 'telnyx' FROM generate_series(0, $1::int - 1) AS nr`;
const MASSEN_STAND_SQL = `SELECT t.id, (SELECT count(*)::int FROM account a WHERE a.tenant_id = t.id) AS konten, (SELECT count(*)::int FROM call c WHERE c.tenant_id = t.id) AS anrufe
  FROM (SELECT 'massen-' || nr AS id FROM generate_series(0, $1::int - 1) AS nr) t`;

function gruppenGroesse() {
  const groesse = datenbankModul.LOESCHEN_GRUPPE;
  assert.ok(Number.isSafeInteger(groesse) && groesse > 0, "scripts/last/bestand-datenbank.mjs exportiert die Gruppengroesse LOESCHEN_GRUPPE");
  return groesse;
}

async function massenStand(verwaltungsadresse, anzahl) {
  const { rows } = await mitVerbindung(verwaltungsadresse, (verwaltung) => verwaltung.query(MASSEN_STAND_SQL, [anzahl]));
  const vollstaendig = rows.filter(({ konten, anrufe }) => konten === 1 && anrufe === 1).length;
  const weg = rows.filter(({ konten, anrufe }) => konten === 0 && anrufe === 0).length;
  return { vollstaendig, weg, halb: rows.length - vollstaendig - weg };
}

test("Bestand H3 Datenbank: mehr Testmandanten als eine Gruppe, meldet vorCommit beim zweiten COMMIT nicht ausgesetzt, ist die erste Gruppe ganz weg und der Rest ganz da, ein zweiter Lauf raeumt ab", async (t) => {
  const gruppe = gruppenGroesse();
  const db = await befuellteDatenbank(t);
  if (!db) return;
  const anzahl = gruppe + 1;
  const verwaltungsadresse = verwaltungsAdresse(db);
  await mitVerbindung(verwaltungsadresse, async (verwaltung) => {
    for (const sql of [MASSEN_MANDANT_SQL, MASSEN_KONTO_SQL, MASSEN_ANRUF_SQL]) await verwaltung.query(sql, [anzahl]);
  });
  const antworten = [true, false];
  const meldung = await mitVerbindung(db.adresse, (verbindung) => loescheBestand(verbindung, { vorCommit: async () => antworten.shift() ?? false })).then(
    () => assert.fail("beim zweiten COMMIT ist Staging nicht mehr ausgesetzt"),
    (fehler) => String(fehler?.message ?? fehler),
  );
  assert.match(meldung, /staging_nicht_ausgesetzt/);
  const zwischenstand = await massenStand(verwaltungsadresse, anzahl);
  const testmandantenGesamt = anzahl + TESTMANDANTEN.length;
  assert.equal(zwischenstand.halb, 0, "kein Mandant bleibt halb geloescht");
  assert.ok(zwischenstand.weg > 0 && zwischenstand.weg <= gruppe, `die erste Gruppe ist weg, waren ${zwischenstand.weg}`);
  const geloescht = await mitVerbindung(db.adresse, (verbindung) => loescheBestand(verbindung, { vorCommit: immerAusgesetzt }));
  assert.equal(geloescht, testmandantenGesamt - gruppe, "der zweite Lauf loescht genau den Rest");
  assert.deepEqual(await massenStand(verwaltungsadresse, anzahl), { vollstaendig: 0, weg: anzahl, halb: 0 }, "nach dem zweiten Lauf ist kein Testmandant mehr da");
});

const AUDIT_SQL = "INSERT INTO audit_log (actor_sub, tenant_id, action, detail) VALUES ($1, $2, $3, $4) RETURNING id";
const AUDIT_ZEILE_SQL = "SELECT to_jsonb(zeile)::text AS inhalt FROM audit_log zeile WHERE id = $1";
const FREMDER_BETREIBER = "betreiber-sub-fremd";
const TESTKONTO_SUB = "testmandant-a-sub-0";
const DETAIL_MIT_TESTKENNUNG = "betrifft testmandant-a, testmandant-a-sub-0, k6-bestand-0@last.invalid und c-kunde";

async function auditZeilenAnlegen(verwaltungsadresse) {
  return mitVerbindung(verwaltungsadresse, async (verwaltung) => {
    const anlegen = async (werte) => {
      const { rows } = await verwaltung.query(AUDIT_SQL, werte);
      return rows[0].id;
    };
    return {
      fremdMitTestkennung: await anlegen([FREMDER_BETREIBER, null, "betreiber.notiz", DETAIL_MIT_TESTKENNUNG]),
      testkontoOhneMandant: await anlegen([TESTKONTO_SUB, null, "konto.anmeldung", "ohne Mandant"]),
      testmandant: await anlegen([FREMDER_BETREIBER, "testmandant-a", "betreiber.aenderung", "am Testmandanten"]),
      fremderMandant: await anlegen([FREMDER_BETREIBER, "c-kunde", "betreiber.aenderung", "testmandant-a k6-bestand-0@last.invalid"]),
    };
  });
}

async function auditZeile(verwaltungsadresse, id) {
  const { rows } = await mitVerbindung(verwaltungsadresse, (verwaltung) => verwaltung.query(AUDIT_ZEILE_SQL, [id]));
  return rows[0]?.inhalt ?? null;
}

test("Bestand H3 Datenbank: in audit_log gehen nur Zeilen mit der tenant_id eines Testmandanten oder dem actor_sub eines Testkontos, nie nach dem Inhalt von detail", async (t) => {
  const db = await befuellteDatenbank(t);
  if (!db) return;
  const verwaltungsadresse = verwaltungsAdresse(db);
  const zeilen = await auditZeilenAnlegen(verwaltungsadresse);
  const fremdVorher = await auditZeile(verwaltungsadresse, zeilen.fremdMitTestkennung);
  const fremderMandantVorher = await auditZeile(verwaltungsadresse, zeilen.fremderMandant);
  await mitVerbindung(db.adresse, (verbindung) => loescheBestand(verbindung, { vorCommit: immerAusgesetzt }));
  assert.equal(await auditZeile(verwaltungsadresse, zeilen.fremdMitTestkennung), fremdVorher, "die Betreiberzeile ohne tenant_id eines fremden Akteurs bleibt unveraendert, auch wenn detail Kennung, sub und E-Mail eines Testmandanten nennt");
  assert.equal(await auditZeile(verwaltungsadresse, zeilen.testkontoOhneMandant), null, "die Zeile ohne tenant_id mit dem actor_sub eines Testkontos ist weg");
  assert.equal(await auditZeile(verwaltungsadresse, zeilen.testmandant), null, "die Zeile mit der tenant_id eines Testmandanten ist weg");
  assert.equal(await auditZeile(verwaltungsadresse, zeilen.fremderMandant), fremderMandantVorher, "die Zeile mit der tenant_id eines fremden Mandanten bleibt unveraendert");
});

const VOLLE_DATENBANK_BYTES = GROESSE_GRENZE_BYTES;

function alsVolleDatenbank(verbindung, anweisungen) {
  const fragen = async (text, werte) => {
    const sql = String(text?.text ?? text);
    anweisungen.push(sql);
    const antwort = await verbindung.query(text, werte);
    if (!/pg_database_size/i.test(sql)) return antwort;
    return { ...antwort, rows: antwort.rows.map((zeile) => Object.fromEntries(Object.keys(zeile).map((spalte) => [spalte, String(VOLLE_DATENBANK_BYTES)]))) };
  };
  return new Proxy(verbindung, {
    get(ziel, name) {
      if (name === "query") return fragen;
      const wert = Reflect.get(ziel, name, ziel);
      return typeof wert === "function" ? wert.bind(ziel) : wert;
    },
  });
}

test("Bestand H3 Datenbank: ist die Datenbank schon an der Groessengrenze, loescht loeschen die Testmandanten ohne Hilfsindizes, statt zu scheitern", async (t) => {
  const db = await befuellteDatenbank(t);
  if (!db) return;
  const kennungen = kennungenVon(TESTMANDANTEN);
  const verwaltungsadresse = verwaltungsAdresse(db);
  const vorher = await mitVerbindung(verwaltungsadresse, alleZeilen);
  const anweisungen = [];
  const { geloescht, fehler } = await mitVerbindung(db.adresse, (verbindung) => loescheBestand(alsVolleDatenbank(verbindung, anweisungen), { vorCommit: immerAusgesetzt })).then(
    (zahl) => ({ geloescht: zahl, fehler: null }),
    (abbruch) => ({ geloescht: null, fehler: String(abbruch?.message ?? abbruch) }),
  );
  assert.equal(fehler, null, `an der Groessengrenze scheitert das Loeschen nicht, war ${fehler}`);
  assert.equal(geloescht, TESTMANDANTEN.length, "die Testmandanten werden trotzdem geloescht");
  assert.deepEqual(anweisungen.filter((sql) => /CREATE\s+INDEX/i.test(sql)), [], "an der Groessengrenze legt loeschen keinen Hilfsindex an, der die Datenbank weiter fuellt");
  const nachher = await mitVerbindung(verwaltungsadresse, alleZeilen);
  const reste = Object.entries(nachher).flatMap(([tabelle, inhalte]) => inhalte.filter((inhalt) => gehoertZu(inhalt, kennungen)).map((inhalt) => `${tabelle}: ${inhalt}`));
  assert.deepEqual(reste, [], "keine Zeile eines Testmandanten bleibt");
  assert.deepEqual(ohneZeilenVon(nachher, kennungen), ohneZeilenVon(vorher, kennungen), "jede andere Zeile bleibt unveraendert");
});
