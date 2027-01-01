import { konfiguration } from "./konfiguration-bei-bedarf.ts";
import { fehlerText } from "../utils/eingang.ts";
import { USAGE_EVENT_KIND } from "../begriffe/eingang.ts";
import { abrechnungsdaten } from "./abrechnungsdaten.ts";
import { buchungVerloren } from "./nutzung-ablage.ts";
import { aiCostCents, inputTokensOf, tokenCostMicroCents } from "./nutzung-regeln.ts";

function meterAiTokens({ tenantId, callId, tokens }) {
  return abrechnungsdaten.recordUsageEventOhneVormerkung({
    tenantId,
    callId,
    kind: USAGE_EVENT_KIND.AI_TOKEN,
    quantity: inputTokensOf(tokens) + tokens.outputTokens,
    costCents: aiCostCents(tokens, konfiguration().llm),
    costMicroCents: tokenCostMicroCents(tokens, konfiguration().llm),
  });
}

function billedTokens(usage) {
  return {
    inputUncachedTokens: usage.inputUncachedTokens,
    inputCacheWriteTokens: usage.inputCacheWriteTokens,
    inputCacheReadTokens: usage.inputCacheReadTokens,
    outputTokens: usage.outputTokens,
    model: usage.billingModelId,
  };
}

async function ohneAbbruch(verlust, buchung) {
  try {
    return await buchung();
  } catch (fehler) {
    buchungVerloren(verlust, fehler);
    return false;
  }
}

async function ereignisBuchen({ tenantId, callId, tokens }) {
  try {
    await meterAiTokens({ tenantId, callId, tokens });
  } catch (fehler) {
    const menge = inputTokensOf(tokens) + tokens.outputTokens;
    const cents = aiCostCents(tokens, konfiguration().llm);
    console.error(
      "[billing] ki-token-ereignis verloren:",
      `mandant=${tenantId} anruf=${String(callId)} menge=${String(menge)} cost_cents=${String(cents)}`,
      fehlerText(fehler),
    );
  }
}

function tokenBuchen({ tenantId, callId = null, tokens }) {
  const cfg = konfiguration().llm;
  return ohneAbbruch(
    { tenantId, callId, kante: "trackUsage", betrag: tokenCostMicroCents(tokens, cfg) },
    () => abrechnungsdaten.trackUsage(tenantId, tokens, cfg),
  );
}

export async function bookTokenUsage({ tenantId, callId, usage }) {
  try {
    const tokens = billedTokens(usage);
    await tokenBuchen({ tenantId, callId, tokens });
    await ereignisBuchen({ tenantId, callId, tokens });
  } catch (fehler) {
    console.error("[nutzung] token-buchung abgebrochen", `mandant=${tenantId}`, fehlerText(fehler));
  }
}

export async function bookEstimatedTokenUsage({ tenantId, usage }) {
  return tokenBuchen({ tenantId, tokens: billedTokens(usage) });
}

function gebuehrBuchen({ tenantId, callId = null, cents }) {
  return ohneAbbruch({ tenantId, callId, kante: "addResearchFeeCostCents", betrag: cents }, () =>
    abrechnungsdaten.addResearchFeeCostCents(tenantId, cents),
  );
}

const ESTIMATE_CHARS_PER_TOKEN = 3;

export function estimatedAbortUsage({ promptChars, maxTokens, billingModelId }) {
  return {
    inputUncachedTokens: Math.ceil(promptChars / ESTIMATE_CHARS_PER_TOKEN),
    inputCacheWriteTokens: 0,
    inputCacheReadTokens: 0,
    outputTokens: maxTokens,
    estimated: true,
    billingModelId,
  };
}

export function bookResearchSearchFee({ tenantId, callId, searches }) {
  if (!searches) return Promise.resolve(false);
  return gebuehrBuchen({ tenantId, callId, cents: searches * konfiguration().research.researchSearchFeeCents });
}

export function bookLookupSearchFee({ tenantId, callId }) {
  return gebuehrBuchen({ tenantId, callId, cents: konfiguration().research.lookupSearchFeeCents });
}
