import assert from "node:assert/strict";
import { test } from "node:test";

import { artJobs, ladeLasttest, reiheNachts, spieltEin, VON_HAND } from "../helpers/lasttest-reihe.js";
import { fasseZusammen } from "./lasttest-zusammenfassung-welt.js";
import { DATENBANK_BEI_RENDER, KEINE_ANTWORT, LAST, NORMAL, OHNE_JSON, pruefeOhneWerte, starteRender, VERTEILER_EINER_ANDEREN_DATENBANK } from "./modus-welt.js";
import { fahreJob } from "./reihe-modus-welt.js";

const VERTEILER = "scripts/last/verteiler.mjs";
const HTTP_SERVERFEHLER = [500, {}];
const WERT_AM_DIENST = /^GET \/services\/[\w-]+\/env-vars\//;

const prueftVerteiler = ({ run }) => run.includes(VERTEILER);

async function fahreKurz(render, start = VON_HAND("skalieren")) {
  const { job } = artJobs(ladeLasttest()).find(({ art }) => art === "kurz");
  const gestartet = [];
  const ergebnis = await fahreJob(render, job, { start, wirklich: [VERTEILER], vorSchritt: (schritt) => gestartet.push(schritt) });
  return { ...ergebnis, gestartet };
}

async function pruefeEndeVorDemUmstellen(render, grund) {
  const { faerbtRot, gestartet, artefakt, ausgabe } = await fahreKurz(render);
  assert.equal(faerbtRot, true, `kurz endet rot, Protokoll: ${ausgabe}`);
  assert.deepEqual([...render.aenderungen(), ...render.auftraege()], [], "Render bekommt keine ändernde Anfrage");
  assert.deepEqual(gestartet.filter(spieltEin), [], "hermes_last wird nicht neu gebaut");
  assert.ok(artefakt["ergebnis.json"], "das Ergebnis von kurz liegt als Artefakt am Lauf");
  const seite = await fasseZusammen("skalieren", { ergebnisse: { kurz: { hochgeladen: artefakt } }, ausgaenge: { kurz: "failure" } });
  assert.match(seite.zeile("kurz").urteil, /^abgebrochen/);
  for (const teil of grund) assert.match(seite.text, teil, "die Zusammenfassung nennt den Grund");
  pruefeOhneWerte(ausgabe + artefakt["ergebnis.json"]);
}

const OHNE_VERTEILERADRESSE = Object.fromEntries(Object.entries(NORMAL.werte).filter(([name]) => name !== "DATABASE_POOLER_URL"));
const mitWerten = (werte) => ({ start: { ...NORMAL, werte } });
const ABHILFE = [/Verbindungsverteiler einschalten/, /docs\/RUNBOOK-LAB-LIVE\.md/];

for (const [fall, lage, teil] of [
  ["ist der Verbindungsverteiler an der Staging-Datenbank aus", { connectionPool: "none" }, /connectionPool/],
  ["fehlt DATABASE_POOLER_URL am Dienst", mitWerten(OHNE_VERTEILERADRESSE), /DATABASE_POOLER_URL/],
  ["ist DATABASE_POOLER_URL am Dienst leer", mitWerten({ ...NORMAL.werte, DATABASE_POOLER_URL: "" }), /DATABASE_POOLER_URL/],
  ["nennt DATABASE_POOLER_URL eine andere Datenbank als DATABASE_URL", mitWerten({ ...NORMAL.werte, DATABASE_POOLER_URL: VERTEILER_EINER_ANDEREN_DATENBANK }), /DATABASE_POOLER_URL/],
]) {
  test(`Lasttest skalieren: ${fall}, endet kurz rot, bevor etwas umgestellt ist, und die Zusammenfassung nennt Grund und Abhilfe`, async (t) => {
    await pruefeEndeVorDemUmstellen(await starteRender(t, lage), [teil, ...ABHILFE]);
  });
}

for (const [fall, betroffen, antwort] of [
  ["die Datenbank mit HTTP 500", (anfrage) => anfrage === DATENBANK_BEI_RENDER, HTTP_SERVERFEHLER],
  ["die Datenbank gar nicht", (anfrage) => anfrage === DATENBANK_BEI_RENDER, KEINE_ANTWORT],
  ["die Datenbank ohne JSON", (anfrage) => anfrage === DATENBANK_BEI_RENDER, OHNE_JSON],
  ["die Werte am Dienst mit HTTP 500", (anfrage) => WERT_AM_DIENST.test(anfrage), HTTP_SERVERFEHLER],
]) {
  test(`Lasttest skalieren: beantwortet Render die Frage nach dem Verteiler nicht lesbar, hier ${fall}, endet kurz rot, bevor etwas umgestellt ist`, async (t) => {
    const render = await starteRender(t, { stoerung: (anfrage) => (betroffen(anfrage) ? antwort : undefined) });
    await pruefeEndeVorDemUmstellen(render, [/render_nicht_lesbar/]);
  });
}

test("Lasttest skalieren: ist der Verbindungsverteiler eingeschaltet, prüft kurz ihn vor dem Aufbau von hermes_last und fährt danach seine Last", async (t) => {
  const { faerbtRot, gestartet, beimLastlauf, ausgabe } = await fahreKurz(await starteRender(t));
  assert.equal(faerbtRot, false, ausgabe);
  assert.deepEqual(gestartet.slice(0, 2).map(({ run }) => run.trim()), [`node ${VERTEILER}`, "node scripts/last/bestand-einspielen.mjs"]);
  assert.deepEqual(beimLastlauf, LAST, "so steht Staging bei Render, wenn die Last beginnt");
});

for (const [reihe, leseStart] of [
  ["nacht", () => VON_HAND("nacht")],
  ["voll", () => VON_HAND("voll")],
  ["kurz", () => VON_HAND("kurz")],
  ["grenzen", () => VON_HAND("grenzen")],
  ["nachts von selbst", async () => (await reiheNachts()).lage],
]) {
  test(`Lasttest: ohne Verbindungsverteiler startet die Reihe ${reihe} wie bisher`, async (t) => {
    const { faerbtRot, gestartet, beimLastlauf, ausgabe } = await fahreKurz(await starteRender(t, { connectionPool: "none" }), await leseStart());
    assert.equal(faerbtRot, false, ausgabe);
    assert.ok(!gestartet.some(prueftVerteiler), "nur skalieren braucht den Verteiler");
    assert.deepEqual(beimLastlauf, LAST);
  });
}
