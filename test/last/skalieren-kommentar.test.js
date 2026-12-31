import assert from "node:assert/strict";
import { test } from "node:test";

import { fahreAblauf, ladeLasttest, reiheNachts, VON_HAND } from "../helpers/lasttest-reihe.js";
import { ohneAuszeichnung } from "./lasttest-zusammenfassung-welt.js";
import { RENDER_GEHEIM } from "./render-metriken.js";
import { KOMMENTAR_JOB, kommentiere } from "./skalieren-kommentar-welt.js";
import { BLEIBT_BEI_ZWEI } from "./skalieren-render.js";
import { laufeBisZumErgebnis } from "./skalieren-welt.js";
import { ZUGAENGE } from "./staging-zugaenge.js";

const ISSUE = 10370;
const GEHEIM = [...RENDER_GEHEIM, ZUGAENGE.STAGING_STATUS_TOKEN, ZUGAENGE.STAGING_ERSATZ_ZUGANG, ZUGAENGE.STAGING_DATENBANK_URL, ZUGAENGE.STAGING_METRIK_TOKEN];
const ABBRUCH = "Staging-Lastlauf abgebrochen: umstellen_gescheitert: Schritt „automatisches Skalieren einschalten“ bei Render: HTTP 402";

function einKommentar({ kommentare, ausgabe }) {
  assert.deepEqual(kommentare.map(({ issue }) => issue), [ISSUE], `genau ein Kommentar an #${ISSUE}, Protokoll: ${ausgabe}`);
  return kommentare[0].text;
}

function berichtAuf(seite) {
  const [, abschnitt] = /^## Skalieren\n([\s\S]*?)(?=^## |$(?![\s\S]))/m.exec(seite) ?? assert.fail(`die Seite hat einen Abschnitt „Skalieren“, war:\n${seite}`);
  return abschnitt.trim();
}

for (const [fall, optionen, ausgang, urteil] of [
  ["grünen", {}, "success", /Urteil: grün/],
  ["roten", { server: BLEIBT_BEI_ZWEI }, "failure", /Urteil: rot \(Staging ist nicht gewachsen\)/],
]) {
  test(`Lasttest skalieren: nach einem ${fall} Lauf steht der Bericht von der Seite des Laufs genau einmal und ohne Zugangsdaten als Kommentar an #10370`, async (t) => {
    const { seite, artefakt } = await laufeBisZumErgebnis(t, optionen);
    t.mock.restoreAll();
    const text = einKommentar(await kommentiere({ artefakt, ausgang }));
    assert.match(text, urteil);
    assert.ok(text.includes(berichtAuf(seite)), `der Kommentar enthält den Bericht der Seite:\n${berichtAuf(seite)}\n\nwar:\n${text}`);
    assert.deepEqual(GEHEIM.filter((wert) => text.includes(wert)), [], "Zugangsdaten im Kommentar");
  });
}

for (const [fall, ausgang, artefakt, grund] of [
  ["bricht der Lauf vor der Last ab", "failure", { "ergebnis.json": JSON.stringify({ art: "skalieren", abbruch: ABBRUCH }) }, ABBRUCH],
  ["endet der Lauf an seiner Frist", "cancelled", { "ergebnis.json": JSON.stringify({ art: "skalieren", abbruch: "Der Lauf wurde ohne Ergebnis beendet" }) }, "Der Lauf wurde ohne Ergebnis beendet"],
  ["scheitert der Job, bevor es ein Ergebnis gibt", "failure", undefined, "kein Ergebnis"],
]) {
  test(`Lasttest skalieren: ${fall}, nennt genau ein Kommentar an #10370 den Abbruch und seinen Grund`, async () => {
    const text = ohneAuszeichnung(einKommentar(await kommentiere({ artefakt, ausgang })));
    assert.match(text, /abgebrochen/i);
    assert.ok(text.includes(grund), `der Kommentar nennt „${grund}“, war: ${text}`);
  });
}

test("Lasttest skalieren: nimmt GitHub den Kommentar nicht an, ist der Job rot und nennt den Status", async () => {
  const { kommentare, rot, ausgabe } = await kommentiere({ artefakt: { "ergebnis.json": JSON.stringify({ art: "skalieren", abbruch: ABBRUCH }) }, ausgang: "failure", github: "gestört" });
  assert.deepEqual(kommentare, []);
  assert.equal(rot, true, "ohne Kommentar fehlt das Ergebnis am Issue, das muss auffallen");
  assert.match(ausgabe, /HTTP 500/);
});

test("Lasttest skalieren: bricht jemand den Lauf mitten in skalieren von Hand ab, wird trotzdem kommentiert", async () => {
  const { jobs } = await fahreAblauf(VON_HAND("skalieren"), { vonHandAbgebrochenBei: "skalieren" });
  assert.ok(jobs.includes(KOMMENTAR_JOB), `gelaufen sind: ${jobs.join(", ")}`);
});

for (const [fall, leseStart, optionen] of [
  ["kurz rot ist", () => VON_HAND("skalieren"), { ausgaenge: { kurz: "failure" } }],
  ["jemand schon kurz abbricht", () => VON_HAND("skalieren"), { vonHandAbgebrochenBei: "kurz" }],
  ["die Reihe voll läuft", () => VON_HAND("voll"), {}],
  ["nur grenzen läuft", () => VON_HAND("grenzen"), {}],
  ["der Vergleich läuft", () => VON_HAND("vergleich"), {}],
  ["die Reihe nachts von selbst läuft", async () => (await reiheNachts()).lage, {}],
]) {
  test(`Lasttest: wenn ${fall}, startet skalieren nicht, und es entsteht kein Kommentar`, async () => {
    assert.ok(ladeLasttest().jobs[KOMMENTAR_JOB], `der Ablauf „Lasttest“ hat einen Job ${KOMMENTAR_JOB}`);
    const { jobs } = await fahreAblauf(await leseStart(), optionen);
    assert.deepEqual(jobs.filter((name) => ["skalieren", KOMMENTAR_JOB].includes(name)), []);
  });
}
