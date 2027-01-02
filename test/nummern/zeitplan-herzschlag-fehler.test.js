import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { skriptLauf } from "../gemeinsam/skript-lauf.js";

const WURZEL = fileURLToPath(new URL("../../", import.meta.url));
const ZEITGRENZE_MS = 120_000;

const skript = ({ lauf, scheitertAls }) => `
import "./src/process-guards.ts";
import { gemeldeterSchaden } from "./src/utils/lokale-gesundheit.ts";
import { steuereTestUhr } from "./src/utils/zeitquelle.ts";
import { makeMemoryQueue } from "./src/nummern/eingang.ts";
const offenHalten = setInterval(() => {}, ${ZEITGRENZE_MS});
const gescheitert = new Promise((weiter) => process.once("${scheitertAls}", weiter));
const queue = makeMemoryQueue();
steuereTestUhr({ art: "anhalten" });
await queue.plane("aufbewahrung", 5, ${lauf});
steuereTestUhr({ art: "vorstellen", ms: 2 * 60 * 60 * 1000 });
await gescheitert;
console.log("SCHADEN: " + gemeldeterSchaden());
console.log("UEBERFAELLIG: " + JSON.stringify(await queue.ueberfaellige()));
clearInterval(offenHalten);
`;

const SKRIPT_SOFORT = skript({ lauf: '() => { throw new Error("sofort"); }', scheitertAls: "uncaughtException" });
const SKRIPT_ASYNC = skript({ lauf: 'async () => { throw new Error("spaeter"); }', scheitertAls: "unhandledRejection" });

test("Herzschlag-8: ein im memory-Backend sofort werfender Lauf meldet den Prozess wie bisher als beschädigt und setzt keinen Herzschlag", { timeout: ZEITGRENZE_MS }, async () => {
  const ergebnis = await skriptLauf("Prozess mit sofort werfendem Lauf", [process.execPath, "--input-type=module", "-e", SKRIPT_SOFORT], {
    cwd: WURZEL,
  });
  assert.match(ergebnis.stdout, /SCHADEN: fehler/);
  assert.match(ergebnis.stdout, /UEBERFAELLIG: \["aufbewahrung"\]/);
  assert.match(ergebnis.stderr, /\[guard\] uncaughtException/);
});

test("Herzschlag-9: ein im memory-Backend asynchron scheiternder Lauf wird als unbehandelte Ablehnung gemeldet und setzt keinen Herzschlag", { timeout: ZEITGRENZE_MS }, async () => {
  const ergebnis = await skriptLauf("Prozess mit asynchron scheiterndem Lauf", [process.execPath, "--input-type=module", "-e", SKRIPT_ASYNC], {
    cwd: WURZEL,
  });
  assert.match(ergebnis.stdout, /UEBERFAELLIG: \["aufbewahrung"\]/);
  assert.match(ergebnis.stderr, /\[guard\] unhandledRejection: Error: spaeter/);
});
