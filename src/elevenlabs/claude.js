import { createSecondaryLlmClient } from "./llm/registry.ts";
import { config } from "../config.ts";
import * as store from "../store.js";
import { speicherBereiche } from "../store.js";
import { resolveTimezone } from "../begriffe/sprache-zeit.ts";
import { bookTokenUsage, kiAntwortErfassen } from "../billing/eingang.ts";
import { spracheVon, kundentext } from "../i18n/eingang.ts";
import { metrics } from "./metrics.ts";
import { evidenceRetentionEnabled, normalizeCallResult } from "../begriffe/call-result.ts";
import { anbieterAbbruchAus } from "../begriffe/failure-reason.ts";
import { BESTAETIGUNGS_KLAUSEL, gegenseitenUrteil } from "./llm/gegenseiten-urteil.ts";

const bereiche = speicherBereiche(store);

const SUMMARY_MAX_TOKENS = 2000;

const SUMMARY_MAX_RETRIES = 0;

const summaryLlm = createSecondaryLlmClient({
  config,
  requestTimeoutMs: config.llm.summaryTimeoutMs,
  maxRetries: SUMMARY_MAX_RETRIES,
  metrics,
});

function recordedItemsBlock({ items, heading, guardrail }) {
  if (!items.length) return "";
  return `${heading}\n${items.map((item) => `- ${item.text}`).join("\n")}\n${guardrail}`;
}

function sprachKlausel(language) {
  return ` Write the summary in the language with the BCP-47 code "${spracheVon(language)}".`;
}

function anrufDatumZeile(call, { timezone, label }) {
  const callMoment = call.startedAt || call.createdAt;
  if (!callMoment) return "";
  const timeZone = resolveTimezone(timezone);
  const callDate = new Intl.DateTimeFormat("en-CA", { timeZone }).format(new Date(callMoment));
  return `\n${label} ${callDate} (${timeZone})`;
}

async function eingabeText(call, { loc, timezone }) {
  const si = loc.prompt.summaryInput;
  const convo = call.transcript
    .map((turn) => `${turn.role === "agent" ? si.agentRole : si.callerRole}: ${turn.text}`)
    .join("\n");

  const alreadyRecorded = recordedItemsBlock({
    items: await bereiche.posteingang.callActionItems(call.id),
    heading: loc.prompt.recorded.heading,
    guardrail: loc.prompt.recorded.summaryGuardrail,
  });
  return (
    `${si.directionLabel} ${call.direction}` +
    (call.goal ? `\n${si.goalLabel} ${call.goal}` : "") +
    anrufDatumZeile(call, { timezone, label: si.callDateLabel }) +
    `\n\n${si.transcriptLabel}\n${convo}` +
    (alreadyRecorded ? `\n\n${alreadyRecorded}` : "")
  );
}

function systemPrompt({ loc, owner, language, evidenceAllowed }) {
  return (
    loc.summarySystem(owner) +
    sprachKlausel(language) +
    loc.summaryNextStepsClause +
    BESTAETIGUNGS_KLAUSEL +
    (evidenceAllowed ? loc.summaryEvidenceClause : "")
  );
}

function modellAntwort(text) {
  try {
    return JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));
  } catch {
    return {};
  }
}

const zielUrteil = (call, parsed) => (anbieterAbbruchAus(call.failureReason) ? false : (parsed.objective_achieved ?? "unclear"));

const aufgabenAus = ({ actionItems }) => (Array.isArray(actionItems) ? actionItems.filter((text) => typeof text === "string" && text.trim()) : []);

export async function summarizeCall(call, kunde, { imPosteingang = false } = {}) {
  const ctx = kunde ?? (await store.tenantContext(call.tenantId));
  const settings = ctx.settings;
  const owner = ctx.ownerName;
  if (!settings.allowSummaries) return null;
  if (!call.transcript.length) return null;

  const loc = kundentext(call.language, (paket) => paket);
  const summaryInputText = await eingabeText(call, { loc, timezone: ctx.timezone });

  const model = config.llm.claudeModel;
  const evidenceAllowed = evidenceRetentionEnabled(config.privacy);
  const turn = await summaryLlm.complete({
    model,
    maxTokens: SUMMARY_MAX_TOKENS,
    system: systemPrompt({ loc, owner, language: call.language, evidenceAllowed }),
    messages: [
      {
        role: "user",
        content: summaryInputText,
      },
    ],
    callId: call.id,
  });
  bookTokenUsage({ tenantId: call.tenantId, callId: call.id, usage: turn.usage });
  await kiAntwortErfassen({ tenantId: call.tenantId, callId: call.id, zweck: "zusammenfassung", usage: turn.usage });

  const parsed = modellAntwort(turn.text);
  if (typeof parsed.summary !== "string" || !parsed.summary.trim()) throw new Error("Modellantwort ohne Zusammenfassung");

  const objectiveAchieved = zielUrteil(call, parsed);
  const result = normalizeCallResult(parsed, {
    evidenceAllowed,
    counterparty: gegenseitenUrteil(parsed, call.transcript),
  });
  let gespeichert;
  try {
    gespeichert = await store.zusammenfassungAbschliessen(call.id, {
      summary: parsed.summary,
      objectiveAchieved,
      result,
      actionItems: aufgabenAus(parsed),
      imPosteingang,
    });
  } catch (fehler) {
    throw new Error(`Zusammenfassung und Ergebnis speichern fehlgeschlagen: ${fehler.message}`, { cause: fehler });
  }
  return gespeichert ? { ...parsed, objectiveAchieved, result } : null;
}
