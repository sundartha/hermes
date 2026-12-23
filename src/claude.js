import { createSecondaryLlmClient } from "./llm.js";
import { config } from "./config.ts";
import * as store from "./store.js";
import { speicherBereiche } from "./store.js";
import { resolveTimezone } from "./begriffe/sprache-zeit.ts";
import { bookTokenUsage, kiAntwortErfassen } from "./billing/eingang.ts";
import { spracheVon } from "./i18n/sprache.ts";
import { kundentext } from "./i18n/kundentext.ts";
import { metrics } from "./metrics.ts";
import { evidenceRetentionEnabled, normalizeCallResult } from "./begriffe/call-result.ts";
import { BESTAETIGUNGS_KLAUSEL, gegenseitenUrteil } from "./anrufe/ergebnis-zustand.ts";

const bereiche = speicherBereiche(store);

export function isSubstantialCallerText(text) {
  return typeof text === "string" && text.trim().length >= config.voice.callerSubstanceMinLen;
}

const SUMMARY_MAX_TOKENS = 800;

const SUMMARY_MAX_RETRIES = 1;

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

async function ergebnisAbwarten(schreiben) {
  try {
    await schreiben();
  } catch (fehler) {
    console.error("[claude] Ergebnis schreiben fehlgeschlagen:", fehler.message);
  }
}

function sprachKlausel(language) {
  return ` Write the summary in the language with the BCP-47 code "${spracheVon(language)}".`;
}

export async function summarizeCall(call, kunde) {
  const ctx = kunde ?? (await store.tenantContext(call.tenantId));
  const s = ctx.settings;
  const owner = ctx.ownerName;
  if (!s.allowSummaries) return null;
  if (!call.transcript.length) return null;

  const loc = kundentext(call.language, (paket) => paket);
  const si = loc.prompt.summaryInput;
  const convo = call.transcript
    .map((t) => `${t.role === "agent" ? si.agentRole : si.callerRole}: ${t.text}`)
    .join("\n");

  const alreadyRecorded = recordedItemsBlock({
    items: await bereiche.posteingang.callActionItems(call.id),
    heading: loc.prompt.recorded.heading,
    guardrail: loc.prompt.recorded.summaryGuardrail,
  });
  const callMoment = call.startedAt || call.createdAt;
  const timeZone = resolveTimezone(ctx.timezone);
  const callDate = callMoment
    ? new Intl.DateTimeFormat("en-CA", { timeZone }).format(new Date(callMoment))
    : null;
  const summaryInputText =
    `${si.directionLabel} ${call.direction}` +
    (call.goal ? `\n${si.goalLabel} ${call.goal}` : "") +
    (callDate ? `\n${si.callDateLabel} ${callDate} (${timeZone})` : "") +
    `\n\n${si.transcriptLabel}\n${convo}` +
    (alreadyRecorded ? `\n\n${alreadyRecorded}` : "");

  const model = config.llm.claudeModel;
  const evidenceAllowed = evidenceRetentionEnabled(config.privacy);
  const turn = await summaryLlm.complete({
    model,
    maxTokens: SUMMARY_MAX_TOKENS,
    system:
      loc.summarySystem(owner) +
      sprachKlausel(call.language) +
      loc.summaryNextStepsClause +
      BESTAETIGUNGS_KLAUSEL +
      (evidenceAllowed ? loc.summaryEvidenceClause : ""),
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

  let parsed = { summary: "", actionItems: [] };
  try {
    const raw = turn.text || "{}";
    parsed = JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1));
  } catch {
    parsed.summary = "";
  }

  await ergebnisAbwarten(() => store.setzeZusammenfassung(call.id, parsed.summary || call.summary || null));
  const objectiveAchieved = parsed.objective_achieved ?? "unclear";
  const result = normalizeCallResult(parsed, {
    evidenceAllowed,
    counterparty: gegenseitenUrteil(parsed, call.transcript),
  });
  await ergebnisAbwarten(() => store.recordCallAssessment(call.id, { objectiveAchieved, result }));
  for (const item of parsed.actionItems || []) await bereiche.posteingang.addActionItem(call.id, item, "todo");
  return { ...parsed, objectiveAchieved, result };
}
