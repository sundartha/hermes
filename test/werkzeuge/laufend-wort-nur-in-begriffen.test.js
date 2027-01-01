import assert from "node:assert/strict";
import { test } from "node:test";

import { regelMeldungen } from "../helpers/eslint-regel.js";

const meldungen = regelMeldungen("hermes/wort-nur-in", "zustand-aktiv");
const AUSSERHALB_JS = [
  "src/store/eingang.js",
  "src/store/state-ops.js",
  "src/anrufe/call-finish.js",
];
const AUSSERHALB_TS = [
  "src/elevenlabs/gespraech-beenden.ts",
  "src/elevenlabs/gespraech-abrufen.ts",
  "src/kundenkonto/web-auth.ts",
  "src/billing/activation.ts",
  "src/anrufe/routen/api-calls.ts",
  "src/store/anruf-ende.ts",
  "src/anrufe/anruf-abschluss.ts",
];
const BEGRIFF_OHNE_ERLAUBNIS = "src/begriffe/rueckfrage.ts";
const AUSSERHALB = [...AUSSERHALB_JS, ...AUSSERHALB_TS, BEGRIFF_OHNE_ERLAUBNIS];
const ERLAUBT = [
  "src/begriffe/anruf-zustand.ts",
  "src/begriffe/mandant.ts",
  "src/begriffe/nummern.ts",
  "src/billing/webhook.ts",
];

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
