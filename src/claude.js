import { createSecondaryLlmClient } from "./llm.js";
import { config } from "./config.ts";
import * as store from "./store.js";
import { speicherBereiche } from "./store.js";
import { MANDATE_OUT_OF_SCOPE_DEFAULT } from "./begriffe/anrufe.ts";
import { resolveTimezone } from "./begriffe/sprache-zeit.ts";
import { bookTokenUsage, kiAntwortErfassen } from "./billing/eingang.ts";
import { offenlegungssatz } from "./begriffe/anrufstart.ts";
import { spracheVon } from "./i18n/sprache.ts";
import { kundentext } from "./i18n/kundentext.ts";
import { metrics } from "./metrics.ts";
import { evidenceRetentionEnabled, normalizeCallResult } from "./begriffe/call-result.ts";
import { BESTAETIGUNGS_KLAUSEL, gegenseitenUrteil } from "./telephony/ergebnis-zustand.ts";
import { budgetedMemoryLines } from "./begriffe/call-memory.ts";
import { GET_CONSULT_TOOL_NAME } from "./begriffe/rueckfrage.ts";
import { consultAvailableFor } from "./consult/in-call.ts";
import { LOOK_UP_TOOL_NAME, lookupAvailableFor } from "./research/in-call.ts";
import { jetztDatum } from "./utils/zeitquelle.ts";

const bereiche = speicherBereiche(store);

async function promptInputs(call, memory) {
  const [ctx, zeitzone] = await Promise.all([store.tenantContext(call.tenantId), store.tenantTimezone(call.tenantId)]);
  const loc = kundentext(call.language, (paket) => paket);
  const timeZone = resolveTimezone(zeitzone);
  return {
    call,
    disclosure: offenlegungssatz(loc, ctx.ownerName),
    settings: ctx.settings,
    owner: ctx.firstName,
    loc,
    memory,
    lookupAvailable: lookupAvailableFor(call),
    consultAvailable: consultAvailableFor(call),
    mandateScopeGiven: Boolean(call.mandate && call.mandate.decide_freely),
    now: jetztDatum().toLocaleString(loc.dateLocale, {
      timeZone,
      weekday: "long",
      day: "2-digit",
      month: "long",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    }),
    isInbound: call.direction === "inbound",
    calleeIsOwner: call.calleeIsOwner === true,
  };
}

function counterpartyMemoryFor(call) {
  if (call.direction !== "outbound") return [];
  return store.counterpartyMemoryGelesen(call.tenantId, call.to);
}

function personaHeader(p) {
  return p.loc.prompt.persona(p);
}

function assignmentBlock(p) {
  const { call, loc } = p;
  const t = loc.prompt;
  const lines = [`${t.goalLabel} ${call.goal}`];
  if (call.briefing) lines.push(`${t.briefingLabel} ${call.briefing}`);
  if (call.constraints) lines.push(`${t.constraintsLabel} ${call.constraints}`);
  return lines.join("\n") + assistantContextSection(p) + callMemorySection(p);
}

function outboundSituation(p) {
  const situation = p.calleeIsOwner
    ? p.loc.prompt.situationOutboundOwner(p)
    : p.loc.prompt.situationOutbound(p);
  return `${situation}\n\n${assignmentBlock(p)}`;
}

function inboundSituation(p) {
  return p.loc.prompt.situationInbound(p);
}

function speechRules(p) {
  return p.loc.prompt.speechRules(p);
}

function clarificationRules(p) {
  return p.loc.prompt.clarificationRules({ identityLine: identityLineFor(p) });
}

function identityLineFor(inputs) {
  const lines = inputs.loc.prompt.identityLines;
  if (inputs.isInbound) return lines.inbound(inputs.owner);
  if (!inputs.calleeIsOwner) return lines.outbound(inputs.owner);
  return lines.outboundOwner({ owner: inputs.owner, disclosure: inputs.disclosure });
}

function researchBoundaryLine(b, { lookupAvailable, consultAvailable }) {
  if (lookupAvailable) return b.lookupAllowed;
  return consultAvailable ? b.noLookupWithConsult : b.noLookup;
}

function boundaryRules({
  loc,
  settings: s,
  owner,
  lookupAvailable,
  consultAvailable,
  mandateScopeGiven,
}) {
  const b = loc.prompt.boundaries;
  const lines = [b.heading];
  if (!s.allowPersonalData) lines.push(b.personalData(owner));
  if (!s.allowBankData) lines.push(b.bankData);
  lines.push(
    b.noCalendar(owner),
    mandateScopeGiven ? b.noBookingWithMandate : b.noBooking,
    researchBoundaryLine(b, { lookupAvailable, consultAvailable }),
    consultAvailable
      ? b.noAskingCounterpartAboutOwnerWithConsult(owner)
      : b.noAskingCounterpartAboutOwner(owner),
    b.toolThrift,
  );
  return lines.join("\n");
}

function hasMandateContent(mandate) {
  return Boolean(
    mandate && (mandate.decide_freely || mandate.fallback_order || mandate.on_out_of_scope),
  );
}

function outOfScopeSentenceFor(mp, onOutOfScope, consultAvailable) {
  const key = mp.outOfScopeSentence[onOutOfScope] ? onOutOfScope : MANDATE_OUT_OF_SCOPE_DEFAULT;
  const withConsult = consultAvailable ? mp.outOfScopeSentenceWithConsult[key] : null;
  return withConsult || mp.outOfScopeSentence[key];
}

function mandateSection({ call, owner, loc, consultAvailable, mandateScopeGiven }) {
  const m = call.mandate;
  if (!hasMandateContent(m)) return "";
  const mp = loc.prompt.mandate;
  const outOfScope = outOfScopeSentenceFor(mp, m.on_out_of_scope, consultAvailable);
  const precedence = call.constraints ? mp.constraintsPrecedence : "";
  const blocks = [];
  if (mandateScopeGiven)
    blocks.push(`${mp.scopeLabel} ${m.decide_freely}\n${mp.scopeRules}${precedence}`);
  if (m.fallback_order) blocks.push(`${mp.fallbackLabel} ${m.fallback_order}\n${mp.fallbackRules}`);
  blocks.push(`${mp.outOfScopeLabel} ${outOfScope(owner)}\n${mp.outOfScopeRules}`);
  return blocks.join("\n\n");
}

function thinkingSignalRules(p) {
  return config.voice.thinkingSignalEnabled ? p.loc.prompt.thinkingSignal : "";
}

function consultRules(p) {
  return p.consultAvailable ? p.loc.prompt.consultRules(p.owner) : "";
}

export async function systemPrompt(call, memory = counterpartyMemoryFor(call), aufgezeichnet) {
  const p = { ...(await promptInputs(call, memory)), aufgezeichnet };
  return [
    personaHeader(p),
    p.isInbound ? inboundSituation(p) : outboundSituation(p),
    speechRules(p),
    clarificationRules(p),
    boundaryRules(p),
    thinkingSignalRules(p),
    consultRules(p),
    mandateSection(p),
    recordedMessagesSection(p),
    p.isInbound ? p.loc.prompt.outcomeInbound : p.loc.prompt.outcomeOutbound,
  ]
    .filter(Boolean)
    .join("\n\n");
}

function assistantContextSection({ call, loc }) {
  if (!config.tenancy.assistantContextEnabled || !call.context) return "";
  const c = call.context;
  const b = loc.prompt.background;
  const lines = [];
  if (c.summary) lines.push(`${b.summary}${c.summary}`);
  if (c.recipient_relationship) lines.push(`${b.relationship}${c.recipient_relationship}`);
  if (c.desired_outcome) lines.push(`${b.outcome}${c.desired_outcome}`);
  if (Array.isArray(c.key_facts) && c.key_facts.length)
    lines.push(`${b.facts}${c.key_facts.join("; ")}`);
  if (!lines.length) return "";
  return `\n${b.heading}\n${lines.join("\n")}\n${b.guardrail}`;
}

function recordedItemsBlock({ items, heading, guardrail }) {
  if (!items.length) return "";
  return `${heading}\n${items.map((item) => `- ${item.text}`).join("\n")}\n${guardrail}`;
}

function recordedMessagesSection({ call, loc, aufgezeichnet }) {
  const b = loc.prompt.recorded;
  return recordedItemsBlock({
    items: aufgezeichnet ?? store.callActionItemsGespiegelt?.(call.id) ?? [],
    heading: b.heading,
    guardrail: b.guardrail,
  });
}

function callMemorySection({ memory, loc }) {
  const lines = budgetedMemoryLines(memory);
  if (!lines.length) return "";
  const m = loc.prompt.memory;
  return `\n${m.heading}\n${lines.map((line) => `${m.entryPrefix}${line}`).join("\n")}\n${m.guardrail}`;
}

export async function disclosureSentence(call) {
  const name = (await store.tenantContext(call.tenantId)).ownerName;
  return offenlegungssatz(kundentext(call.language, (paket) => paket), name);
}

const END_CALL_TOOL_NAME = "end_call";

const TAKE_MESSAGE_TOOL_NAME = "take_message";

const SIDE_EFFECT_ONLY_TOOL_NAMES = Object.freeze(
  new Set([END_CALL_TOOL_NAME, TAKE_MESSAGE_TOOL_NAME]),
);

export function isSideEffectOnlyTool(name) {
  return SIDE_EFFECT_ONLY_TOOL_NAMES.has(name);
}

export function toolDefs(language) {
  const t = kundentext(language, (paket) => paket).prompt.tools;
  return [
    {
      name: END_CALL_TOOL_NAME,
      description: t.endCallDescription,
      parameters: {
        type: "object",
        properties: { reason: { type: "string", description: t.endCallReasonParam } },
        required: [],
      },
    },
    {
      name: TAKE_MESSAGE_TOOL_NAME,
      description: t.takeMessageDescription,
      parameters: {
        type: "object",
        properties: { message: { type: "string", description: t.takeMessageParam } },
        required: ["message"],
      },
    },
  ];
}

function getConsultToolDef(call) {
  const t = kundentext(call.language, (paket) => paket).prompt.tools;
  return {
    name: GET_CONSULT_TOOL_NAME,
    description: t.getConsultDescription,
    parameters: {
      type: "object",
      properties: { question: { type: "string", description: t.getConsultQuestionParam } },
      required: ["question"],
    },
  };
}

export function agentTools(call) {
  const tools = toolDefs(call.language);
  if (consultAvailableFor(call)) tools.push(getConsultToolDef(call));
  if (lookupAvailableFor(call)) tools.push(lookUpToolDef(call));
  return tools;
}

function lookUpToolDef(call) {
  const t = kundentext(call.language, (paket) => paket).prompt.tools;
  return {
    name: LOOK_UP_TOOL_NAME,
    description: t.lookUpDescription,
    parameters: {
      type: "object",
      properties: { query: { type: "string", description: t.lookUpQueryParam } },
      required: ["query"],
    },
  };
}

export const agentToolNames = () => toolDefs().map((t) => t.name);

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

export async function summarizeCall(call) {
  const ctx = await bereiche.mandant.tenantContext(call.tenantId);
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
  const timeZone = resolveTimezone(await store.tenantTimezone(call.tenantId));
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
