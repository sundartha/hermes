import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { describe, test } from "node:test";

import { STAGING_ADRESSE } from "../../scripts/last/ziel.mjs";
import { fahreEchtenLastlaufSchritt } from "./lasttest-lauf-welt.js";
import { fasseZusammen, VOLL } from "./lasttest-zusammenfassung-welt.js";
import { PRODUKTION_DATENBANK_ID, PRODUKTION_HEALTHZ, produktionsDatenbank, produktionsDienst, STAGING_INZWISCHEN } from "./produktion-soll.js";
import { DATENBANK_ID, RENDER_GEHEIM } from "./render-metriken.js";
import { STAGING_STAND } from "./staging-soll.js";
import { COMMIT, METRIK_ADRESSE } from "./staging-zugaenge.js";

const ANDERER_COMMIT = "fedcba9876543210fedcba9876543210fedcba98";
const ANDERER_DATENBANK_PLAN = "basic-256mb";
const ZUGLEICH = Object.freeze({ concurrency: 4 });
const NICHT_LESBAR = /^nicht lesbar\W+\w+/;
const kurzform = (commit) => commit.slice(0, 7);
const GLEICH = Object.freeze({ serverPlan: STAGING_STAND.serverPlan, instanzen: "1", datenbankPlan: STAGING_STAND.datenbankPlan, commit: kurzform(COMMIT) });
const ALLE_ANGABEN = Object.keys(GLEICH);

async function miss(t, arten, beiRender = {}) {
  const lauf = await fahreEchtenLastlaufSchritt(t, "kurz", { beiRender });
  assert.equal(lauf.status, 0, lauf.ausgabe);
  const gemessen = JSON.parse(readFileSync(lauf.ergebnisDatei, "utf8"));
  return Object.fromEntries(arten.map((art) => [art, { hochgeladen: { [basename(lauf.ergebnisDatei)]: JSON.stringify({ ...gemessen, art }) } }]));
}

const zeigt = (zelle, wert) => assert.ok(zelle === wert || (wert === kurzform(COMMIT) && zelle === COMMIT), `erwartet ist „${wert}“, da steht „${zelle}“`);

function pruefeSpalte(umgebungen, spalte, erwartet) {
  for (const [angabe, wert] of Object.entries(erwartet)) {
    const zelle = umgebungen[angabe][spalte];
    if (wert instanceof RegExp) assert.match(zelle, wert, `${angabe}, ${spalte}`);
    else zeigt(zelle, wert);
  }
}

function pruefeHervorgehoben(umgebungen, erwartet) {
  for (const angabe of ALLE_ANGABEN) {
    const { fett, wort, staging, produktion } = umgebungen[angabe];
    const soll = erwartet.includes(angabe);
    assert.deepEqual({ fett, wort }, { fett: soll, wort: soll }, `${angabe}: Staging „${staging}“, Produktion „${produktion}“ ist ${soll ? "fett und mit einem Wort" : "nicht"} hervorgehoben`);
  }
}

for (const [was, arten] of [["nacht", ["kurz", "last"]], ["voll", VOLL], ["spitze", ["kurz", "spitze"]], ["kurz", ["kurz"]]]) {
  test(`Lasttest: nach einem Start mit ${was} stehen über der Tabelle der Arten Server-Plan, Instanzen, Datenbank-Plan und Commit von Staging und Produktion nebeneinander, und nur der andere Datenbank-Plan ist hervorgehoben`, async (t) => {
    const produktion = { datenbanken: [produktionsDatenbank({ plan: ANDERER_DATENBANK_PLAN })] };
    const seite = await fasseZusammen(was, { ergebnisse: await miss(t, arten), produktion });
    const umgebungen = seite.umgebungen();
    pruefeSpalte(umgebungen, "staging", GLEICH);
    pruefeSpalte(umgebungen, "produktion", { ...GLEICH, datenbankPlan: ANDERER_DATENBANK_PLAN });
    pruefeHervorgehoben(umgebungen, ["datenbankPlan"]);
    assert.deepEqual(seite.arten, arten);
  });
}

for (const [fall, produktion, hervorgehoben] of [
  ["läuft die Produktion wie Staging, ist keine Zeile", {}, []],
  ["läuft die Produktion mit einem anderen Commit, ist nur der Commit", { healthz: { status: 200, koerper: { ok: true, commit: ANDERER_COMMIT } } }, ["commit"]],
  ["hat der Server der Produktion einen anderen Plan, ist nur der Server-Plan", { dienst: { status: 200, koerper: produktionsDienst({ plan: "0.1c-512mb" }) } }, ["serverPlan"]],
  ["läuft die Produktion mit drei Instanzen, sind nur die Instanzen", { dienst: { status: 200, koerper: produktionsDienst({ numInstances: 3 }) } }, ["instanzen"]],
]) {
  test(`Lasttest: ${fall} im Vergleich der Umgebungen hervorgehoben`, async (t) => {
    const seite = await fasseZusammen("kurz", { ergebnisse: await miss(t, ["kurz"]), produktion });
    pruefeHervorgehoben(seite.umgebungen(), hervorgehoben);
  });
}

test("Lasttest: der Vergleich zeigt Staging, wie es bei der Messung war, auch wenn Render inzwischen anderes meldet, und nennt die zweite Instanz bei grenzen", async (t) => {
  const [eine, zwei] = await Promise.all([miss(t, VOLL.filter((art) => art !== "grenzen")), miss(t, ["grenzen"], { details: { numInstances: 2 } })]);
  const seite = await fasseZusammen("voll", { ergebnisse: { ...eine, ...zwei } });
  const umgebungen = seite.umgebungen();
  const { instanzen, ...uebrige } = GLEICH;
  pruefeSpalte(umgebungen, "staging", uebrige);
  assert.match(umgebungen.instanzen.staging, /^1\b(?=.*\b2\b)(?=.*\bgrenzen\b)/, "beide Zahlen stehen da, die zweite mit grenzen");
  assert.doesNotMatch(umgebungen.instanzen.staging, /\b(kurz|last|spitze|stress|dauer|ausfall)\b/, "nur die abweichende Art ist genannt");
  assert.equal(umgebungen.instanzen.produktion, instanzen);
  pruefeHervorgehoben(umgebungen, ["instanzen"]);
  for (const wert of [STAGING_INZWISCHEN.plan, STAGING_INZWISCHEN.datenbankPlan]) assert.ok(!seite.text.includes(wert), `${wert} galt bei der Messung nicht`);
});

const stoerungen = (feld, was) => [
  [`antwortet Render nicht auf die Frage nach ${was}`, { [feld]: "keine Antwort" }, NICHT_LESBAR],
  ...[401, 404, 500].map((status) => [`antwortet Render auf die Frage nach ${was} mit ${status}`, { [feld]: { status, koerper: { message: `${PRODUKTION_DATENBANK_ID} failed` } } }, new RegExp(`^nicht lesbar.*\\b${status}\\b`)]),
];
const mitDienst = (details) => ({ dienst: { status: 200, koerper: produktionsDienst(details) } });
const HEALTHZ_GRUND = /^nicht lesbar\W+(?!.*\b\d{3}\b).*\w+/;

const PRODUKTION_UNLESBAR = [
  ...stoerungen("dienst", "dem Server").map((fall) => [...fall, ["serverPlan", "instanzen"]]),
  ...stoerungen("datenbank", "der Datenbank").map((fall) => [...fall, ["datenbankPlan"]]),
  ["nennt Render keinen Plan des Servers", mitDienst({ plan: undefined }), NICHT_LESBAR, ["serverPlan"]],
  ["nennt Render keine Zahl der Instanzen", mitDienst({ numInstances: undefined }), NICHT_LESBAR, ["instanzen"]],
  ["nennt Render keinen Plan der Datenbank", { datenbanken: [produktionsDatenbank({ plan: undefined })] }, NICHT_LESBAR, ["datenbankPlan"]],
  ["kennt Render keine Datenbank hermes-db", { datenbanken: [] }, NICHT_LESBAR, ["datenbankPlan"]],
  ["kennt Render zwei Datenbanken hermes-db", { datenbanken: [produktionsDatenbank(), produktionsDatenbank({ id: "dpg-zweite-a" })] }, NICHT_LESBAR, ["datenbankPlan"]],
  ["antwortet /healthz der Produktion nicht", { healthz: "keine Antwort" }, HEALTHZ_GRUND, ["commit"]],
  ["antwortet /healthz der Produktion mit 503", { healthz: { status: 503, koerper: { ok: false, commit: ANDERER_COMMIT } } }, HEALTHZ_GRUND, ["commit"]],
  ["nennt /healthz der Produktion keinen Commit", { healthz: { status: 200, koerper: { ok: true } } }, HEALTHZ_GRUND, ["commit"]],
];

function pruefeUnlesbar(seite, { spalte, angaben, muster }) {
  const umgebungen = seite.umgebungen();
  const andere = spalte === "staging" ? "produktion" : "staging";
  pruefeSpalte(umgebungen, andere, GLEICH);
  pruefeSpalte(umgebungen, spalte, { ...GLEICH, ...Object.fromEntries(angaben.map((angabe) => [angabe, muster])) });
  pruefeHervorgehoben(umgebungen, []);
  assert.match(seite.zeile("kurz").urteil, /^grün/);
}

describe("Lasttest: lässt sich eine Angabe der Produktion nicht lesen, steht nur in ihrer Zelle „nicht lesbar“ mit Grund, und alles andere erscheint wie sonst", ZUGLEICH, () => {
  for (const [fall, produktion, muster, angaben] of PRODUKTION_UNLESBAR) {
    test(fall, async (t) => {
      const seite = await fasseZusammen("kurz", { ergebnisse: await miss(t, ["kurz"]), produktion });
      pruefeUnlesbar(seite, { spalte: "produktion", angaben, muster });
      assert.ok(!seite.veroeffentlicht.includes(PRODUKTION_DATENBANK_ID), "die Kennung der Datenbank steht weder auf der Seite noch im Protokoll");
    });
  }

  test("fehlt der Schlüssel für Render", async (t) => {
    const seite = await fasseZusammen("kurz", { ergebnisse: await miss(t, ["kurz"]), renderSchluessel: "" });
    pruefeUnlesbar(seite, { spalte: "produktion", angaben: ["serverPlan", "instanzen", "datenbankPlan"], muster: NICHT_LESBAR });
  });
});

describe("Lasttest: konnte der Job einer Art eine Angabe von Staging nicht lesen, steht nur in ihrer Zelle „nicht lesbar“ mit Grund", ZUGLEICH, () => {
  for (const [fall, beiRender, angaben] of [
    ["der Plan der Datenbank", { datenbank: { status: 500, koerper: { message: "failed" } } }, ["datenbankPlan"]],
    ["Plan und Instanzen des Servers", { dienst: { serviceDetails: { url: STAGING_ADRESSE } } }, ["serverPlan", "instanzen"]],
  ]) {
    test(fall, async (t) => {
      const seite = await fasseZusammen("kurz", { ergebnisse: await miss(t, ["kurz"], beiRender) });
      pruefeUnlesbar(seite, { spalte: "staging", angaben, muster: NICHT_LESBAR });
    });
  }
});

for (const [unlesbar, gelesen] of [["kurz", "last"], ["last", "kurz"]]) {
  test(`Lasttest: konnte nur ${unlesbar} den Datenbank-Plan von Staging nicht lesen, steht der bei ${gelesen} gelesene Plan da und dahinter „nicht lesbar“ mit ${unlesbar}`, async (t) => {
    const [ohnePlan, mitPlan] = await Promise.all([miss(t, [unlesbar], { datenbank: { status: 500, koerper: { message: "failed" } } }), miss(t, [gelesen])]);
    const umgebungen = (await fasseZusammen("nacht", { ergebnisse: { ...ohnePlan, ...mitPlan } })).umgebungen();
    const { datenbankPlan, ...uebrige } = GLEICH;
    pruefeSpalte(umgebungen, "staging", uebrige);
    const zelle = umgebungen.datenbankPlan.staging;
    assert.ok(zelle.startsWith(datenbankPlan), `der gelesene Plan steht vorn: ${zelle}`);
    assert.match(zelle.slice(datenbankPlan.length), new RegExp(`nicht lesbar.*\\b${unlesbar}\\b`));
    assert.doesNotMatch(zelle, new RegExp(`\\b${gelesen}\\b`), "nur die Art ohne lesbaren Plan ist genannt");
    pruefeHervorgehoben(umgebungen, []);
  });
}

for (const [fall, ergebnisse] of [
  ["kein Ergebnis abgelegt", {}],
  ["vor der Messung abgebrochen", { kurz: { abbruch: "Staging-Lastlauf abgebrochen: autodeploy_an: Auto-Deploy abschalten" } }],
]) {
  test(`Lasttest: hat die Reihe ${fall}, steht bei Staging überall „nicht gemessen“ und die Produktion trotzdem da`, async () => {
    const seite = await fasseZusammen("nacht", { ergebnisse, ausgaenge: { kurz: "failure" } });
    const umgebungen = seite.umgebungen();
    pruefeSpalte(umgebungen, "staging", Object.fromEntries(ALLE_ANGABEN.map((angabe) => [angabe, "nicht gemessen"])));
    pruefeSpalte(umgebungen, "produktion", GLEICH);
    pruefeHervorgehoben(umgebungen, []);
  });
}

test("Lasttest: für den Vergleich wird die Produktion nur gelesen, ihr Server bekommt genau eine Anfrage an /healthz, und weder Schlüssel noch Datenbank-Kennung werden öffentlich", async (t) => {
  const seite = await fasseZusammen("nacht", { ergebnisse: await miss(t, ["kurz", "last"]) });
  const [beiRender, uebrige] = [true, false].map((soll) => seite.anfragen.filter((anfrage) => anfrage.includes(" https://api.render.com/") === soll));
  assert.ok(beiRender.some((anfrage) => anfrage.includes("/v1/postgres")), `Render wird nach der Datenbank gefragt: ${seite.anfragen.join(", ")}`);
  assert.deepEqual(beiRender.filter((anfrage) => !anfrage.startsWith("GET ")), []);
  assert.deepEqual(uebrige.filter((anfrage) => !["https://api.github.com/", `${METRIK_ADRESSE}/`].some((lesbar) => anfrage.startsWith(`GET ${lesbar}`))), [`GET ${PRODUKTION_HEALTHZ}`]);
  for (const geheim of [...RENDER_GEHEIM, DATENBANK_ID, PRODUKTION_DATENBANK_ID]) assert.ok(!seite.veroeffentlicht.includes(geheim), `${geheim} steht auf der Seite oder im Protokoll`);
});
