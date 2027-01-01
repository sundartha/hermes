import { konfiguration } from "./konfiguration-bei-bedarf.ts";
import { fehlerText } from "../utils/eingang.ts";
import { USAGE_EVENT_KIND } from "../begriffe/eingang.ts";
import { abrechnungsdaten } from "./abrechnungsdaten.ts";
import { buchungVerloren, type Verlust } from "./nutzung-ablage.ts";
import { aiCostCents, inputTokensOf, tokenCostMicroCents, type Tokens } from "./nutzung-regeln.ts";

interface Zuordnung {
  tenantId: string;
  callId: string | null;
}

type MoeglicheZuordnung = Pick<Zuordnung, "tenantId"> & Partial<Zuordnung>;

type Modellverbrauch = Omit<Tokens, "model"> & { billingModelId: string };

function meterAiTokens({ tenantId, callId, tokens }: Zuordnung & { tokens: Tokens }): Promise<void> {
  return abrechnungsdaten.recordUsageEventOhneVormerkung({
    tenantId,
    callId,
    kind: USAGE_EVENT_KIND.AI_TOKEN,
    quantity: inputTokensOf(tokens) + tokens.outputTokens,
    costCents: aiCostCents(tokens, konfiguration().llm),
    costMicroCents: tokenCostMicroCents(tokens, konfiguration().llm),
  });
}

function billedTokens(usage: Modellverbrauch): Tokens {
  return {
    inputUncachedTokens: usage.inputUncachedTokens,
    inputCacheWriteTokens: usage.inputCacheWriteTokens,
    inputCacheReadTokens: usage.inputCacheReadTokens,
    outputTokens: usage.outputTokens,
    model: usage.billingModelId,
  };
}

async function ohneAbbruch(verlust: Verlust, buchung: () => Promise<unknown>): Promise<unknown> {
  try {
    return await buchung();
  } catch (fehler) {
    buchungVerloren(verlust, fehler);
    return false;
  }
}

async function ereignisBuchen({ tenantId, callId, tokens }: Zuordnung & { tokens: Tokens }): Promise<void> {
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

function tokenBuchen({ tenantId, callId = null, tokens }: MoeglicheZuordnung & { tokens: Tokens }): Promise<unknown> {
  const cfg = konfiguration().llm;
  return ohneAbbruch(
    { tenantId, callId, kante: "trackUsage", betrag: tokenCostMicroCents(tokens, cfg) },
    () => abrechnungsdaten.trackUsage(tenantId, tokens, cfg),
  );
}

export async function bookTokenUsage({ tenantId, callId, usage }: Zuordnung & { usage: Modellverbrauch }): Promise<void> {
  try {
    const tokens = billedTokens(usage);
    await tokenBuchen({ tenantId, callId, tokens });
    await ereignisBuchen({ tenantId, callId, tokens });
  } catch (fehler) {
    console.error("[nutzung] token-buchung abgebrochen", `mandant=${tenantId}`, fehlerText(fehler));
  }
}

export async function bookEstimatedTokenUsage({ tenantId, usage }: { tenantId: string; usage: Modellverbrauch }): Promise<unknown> {
  return tokenBuchen({ tenantId, tokens: billedTokens(usage) });
}

function gebuehrBuchen({ tenantId, callId = null, cents }: MoeglicheZuordnung & { cents: number }): Promise<unknown> {
  return ohneAbbruch({ tenantId, callId, kante: "addResearchFeeCostCents", betrag: cents }, () =>
    abrechnungsdaten.addResearchFeeCostCents(tenantId, cents),
  );
}

const ESTIMATE_CHARS_PER_TOKEN = 3;

export function estimatedAbortUsage({
  promptChars,
  maxTokens,
  billingModelId,
}: {
  promptChars: number;
  maxTokens: number;
  billingModelId: string;
}): Modellverbrauch & { estimated: true } {
  return {
    inputUncachedTokens: Math.ceil(promptChars / ESTIMATE_CHARS_PER_TOKEN),
    inputCacheWriteTokens: 0,
    inputCacheReadTokens: 0,
    outputTokens: maxTokens,
    estimated: true,
    billingModelId,
  };
}

export function bookResearchSearchFee({ tenantId, callId, searches }: Zuordnung & { searches: number }): Promise<unknown> {
  if (!searches) return Promise.resolve(false);
  return gebuehrBuchen({ tenantId, callId, cents: searches * konfiguration().research.researchSearchFeeCents });
}

export function bookLookupSearchFee({ tenantId, callId }: Zuordnung): Promise<unknown> {
  return gebuehrBuchen({ tenantId, callId, cents: konfiguration().research.lookupSearchFeeCents });
}
