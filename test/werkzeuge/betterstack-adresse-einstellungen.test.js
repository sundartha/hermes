import assert from "node:assert/strict";
import { test } from "node:test";

import { einstellungenLesen } from "../../tools/deploy-weg/einstellungen.mjs";

const GEHEIMER_PFAD = "geheimer-eingang-q7x9";
const GITHUB = { GITHUB_TOKEN: "t", GITHUB_REPOSITORY: "a/b", GITHUB_RUN_ID: "1" };

function lese(adresse) {
  const meldungen = [];
  const maskiert = [];
  const ausgabe = { melde: (name, felder) => meldungen.push([name, felder]), maskiere: (w) => maskiert.push(...w) };
  const umgebung = { ...GITHUB, BETTER_STACK_ALERT_URL: adresse };
  const werte = einstellungenLesen("hoertest", umgebung, ausgabe);
  return { werte, meldungen, maskiert };
}

const ERLAUBT = [
  `https://in.logs.betterstack.com/${GEHEIMER_PFAD}`,
  `https://uptime.betteruptime.com/${GEHEIMER_PFAD}`,
  `http://127.0.0.1:4711/${GEHEIMER_PFAD}`,
];
const VERWORFEN = [
  `https://vodafone-agent.onrender.com/healthz?${GEHEIMER_PFAD}`,
  `https://evilbetterstack.com/${GEHEIMER_PFAD}`,
  `https://betterstack.com.evil.example/${GEHEIMER_PFAD}`,
  `https://betterstack.com@evil.example/${GEHEIMER_PFAD}`,
  `http://in.logs.betterstack.com/${GEHEIMER_PFAD}`,
];

for (const adresse of ERLAUBT) {
  test(`Better-Stack-Adresse bleibt Eingang: ${adresse.replace(GEHEIMER_PFAD, "…")}`, () => {
    const { werte, meldungen, maskiert } = lese(adresse);
    assert.equal(werte.vorfallUrl, adresse);
    assert.deepEqual(meldungen, []);
    assert.ok(maskiert.includes(adresse));
  });
}

for (const adresse of VERWORFEN) {
  test(`Adresse ausserhalb von Better Stack gilt als fehlend: ${adresse.replace(GEHEIMER_PFAD, "…")}`, () => {
    const { werte, meldungen } = lese(adresse);
    assert.equal(werte.vorfallUrl, null);
    assert.deepEqual(meldungen, [["betterstack_adresse_verworfen", { name: "BETTER_STACK_ALERT_URL" }]]);
  });
}

test("Fehlende Adresse bleibt still fehlend", () => {
  const { werte, meldungen } = lese("");
  assert.equal(werte.vorfallUrl, null);
  assert.deepEqual(meldungen, []);
});
