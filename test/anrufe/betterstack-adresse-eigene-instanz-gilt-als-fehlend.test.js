import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

const FRIST = { timeout: 30_000 };
const GEHEIMER_PFAD = "geheimer-eingang-q7x9";
const SKRIPT =
  "import { config } from './src/config.ts'; console.log('ADRESSE=' + JSON.stringify(config.billing.betterstackAlertUrl));";

function lade(adresse) {
  const lauf = spawnSync(process.execPath, ["--input-type=module", "-e", SKRIPT], {
    env: { ...process.env, BETTERSTACK_ALERT_URL: adresse },
    encoding: "utf8",
  });
  const treffer = /ADRESSE=(".*")/.exec(lauf.stdout);
  return { adresse: JSON.parse(treffer[1]), ausgabe: `${lauf.stdout}${lauf.stderr}` };
}

const ERLAUBT = [
  `https://in.logs.betterstack.com/${GEHEIMER_PFAD}`,
  `https://betterstack.com/${GEHEIMER_PFAD}`,
  `https://uptime.betteruptime.com/api/v1/incoming-webhook/${GEHEIMER_PFAD}`,
  `http://127.0.0.1:4711/${GEHEIMER_PFAD}`,
  "http://127.0.0.1:4711",
];

const VERWORFEN = [
  `https://vodafone-agent.onrender.com/healthz?${GEHEIMER_PFAD}`,
  `https://evilbetterstack.com/${GEHEIMER_PFAD}`,
  `https://betterstack.com.evil.example/${GEHEIMER_PFAD}`,
  `https://betterstack.com@evil.example/${GEHEIMER_PFAD}`,
  `http://in.logs.betterstack.com/${GEHEIMER_PFAD}`,
  `http://localhost:4711/${GEHEIMER_PFAD}`,
  `http://127.0.0.1.evil.example/${GEHEIMER_PFAD}`,
  `http://127.0.0.1:4711.evil.example/${GEHEIMER_PFAD}`,
  `https://fremd.example/?ziel=http://127.0.0.1:4711/${GEHEIMER_PFAD}`,
  "kein-url",
];

for (const eingabe of ERLAUBT) {
  test(`Adresse von Better Stack oder Loopback bleibt: ${eingabe.replace(GEHEIMER_PFAD, "…")}`, FRIST, () => {
    const { adresse, ausgabe } = lade(eingabe);
    assert.equal(adresse, eingabe);
    assert.doesNotMatch(ausgabe, /zeigt nicht auf Better Stack/);
  });
}

for (const eingabe of VERWORFEN) {
  test(`Adresse ausserhalb von Better Stack gilt als fehlend: ${eingabe.replace(GEHEIMER_PFAD, "…")}`, FRIST, () => {
    const { adresse, ausgabe } = lade(eingabe);
    assert.equal(adresse, "");
    assert.match(ausgabe, /BETTERSTACK_ALERT_URL zeigt nicht auf Better Stack/);
    assert.match(ausgabe, /und gilt als fehlend/);
    assert.equal(ausgabe.includes(GEHEIMER_PFAD), false);
  });
}

test("Leere Adresse bleibt leer ohne Verwerfungszeile", FRIST, () => {
  const { adresse, ausgabe } = lade("");
  assert.equal(adresse, "");
  assert.doesNotMatch(ausgabe, /zeigt nicht auf Better Stack/);
});
