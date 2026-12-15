import { test, before } from "node:test";
import assert from "node:assert/strict";
import { seedState, seedCall } from "../helpers.js";
import { oeffneFassadeAufPglite } from "../pg-helpers.js";
import { saeeBestand } from "../gemeinsam/pglite-bestand.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { setWorldDefaultLanguageEnabled } from "../../src/konfiguration/standardsprache.ts";
import { LOCALES } from "../../src/i18n/locales.ts";

const DISCLOSURE_PREFIX = "Guten Tag, hier spricht ein KI-Assistent im Auftrag von ";
const DISCLOSURE_TAIL = "wird für meinen Auftraggeber zusammengefasst";
const NO_REPEAT_CLAUSE = "Wiederhole sie NICHT";

const OWNER_NAME = "Jonas Beispiel";

let systemPrompt, disclosureSentence;
before(async () => {
  const { speicher, db } = await oeffneFassadeAufPglite();
  await saeeBestand(
    db,
    seedState({
      calls: [],
      tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active", ownerName: OWNER_NAME }],
    }),
  );
  await speicher.zustandNachladen();
  setWorldDefaultLanguageEnabled(true);
  ({ systemPrompt, disclosureSentence } = await import("../../src/claude.js"));
});

test("T-P2-09: disclosureSentence - fester Wortlaut + Tenant-ownerName (callerName ignoriert, G1)", () => {
  const sentence = disclosureSentence({
    callerName: "Klaus",
    tenantId: BOOTSTRAP_TENANT_ID,
    language: "de",
  });
  assert.ok(sentence.startsWith(DISCLOSURE_PREFIX), `Wortlaut-Praefix fehlt: ${sentence}`);
  assert.ok(
    !sentence.includes("Klaus"),
    "callerName darf NICHT eingesetzt werden (Identitaets-Bindung)",
  );
  assert.ok(sentence.includes(OWNER_NAME), "ownerName muss eingesetzt sein");
  assert.ok(sentence.includes(DISCLOSURE_TAIL), `Zusammenfassungs-Hinweis fehlt: ${sentence}`);
});

test("P10-S1-1: disclosureSentence ohne language faellt auf Englisch (LOCALES.en) zurueck", () => {
  const sentence = disclosureSentence({ tenantId: BOOTSTRAP_TENANT_ID });
  assert.equal(sentence, LOCALES.en.disclosure(OWNER_NAME));
  assert.ok(
    sentence.startsWith("Hello, this is an AI assistant"),
    `EN-Weltdefault-Wortlaut fehlt: ${sentence}`,
  );
});

test("P10-S1-1b: disclosureSentence ohne language ist auch bei WORLD_DEFAULT_LANGUAGE_ENABLED=false englisch", () => {
  setWorldDefaultLanguageEnabled(false);
  try {
    const sentence = disclosureSentence({ tenantId: BOOTSTRAP_TENANT_ID });
    assert.equal(sentence, LOCALES.en.disclosure(OWNER_NAME), `ohne Sprache kommt der englische Offenlegungssatz, unabhaengig vom Schalter: ${sentence}`);
  } finally {
    setWorldDefaultLanguageEnabled(true);
  }
});

test("T-P2-10: Outbound-Prompt weist den LLM an, die LLM-frei gesprochene Offenlegung NICHT zu wiederholen (G2)", () => {
  const call = seedCall({ direction: "outbound", goal: "Termin", tenantId: BOOTSTRAP_TENANT_ID });
  const prompt = systemPrompt(call);
  assert.ok(
    prompt.includes(NO_REPEAT_CLAUSE),
    "Nicht-wiederholen-Klausel muss im Outbound-Prompt stehen",
  );
  assert.ok(
    prompt.includes(call.goal),
    "der Outbound-Prompt muss das Anliegen nennen (Anknuepfung)",
  );
});

test("T-P2-10b: Inbound-Prompt traegt die Outbound-Klausel NICHT (Gegenprobe)", () => {
  const call = seedCall({ direction: "inbound", tenantId: BOOTSTRAP_TENANT_ID });
  const prompt = systemPrompt(call);
  assert.ok(
    !prompt.includes(NO_REPEAT_CLAUSE),
    "Inbound darf die Outbound-Klausel nicht enthalten",
  );
});
