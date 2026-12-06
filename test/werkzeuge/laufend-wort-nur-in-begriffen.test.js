import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { ESLint } from "eslint";

const WURZEL = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const OUTBOUND = existsSync(resolve(WURZEL, "src/elevenlabs/outbound.ts")) ? "src/elevenlabs/outbound.ts" : "src/elevenlabs/outbound.js";
const REGEL = "hermes/wort-nur-in";
const VORSPANN = "zustand-aktiv:";
const eslint = new ESLint({ cwd: WURZEL, ruleFilter: ({ ruleId }) => ruleId === REGEL });
const AUSSERHALB_JS = [
  "src/web-auth.js",
  "src/store.js",
  "src/store/state-ops.js",
  OUTBOUND,
  "src/telephony/call-finish.js",
];
const AUSSERHALB_TS = [
  "src/billing/activation.ts",
  "src/routes/api-calls.ts",
  "src/store/anruf-ende.ts",
  "src/telephony/anruf-abschluss.ts",
];
const BEGRIFF_OHNE_ERLAUBNIS = "src/begriffe/rueckfrage.ts";
const AUSSERHALB = [...AUSSERHALB_JS, ...AUSSERHALB_TS, BEGRIFF_OHNE_ERLAUBNIS];
const ERLAUBT = [
  "src/begriffe/anruf-zustand.ts",
  "src/begriffe/mandant.ts",
  "src/begriffe/nummern.ts",
  "src/billing/webhook.ts",
];

const aktivMeldungen = (ergebnis) =>
  ergebnis.messages.filter((meldung) => meldung.ruleId === REGEL && meldung.message.startsWith(VORSPANN));

async function meldungen(datei, quelltext) {
  const [ergebnis] = await eslint.lintText(quelltext, { filePath: resolve(WURZEL, datei) });
  assert.deepEqual(ergebnis.messages.filter((meldung) => meldung.fatal), []);
  return aktivMeldungen(ergebnis);
}

async function istRot(quelltext, dateien = AUSSERHALB) {
  for (const datei of dateien) {
    const gefunden = await meldungen(datei, quelltext);
    assert.equal(gefunden.length, 1, `${datei}: ${quelltext}`);
    assert.match(gefunden[0].message, /^zustand-aktiv: .*ANRUF_AKTIV aus src\/begriffe\/anruf-zustand\.ts/);
  }
}

async function istGruen(quelltext, dateien = AUSSERHALB) {
  for (const datei of dateien) assert.deepEqual(await meldungen(datei, quelltext), [], `${datei}: ${quelltext}`);
}

test("zustand-aktiv: der Wert in doppelten Anfuehrungszeichen ist rot", async () => {
  await istRot('export const a = (call) => call.status === "active";\n');
});

test("zustand-aktiv: der Wert in einfachen Anfuehrungszeichen ist rot", async () => {
  await istRot("export const a = (call) => call.status === 'active';\n");
});

test("zustand-aktiv: der Wert als Vorlagentext ohne Einsetzung ist rot", async () => {
  await istRot("export const a = (setze) => setze(`active`);\n");
});

test("zustand-aktiv: der Wert eines Objektfelds ist rot", async () => {
  await istRot('export const a = { status: "active" };\n');
});

test("zustand-aktiv: der Wert als berechneter Schluessel oder Zugriff in Klammern ist rot", async () => {
  await istRot('export const a = { ["active"]: 1 };\n');
  await istRot('export const a = (stand) => stand["active"];\n');
});

test("zustand-aktiv: der Wert als Typ ist rot", async () => {
  await istRot('export type Stand = "active" | "completed";\n', AUSSERHALB_TS);
});

test("zustand-aktiv: Bezeichner und Eigenschaftsnamen zaehlen nicht", async () => {
  await istGruen("export const active = 1;\n");
  await istGruen("export const a = (stand) => stand.active;\n");
  await istGruen("export const a = { active: 1 };\n");
  await istGruen('export const a = { "active": 1 };\n');
  await istGruen('export const a = ({ "active": wert }) => wert;\n');
  await istGruen('export class Stand { "active" = 1; }\n');
});

test("zustand-aktiv: andere Zeichenketten, die das Wort nur enthalten, zaehlen nicht", async () => {
  await istGruen('export const a = ["inactive", "activeCalls", "Active", " active"];\n');
  await istGruen("export const a = \"SELECT 1 FROM call WHERE status = 'active'\";\n");
  await istGruen("export const a = (praefix) => `${praefix}active`;\n");
  await istGruen("export const a = /active/;\n");
});

test("zustand-aktiv: die drei Begriffsdateien und der Stripe-Webhook duerfen den Wert nennen", async () => {
  await istGruen('export const a = "active";\n', ERLAUBT);
});

test("zustand-aktiv: src nennt den Wert nur in den erlaubten Dateien", async () => {
  const ergebnisse = await eslint.lintFiles(["src/**/*.{js,ts}"]);
  const treffer = ergebnisse.flatMap((ergebnis) =>
    aktivMeldungen(ergebnis).map((meldung) => `${ergebnis.filePath}:${meldung.line}`),
  );
  assert.deepEqual(treffer, []);
});
