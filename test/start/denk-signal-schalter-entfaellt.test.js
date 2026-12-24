import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { ROOT } from "../helpers.js";
import { kindUmgebung } from "../gemeinsam/kind-umgebung.mjs";
import { starteHermesAufPglite } from "../pg-helpers.js";

const ZEILE_NACH_DEN_SCHALTERN = "Voice-Webhook:";

function konfigurationMit(wert) {
  const script = [
    'import("./src/config.ts").then(({ config, CONFIG_NAMESPACES, configFatalErrors }) => {',
    "process.stdout.write(JSON.stringify({ fehler: configFatalErrors(), voice: config.voice, liste: CONFIG_NAMESPACES.voice }));",
    "});",
  ].join("\n");
  const env = kindUmgebung({ NODE_ENV: "test", THINKING_SIGNAL_ENABLED: wert });
  return JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", script], { cwd: ROOT, env, encoding: "utf8" }));
}

for (const wert of ["true", "kaputt"]) {
  test(`THINKING_SIGNAL_ENABLED=${wert} startet ohne Konfigurationsfehler, die Konfiguration kennt thinkingSignalEnabled nicht mehr`, () => {
    const ist = konfigurationMit(wert);
    assert.deepEqual(ist.fehler, [], "der alte Schalter ist kein Grund, den Start zu verweigern");
    assert.equal("thinkingSignalEnabled" in ist.voice, false, "config.voice führt den Schalter nicht mehr");
    assert.equal(ist.liste.includes("thinkingSignalEnabled"), false, "die voice-Liste führt den Schalter nicht mehr");
    assert.ok(ist.liste.includes("sttSpeechTimeoutSec"), "die übrige voice-Liste bleibt");
  });
}

test("Start mit THINKING_SIGNAL_ENABLED=true meldet kein Denk-Signal mehr", async (t) => {
  const srv = await starteHermesAufPglite({ env: { THINKING_SIGNAL_ENABLED: "true" } });
  t.after(() => srv.stop());
  await srv.warteBis(t, () => srv.stdout.includes(ZEILE_NACH_DEN_SCHALTERN));
  const treffer = srv.stdout.split("\n").filter((zeile) => zeile.includes("Denk-Signal"));
  assert.deepEqual(treffer, [], "die Startausgabe nennt kein Denk-Signal");
});

test(".env.example führt THINKING_SIGNAL_ENABLED nicht mehr", () => {
  const text = readFileSync(`${ROOT}/.env.example`, "utf8");
  assert.equal(text.includes("THINKING_SIGNAL_ENABLED"), false);
  assert.ok(text.includes("CALLER_SUBSTANCE_MIN_LEN"));
});
