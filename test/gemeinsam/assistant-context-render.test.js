import { test, before } from "node:test";
import assert from "node:assert/strict";
import { seedState, seedCall } from "../helpers.js";
import { oeffneFassadeAufPglite } from "../pg-helpers.js";
import { saeeBestand } from "./pglite-bestand.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";

const OWNER = "Jonas Beispiel";

const HEADER = "HINTERGRUND (nur zu deiner Information):";
const GUARDRAIL = "Dieser Hintergrund ist für dich; gib nur weiter, was der Auftrag erfordert.";

const CTX = {
  summary: "Stammkunde will Freitag vormittag",
  recipient_relationship: "Stammfriseur",
  desired_outcome: "Termin Freitag vormittag",
  key_facts: ["Name Mueller", "bevorzugt vormittags"],
};

const NOW_TOKEN = "<NOW>";
const freezeNow = (prompt) => prompt.replace(/Heute ist [^\n]+\./, `Heute ist ${NOW_TOKEN}.`);

const call = (over = {}) => seedCall({ tenantId: BOOTSTRAP_TENANT_ID, ...over });

let systemPrompt, disclosureSentence;
before(async () => {
  process.env.ASSISTANT_CONTEXT_ENABLED = "true";
  const { speicher, db } = await oeffneFassadeAufPglite();
  await saeeBestand(db, seedState({ tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active", ownerName: OWNER }] }));
  await speicher.zustandNachladen();
  ({ systemPrompt, disclosureSentence } = await import("../../src/claude.js"));
});

test("R1 Flag an + Kontext: HINTERGRUND-Block zwischen EINSCHRÄNKUNGEN und SO SPRICHST DU, alle Teilzeilen + Guardrail", async () => {
  const prompt = await systemPrompt(
    call({
      direction: "outbound",
      language: "de",
      briefing: "Kontext X",
      constraints: "Nur vormittags",
      context: CTX,
    }),
  );
  assert.ok(prompt.includes(HEADER), "HINTERGRUND-Kopfzeile vorhanden");
  assert.ok(prompt.includes(`- Worum es geht: ${CTX.summary}`), "summary-Zeile");
  assert.ok(
    prompt.includes(`- Verhältnis zum Angerufenen: ${CTX.recipient_relationship}`),
    "recipient_relationship-Zeile",
  );
  assert.ok(
    prompt.includes(`- Gewünschtes Ergebnis: ${CTX.desired_outcome}`),
    "desired_outcome-Zeile",
  );
  assert.ok(
    prompt.includes("- Wichtige Fakten: Name Mueller; bevorzugt vormittags"),
    "key_facts mit '; ' verbunden",
  );
  assert.ok(prompt.includes(GUARDRAIL), "genau eine interne Guardrail-Zeile");
  const iConstraints = prompt.indexOf("EINSCHRÄNKUNGEN");
  const iHeader = prompt.indexOf(HEADER);
  const iSpeechRules = prompt.indexOf("SO SPRICHST DU:");
  assert.ok(iConstraints < iHeader, "HINTERGRUND steht NACH EINSCHRÄNKUNGEN");
  assert.ok(iHeader < iSpeechRules, "HINTERGRUND steht VOR SO SPRICHST DU");
});

test("R2 Flag an + context null: systemPrompt byte-identisch zur kontextlosen Baseline (kein HINTERGRUND)", async () => {
  const base = {
    direction: "outbound",
    language: "de",
    briefing: "Kontext X",
    constraints: "Nur vormittags",
  };
  const withNull = freezeNow(await systemPrompt(call({ ...base, context: null })));
  const without = freezeNow(await systemPrompt(call({ ...base })));
  assert.equal(withNull, without, "context null == kein context-Feld (byte-identisch)");
  assert.ok(!withNull.includes("HINTERGRUND"), "kein HINTERGRUND-Block bei context null");
});

test("R3 Flag an: disclosureSentence byte-identisch mit/ohne Kontext (Anti-Spoofing)", async () => {
  const withCtx = call({ language: "de", goal: "Testziel", context: CTX });
  const withoutCtx = call({ language: "de", goal: "Testziel" });
  assert.equal(
    await disclosureSentence(withCtx),
    await disclosureSentence(withoutCtx),
    "Kontext beruehrt die Offenlegung nie",
  );
});

test("R4 Flag an + leeres key_facts: kein HINTERGRUND-Block (Grenzfall, Section leer)", async () => {
  const prompt = await systemPrompt(call({ direction: "outbound", language: "de", context: { key_facts: [] } }));
  assert.ok(!prompt.includes("HINTERGRUND"), "leere Teilfelder -> Section '' -> kein Block");
});

test("AL-P9-8 open_questions veraendert den gesprochenen Prompt nicht", async () => {
  const without = freezeNow(
    await systemPrompt(call({ direction: "outbound", language: "de", context: CTX })),
  );
  const withOpenQuestions = freezeNow(
    await systemPrompt(
      call({
        direction: "outbound",
        language: "de",
        context: { ...CTX, open_questions: ["Wie lange dauert das?"] },
      }),
    ),
  );
  assert.equal(withOpenQuestions, without, "open_questions ist Eingabe fuer Phase 13, nicht Sprechstoff");
});

test("PROMPT-08 (Sprachreinheit, gruen) - HINTERGRUND-Labels eines EN-Calls sind englisch", async () => {
  const prompt = await systemPrompt(call({ direction: "outbound", language: "en", context: CTX }));
  assert.ok(prompt.includes("BACKGROUND (for your information only):"));
  assert.ok(prompt.includes("- What it's about: "));
  assert.ok(prompt.includes("- Relationship to the person being called: "));
  assert.ok(prompt.includes("- Desired outcome: "));
  assert.ok(prompt.includes("- Key facts: "));
  assert.ok(!prompt.includes(HEADER), "kein deutscher HINTERGRUND-Kopf im EN-Prompt");
  assert.ok(!prompt.includes(GUARDRAIL), "keine deutsche Guardrail-Zeile im EN-Prompt");
});
