import assert from "node:assert/strict";
import { test } from "node:test";

import { STAGING_DIENST } from "../../scripts/last/ziel.mjs";
import { laufe as laufeGrenzen, LAUFZEIT_S } from "./grenzen-welt.js";
import { DATENBANK_BEI_RENDER, DATENBANK_ID, imLauf, RENDER_GEHEIM, renderMetriken, stelleRender } from "./render-metriken.js";
import { baueWelt, UMGEBUNG as UMGEBUNG_AUSFALL } from "./render-neustart-welt.js";
import { istNichtGemessen, laufe, melde, nenntZahl, ressourcenTabelle, teil } from "./ressourcen-welt.js";

const DAUER_S = 120;
const DAUER_MS = DAUER_S * 1000;
const AUSFALL_DAUER_S = 2300;
const HTTP_KAPUTT = 500;
const GENAU = 1e-6;
const NOTBREMSE = Object.freeze({ timeout: 20_000 });
const GRUENES_URTEIL = Object.freeze({ gruen: true, gruende: [] });
const MIT_DATENBANK = Object.freeze({ STAGING_DATENBANK_URL: DATENBANK_BEI_RENDER });

const messung = (einheit, hoechstens, ...instanzen) => ({ einheit, hoechstens, instanzen });
const beiRender = (dauerS) => ({
  [STAGING_DIENST]: {
    cpu: messung("cpu", 0.5, imLauf(dauerS, [0.2, 0.4])),
    memory: messung("GB", 0.5, imLauf(dauerS, [0.3, 0.46])),
  },
  [DATENBANK_ID]: {
    cpu: messung("cpu", 0.1, imLauf(dauerS, [0.1, 0.07])),
    memory: messung("GB", 1, imLauf(dauerS, [0.05, 0.11])),
  },
});
const SERVER = Object.freeze({
  cpu: { durchschnitt: 0.3, hoechst: 0.4, einheit: "cpu", durchschnittProzent: 60, hoechstProzent: 80 },
  speicher: { durchschnitt: 0.38, hoechst: 0.46, einheit: "GB", durchschnittProzent: 76, hoechstProzent: 92 },
});
const DATENBANK = Object.freeze({
  cpu: { durchschnitt: 0.085, hoechst: 0.1, einheit: "cpu", durchschnittProzent: 85, hoechstProzent: 100 },
  speicher: { durchschnitt: 0.08, hoechst: 0.11, einheit: "GB", durchschnittProzent: 8, hoechstProzent: 11 },
});

async function laufeMitRender(t, antwort, fall = {}) {
  const anfragen = stelleRender(t, antwort);
  const lauf = await laufe(t, { dauerMs: DAUER_MS, umgebung: MIT_DATENBANK, ...fall });
  assert.ok(anfragen.some(({ pfad }) => pfad.startsWith("/metrics/")), "der Lauf fragt die gestellten Messwerte von Render ab");
  return { ...lauf, anfragen };
}

function istMesswert(wert, erwartet, name) {
  const gemessen = JSON.stringify(wert);
  assert.deepEqual(Object.keys(wert ?? {}).sort(), Object.keys(erwartet).sort(), `${name}, war: ${gemessen}`);
  for (const [feld, soll] of Object.entries(erwartet)) {
    if (typeof soll === "string") assert.equal(wert[feld], soll, `${name}.${feld}`);
    else assert.ok(Math.abs(wert[feld] - soll) < GENAU, `${name}.${feld} ist ${soll}, war: ${gemessen}`);
  }
}

function sindGemessen(lauf, name, { cpu, speicher }) {
  const werte = teil(lauf, name);
  istMesswert(werte.cpu, cpu, `CPU (${name})`);
  istMesswert(werte.speicher, speicher, `Arbeitsspeicher (${name})`);
}

function sindNichtGemessen(lauf, name) {
  const { cpu, speicher } = teil(lauf, name);
  istNichtGemessen(cpu, `CPU (${name})`);
  istNichtGemessen(speicher, `Arbeitsspeicher (${name})`);
  const { auslastung } = ressourcenTabelle(lauf.zusammenfassung)[name]();
  for (const { nichtGemessen } of [cpu, speicher]) assert.ok(auslastung.includes(`nicht gemessen (${nichtGemessen})`), `die Zelle nennt den Grund, war: ${auslastung}`);
}

function endetGruenOhneGeheimnis(lauf) {
  assert.deepEqual([lauf.urteil, lauf.ergebnis.gueltig, lauf.code], [GRUENES_URTEIL, true, 0]);
  for (const geheim of RENDER_GEHEIM) assert.ok(!lauf.ausgabe.includes(geheim), `${geheim} steht in der Ausgabe`);
}

const JE_ART = [
  ...["kurz", "last", "spitze", "dauer"].map((art) => [art, (t) => laufeMitRender(t, renderMetriken(beiRender(DAUER_S)), { art })]),
  ["ausfall", async (t) => melde(await baueWelt(t, { metriken: renderMetriken(beiRender(AUSFALL_DAUER_S)) }).laufe({ umgebung: { ...UMGEBUNG_AUSFALL, ...MIT_DATENBANK } }))],
  [
    "grenzen",
    async (t) => {
      stelleRender(t, renderMetriken(beiRender(LAUFZEIT_S)));
      return melde(await laufeGrenzen(t, { umgebung: MIT_DATENBANK }));
    },
  ],
];

for (const [art, starte] of JE_ART) {
  test(`Lastlauf ${art}: Ergebnis und Tabelle nennen CPU und Arbeitsspeicher von Server und Datenbank bei Render, nur aus der Zeit des Laufs und auch als Anteil an der Grenze`, async (t) => {
    const lauf = await starte(t);
    sindGemessen(lauf, "server", SERVER);
    sindGemessen(lauf, "datenbank", DATENBANK);
    endetGruenOhneGeheimnis(lauf);
    const tabelle = ressourcenTabelle(lauf.zusammenfassung);
    for (const prozent of [60, 80, 76, 92]) nenntZahl(tabelle.server().auslastung, prozent);
    for (const prozent of [85, 100, 8, 11]) nenntZahl(tabelle.datenbank().auslastung, prozent);
  });
}

test("Stresslauf: jeder Kurvenpunkt nennt CPU und Arbeitsspeicher aus der Zeit seiner eigenen Stufe", async (t) => {
  const stufen = Array.from({ length: 13 }, (_, nummer) => nummer);
  const jeStufe = (wert) => stufen.flatMap((nummer) => [[nummer * DAUER_S + 10, wert(nummer)], [nummer * DAUER_S + 40, 0]]);
  const verbrauch = { cpu: messung("cpu", 100, jeStufe((nummer) => nummer + 1)), memory: messung("GB", 100, jeStufe((nummer) => nummer + 21)) };
  const lauf = await laufeMitRender(t, renderMetriken({ [STAGING_DIENST]: verbrauch, [DATENBANK_ID]: verbrauch }), { art: "stress" });
  for (const name of ["server", "datenbank"]) {
    assert.deepEqual(
      lauf.kurve.map(({ ressourcen }) => [ressourcen[name].cpu?.hoechst, ressourcen[name].speicher?.hoechst]),
      stufen.map((nummer) => [nummer + 1, nummer + 21]),
      name,
    );
  }
  endetGruenOhneGeheimnis(lauf);
});

test("Lastlauf Render: laufen zwei Instanzen, zaehlt der hoechste Wert beider und der Durchschnitt ueber alle Messpunkte", async (t) => {
  const alle = beiRender(DAUER_S);
  alle[STAGING_DIENST].cpu = messung("cpu", 1, imLauf(DAUER_S, [0.1, 0.2]), imLauf(DAUER_S, [0.6]));
  const lauf = await laufeMitRender(t, renderMetriken(alle));
  istMesswert(teil(lauf, "server").cpu, { durchschnitt: 0.3, hoechst: 0.6, einheit: "cpu", durchschnittProzent: 30, hoechstProzent: 60 }, "CPU (server)");
});

const kaputt = () => Response.json({ message: `failed: ${RENDER_GEHEIM.join(" ")}` }, { status: HTTP_KAPUTT });
const ohneMesspunkte = () => Response.json([{ labels: [], values: [], unit: "cpu" }]);
const ohneGrenze = ({ cpu, speicher }) => Object.fromEntries(Object.entries({ cpu, speicher }).map(([name, { durchschnitt, hoechst, einheit }]) => [name, { durchschnitt, hoechst, einheit }]));
const NULL_ALS_GRENZE = () => Response.json([{ labels: [], values: [{ timestamp: new Date(1_800_000_010_000).toISOString(), value: 0 }], unit: "cpu" }]);
const ANDERE_EINHEIT = () => Response.json([{ labels: [], values: [{ timestamp: new Date(1_800_000_010_000).toISOString(), value: 512 }], unit: "MB" }]);
const GRENZE_UNBRAUCHBAR = [
  ["mit 500 antwortet", kaputt],
  ["keine Messpunkte hat", ohneMesspunkte],
  ["0 ist", NULL_ALS_GRENZE],
  ["eine andere Einheit als der Verbrauch nennt", ANDERE_EINHEIT],
];

for (const [name, antwort] of GRENZE_UNBRAUCHBAR) {
  test(`Lastlauf Render: wenn nur die Abfrage der Grenze ${name}, stehen CPU und Arbeitsspeicher ohne Prozent in Ergebnis und Tabelle`, async (t) => {
    const metriken = renderMetriken(beiRender(DAUER_S));
    const lauf = await laufeMitRender(t, (url, optionen) => (url.pathname.endsWith("-limit") ? antwort() : metriken(url, optionen)));
    sindGemessen(lauf, "server", ohneGrenze(SERVER));
    sindGemessen(lauf, "datenbank", ohneGrenze(DATENBANK));
    const { auslastung } = ressourcenTabelle(lauf.zusammenfassung).server();
    nenntZahl(auslastung, 0.4);
    assert.match(auslastung, /0\.46 ?GB/, "ein halb voller Speicher ist nicht auf 0.5 gerundet und nennt seine Einheit");
    endetGruenOhneGeheimnis(lauf);
  });
}

const haengtBisZurFrist = (_url, { signal }) =>
  new Promise((_fertig, scheitert) => {
    if (signal?.aborted) scheitert(signal.reason);
    signal?.addEventListener("abort", () => scheitert(signal.reason));
  });
const keineVerbindung = () => {
  throw new TypeError(`fetch failed: ${RENDER_GEHEIM.join(" ")}`);
};
const AUSFAELLE = [
  ["nicht erreichbar ist", keineVerbindung],
  ["mit 500 antwortet", kaputt],
  ["kein JSON liefert", () => new Response("kein json")],
  ["statt einer Liste ein Objekt liefert", () => Response.json({ values: [{ value: 1 }] })],
  ["keine Reihe liefert", () => Response.json([])],
  ["nur Reihen ohne Messpunkte liefert", ohneMesspunkte],
  ["nur Messpunkte ohne Zahl liefert", () => Response.json([{ labels: [], values: [{ timestamp: "2027-01-15T08:00:10Z", value: null }], unit: "cpu" }])],
];

for (const [name, antwort] of AUSFAELLE) {
  test(`Lastlauf Render: wenn Render ${name}, endet der Lauf mit seinem Urteil, und CPU und Arbeitsspeicher sind mit Grund nicht gemessen`, async (t) => {
    const lauf = await laufeMitRender(t, antwort);
    sindNichtGemessen(lauf, "server");
    sindNichtGemessen(lauf, "datenbank");
    teil(lauf, "ersatz");
    endetGruenOhneGeheimnis(lauf);
  });
}

test("Lastlauf Render: antwortet Render gar nicht, beendet eine Frist die Abfragen, und der Lauf endet mit seinem Urteil", NOTBREMSE, async (t) => {
  t.mock.method(AbortSignal, "timeout", () => AbortSignal.abort(new DOMException("Frist abgelaufen", "TimeoutError")));
  const lauf = await laufeMitRender(t, haengtBisZurFrist);
  sindNichtGemessen(lauf, "server");
  sindNichtGemessen(lauf, "datenbank");
  endetGruenOhneGeheimnis(lauf);
});

test("Stresslauf: antwortet Render nicht, faehrt der Lauf trotzdem alle Stufen und endet gruen", async (t) => {
  const lauf = await laufeMitRender(t, kaputt, { art: "stress" });
  assert.equal(lauf.kurve.length, 13);
  sindNichtGemessen(lauf, "server");
  endetGruenOhneGeheimnis(lauf);
});

test("Lastlauf ausfall: liefert Render nur die Messwerte nicht, bleiben Neustart, Deploy und Urteil davon unberuehrt", async (t) => {
  const lauf = melde(await baueWelt(t, { metriken: kaputt }).laufe({ umgebung: { ...UMGEBUNG_AUSFALL, ...MIT_DATENBANK } }));
  sindNichtGemessen(lauf, "server");
  sindNichtGemessen(lauf, "datenbank");
  endetGruenOhneGeheimnis(lauf);
  assert.match(lauf.zusammenfassung, /^Q9 .*grün/m);
});

test("Lastlauf Render: kennt Render nur die Datenbank nicht, bleiben die Werte des Servers", async (t) => {
  const { [STAGING_DIENST]: server } = beiRender(DAUER_S);
  const lauf = await laufeMitRender(t, renderMetriken({ [STAGING_DIENST]: server }));
  sindGemessen(lauf, "server", SERVER);
  sindNichtGemessen(lauf, "datenbank");
  endetGruenOhneGeheimnis(lauf);
});

test("Lastlauf Render: scheitert nur der Arbeitsspeicher, bleibt die CPU stehen", async (t) => {
  const metriken = renderMetriken(beiRender(DAUER_S));
  const lauf = await laufeMitRender(t, (url, optionen) => (url.pathname.endsWith("/memory") ? kaputt() : metriken(url, optionen)));
  const { cpu, speicher } = teil(lauf, "server");
  istMesswert(cpu, SERVER.cpu, "CPU (server)");
  istNichtGemessen(speicher, "Arbeitsspeicher (server)");
});

const FREMDE_RECHNER = ["datenbank.example.invalid", "xdpg-erfunden0123456789ab-a.example.invalid", "dpg-.example.invalid", "127.0.0.1"];

for (const rechner of FREMDE_RECHNER) {
  test(`Lastlauf Render: nennt die Datenbank-Adresse mit ${rechner} keine Datenbank bei Render, sind deren Werte nicht gemessen, und Render erfaehrt den Rechnernamen nicht`, async (t) => {
    const adresse = DATENBANK_BEI_RENDER.replace(new URL(DATENBANK_BEI_RENDER).hostname, rechner);
    const lauf = await laufeMitRender(t, renderMetriken(beiRender(DAUER_S)), { umgebung: { STAGING_DATENBANK_URL: adresse } });
    sindGemessen(lauf, "server", SERVER);
    sindNichtGemessen(lauf, "datenbank");
    endetGruenOhneGeheimnis(lauf);
    assert.ok(!lauf.ausgabe.includes(rechner), "der Rechnername steht in keiner Ausgabe");
    assert.deepEqual([...new Set(lauf.anfragen.flatMap(({ ressourcen }) => ressourcen))], [STAGING_DIENST]);
  });
}
