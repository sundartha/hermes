import assert from "node:assert/strict";
import { test } from "node:test";

import { mitKurzerFrist } from "../gemeinsam/kurze-antwortfrist.mjs";
import { starteHermesImTestprozess } from "./server-mit-testdatenbank.js";

const ZEITGRENZE = { timeout: 120_000 };
const HTTP_OK = 200;
const RUNDEN_FUER_EINEN_ABBRUCH = 20;

const laufendesHermes = await starteHermesImTestprozess({ alarmPostfach: "" });

const naechsteRunde = () => new Promise((fertig) => setImmediate(fertig));

test("Abrechnungs-Gerüst: antwortet Hermes erst, nachdem jede eigene Frist abgelaufen wäre, bekommt der Test die Antwort", ZEITGRENZE, async (t) => {
  const { anfrage } = laufendesHermes();
  const bisher = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url, optionen) => {
    for (let runde = 0; runde < RUNDEN_FUER_EINEN_ABBRUCH; runde += 1) await naechsteRunde();
    return bisher(url, optionen);
  });
  await mitKurzerFrist(async () => {
    const ergebnis = await anfrage("/healthz").then(({ status }) => status, (fehler) => `keine Antwort bekommen: ${fehler.message}`);
    assert.equal(ergebnis, HTTP_OK);
  });
});
