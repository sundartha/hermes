import { test } from "node:test";
import assert from "node:assert/strict";
import { seedState, seedCall } from "../helpers.js";
import { oeffneFassadeAufPglite } from "../pg-helpers.js";
import { saeeBestand } from "../gemeinsam/pglite-bestand.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";

const OWNER = "Jonas Beispiel";
const FIRST = "Antonio soll den Fahrzeugschein zur Inspektion mitbringen.";
const REPHRASED = "Die Werkstatt bittet Antonio, den Fahrzeugschein zur Inspektion mitzubringen.";

let store, claude, LOCALES, SUPPORTED_LANGUAGES;
let callSeq = 0;

const calls = [];
for (let i = 1; i <= 10; i++)
  calls.push(seedCall({ id: `call_gqp10_${i}`, tenantId: BOOTSTRAP_TENANT_ID }));
for (let i = 1; i <= 4; i++)
  calls.push(
    seedCall({ id: `call_gqp10_in_${i}`, tenantId: BOOTSTRAP_TENANT_ID, direction: "inbound" }),
  );
const { speicher, db } = await oeffneFassadeAufPglite();
await saeeBestand(
  db,
  seedState({
    calls,
    tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active", ownerName: OWNER }],
  }),
);
await speicher.zustandNachladen();
for (const anruf of calls) await speicher.attachActiveCall(anruf.id);
await import("../../src/config.ts");
store = await import("../../src/store.js");
claude = await import("../../src/claude.js");
({ LOCALES, SUPPORTED_LANGUAGES } = await import("../../src/i18n/locales.ts"));

function nextCall(prefix = "call_gqp10_") {
  callSeq += 1;
  return store.leseCall(`${prefix}${callSeq}`);
}

const heading = () => LOCALES.de.prompt.recorded.heading;

test("GQ-P10-1: callActionItems liefert die Notizen DIESES Calls in Gespraechs-Reihenfolge", async () => {
  const call = await nextCall();
  const other = await nextCall();
  await store.addActionItem(call.id, FIRST, "todo");
  await store.addActionItem(other.id, "Fremde Notiz aus einem anderen Gespraech", "todo");
  await store.addActionItem(call.id, REPHRASED, "todo");

  const items = (await store.callActionItems(call.id)).map((i) => i.text);

  assert.deepEqual(items, [FIRST, REPHRASED], "aelteste zuerst - der Store haelt neueste zuerst");
});

test("GQ-P10-2: nichts notiert -> KEIN Block, der Bestandsprompt bleibt unberuehrt", async () => {
  const call = await nextCall();
  const prompt = await claude.systemPrompt(call);
  assert.ok(!prompt.includes(heading()), "ohne Notizen darf der Prompt nicht driften");
});

test("GQ-P10-3: notierte Nachrichten stehen wortgetreu im Prompt", async () => {
  const call = await nextCall();
  await store.addActionItem(call.id, FIRST, "todo");
  await store.addActionItem(call.id, REPHRASED, "todo");

  const prompt = await claude.systemPrompt(call, undefined, await store.callActionItems(call.id));

  assert.ok(prompt.includes(heading()));
  assert.ok(prompt.includes(`- ${FIRST}`));
  assert.ok(prompt.includes(`- ${REPHRASED}`));
});

test("GQ-P10-4: die Guardrail verbietet die Doppel-Aufnahme AUSDRUECKLICH, auch umformuliert", () => {
  const g = LOCALES.de.prompt.recorded.guardrail;
  assert.match(g, /NICHT ein zweites Mal auf/);
  assert.match(g, /anders formuliert/);
  assert.match(g, /WIRKLICH neuer Sachverhalt/);
});

test("GQ-P10-5: der Block rendert auch INBOUND - dort entstehen Nachrichten hauptsaechlich", async () => {
  const call = await store.leseCall("call_gqp10_in_1");
  assert.equal(call.direction, "inbound", "Vorbedingung des Tests");
  await store.addActionItem(call.id, FIRST, "todo");

  const prompt = await claude.systemPrompt(call, undefined, await store.callActionItems(call.id));

  assert.ok(prompt.includes(heading()), "Inbound-Prompt muss den Block tragen");
  assert.ok(prompt.includes(`- ${FIRST}`));
});

test("6759 K17: am pg-Speicher ohne dritten Parameter kein Block", async () => {
  const call = await nextCall();
  await store.addActionItem(call.id, FIRST, "todo");

  const prompt = await claude.systemPrompt(call);

  assert.ok(
    !prompt.includes(heading()),
    "ohne die vom Aufrufer gelesene Liste darf der Prompt die Aktionspunkte nicht aus einer Kopie lesen",
  );
});

test("GQ-P10-6: jede unterstuetzte Sprache traegt Ueberschrift und Guardrail", () => {
  for (const language of SUPPORTED_LANGUAGES) {
    const r = LOCALES[language].prompt.recorded;
    assert.equal(typeof r?.heading, "string", `${language}: recorded.heading fehlt`);
    assert.equal(typeof r?.guardrail, "string", `${language}: recorded.guardrail fehlt`);
  }
});
