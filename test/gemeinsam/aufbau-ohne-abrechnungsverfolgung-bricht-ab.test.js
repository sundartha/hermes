import assert from "node:assert/strict";
import { test } from "node:test";

import { config } from "../../src/config.ts";
import { buildApp } from "../../src/app.js";
import { mitAbrechnungsverfolgung } from "../helpers/abrechnungsverfolgung.js";
import { mitTexterzeugung } from "../helpers/texterzeugung.js";
import { kundeKommtVomTestSelbst } from "../helpers/mandant-aufloesen.js";

const ABHAENGIGKEITEN_OHNE_BELANG = [
  "store audit callFinish lifecycle provisioning ttsStore directiveSynth voiceRender messaging",
  "elevenLabsOutbound inboundBridges consultDelivery durableAuditFor",
].flatMap((zeile) => zeile.split(" "));

const leererDienst = new Proxy(function leererDienst() {}, {
  get: (_ziel, name) => (name === "then" ? undefined : leererDienst),
  apply: () => leererDienst,
});

const abhaengigkeitenOhneVerfolgung = () =>
  mitTexterzeugung({
    ...Object.fromEntries(ABHAENGIGKEITEN_OHNE_BELANG.map((name) => [name, leererDienst])),
    config,
    mandantAufloesen: kundeKommtVomTestSelbst,
  });

async function stumm(aufruf) {
  const { log, error, warn } = console;
  Object.assign(console, { log: () => {}, error: () => {}, warn: () => {} });
  try {
    return await aufruf();
  } finally {
    Object.assign(console, { log, error, warn });
  }
}

test("Aufbau der App mit der Abrechnungsverfolgung aus dem Start gelingt", async () => {
  const { app } = await stumm(() => buildApp(mitAbrechnungsverfolgung(abhaengigkeitenOhneVerfolgung())));
  assert.equal(typeof app, "function");
});

test("Aufbau der App ohne Abrechnungsverfolgung bricht ab, statt beim Abschalten nicht auf laufende Abrechnungen zu warten", async () => {
  await assert.rejects(
    stumm(() => buildApp(abhaengigkeitenOhneVerfolgung())),
    "buildApp ohne deps.abrechnungsverfolgung muss beim Aufbau abbrechen, sonst rechnet die App Anrufe über eine Verfolgung ab, auf die das Abschalten nicht wartet",
  );
});
