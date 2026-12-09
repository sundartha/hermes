import { config } from "../config.ts";
import * as store from "../store.js";
import { speicherBereiche } from "../store.js";
import { textePaketFuer } from "../i18n/texte-paket.ts";
import { bookLookupSearchFee } from "../llm-usage.js";
import { ANRUF_AKTIV } from "../begriffe/anruf-zustand.ts";
import { callLookups } from "../store/state-ops.js";
import { LOOKUP_MAX_PER_CALL, inCallSearchProvider } from "./registry.ts";
import type { TranscriptLine } from "../utils/text.ts";
import { lookupFactsFrom, sanitizeLookupQuery } from "./lookup-guard.ts";
import { jetztMs } from "../utils/zeitquelle.ts";

interface LookupAnruf {
  id: string;
  tenantId?: string;
  direction?: unknown;
  status?: unknown;
  language?: string;
  to?: unknown;
  transcript?: TranscriptLine[] | null;
}

interface Werkzeugaufruf {
  name?: string;
  input?: { query?: unknown } | null;
}

interface Speicher {
  resolveProfile: (tenantId: string | undefined) => { allowLookup?: unknown } | null | undefined;
  countCallLookup(callId: string): Promise<number>;
}

interface Bereiche {
  recherche: {
    addLookupFacts: (callId: string, fakten: string[]) => Promise<number>;
  };
}

type Suchanbieter = NonNullable<ReturnType<typeof inCallSearchProvider>>;

interface LookupAntwort {
  toolResult: string;
}

const speicher: Speicher = store;
const bereiche: Bereiche = speicherBereiche(store);

export const LOOK_UP_TOOL_NAME = "look_up";

export { LOOKUP_MAX_PER_CALL } from "./registry.ts";

export const LOOKUP_TIMEOUT_MS = 2500;

export function lookupProviderFor(call: LookupAnruf): Suchanbieter | null {
  if (!config.research.lookupEnabled) return null;
  if (!config.tenancy.assistantContextEnabled) return null;
  if (call.direction !== "outbound") return null;
  if (call.status !== ANRUF_AKTIV) return null;
  if (callLookups(call) >= LOOKUP_MAX_PER_CALL) return null;
  return inCallSearchProvider({
    tenantAllows: speicher.resolveProfile(call.tenantId)?.allowLookup === true,
  });
}

export const lookupAvailableFor = (call: LookupAnruf): boolean => lookupProviderFor(call) !== null;

function logLookupBlocked(callId: string): void {
  console.warn(`[lookup] verworfen grund=egress call=${callId}`);
}

function logLookupDone({ callId, ok, dauerMs, fakten }: { callId: string; ok: boolean; dauerMs: number; fakten: number }): void {
  console.log(`[lookup] fertig call=${callId} ok=${String(ok)} dauer_ms=${String(dauerMs)} fakten=${String(fakten)}`);
}

export async function performLookupRequest({ call, toolUses, loopContinues }: { call: LookupAnruf; toolUses: Werkzeugaufruf[]; loopContinues: boolean }): Promise<LookupAntwort | null> {
  const requested = toolUses.find((tu: Werkzeugaufruf) => tu.name === LOOK_UP_TOOL_NAME);
  if (!requested) return null;
  const tc = textePaketFuer(call).prompt.turnControl;
  const declined = { toolResult: tc.lookUpDeclined };
  if (!loopContinues) return declined;
  const provider = lookupProviderFor(call);
  if (!provider) return declined;
  const query = sanitizeLookupQuery(requested.input?.query, call);
  if (!query) {
    logLookupBlocked(call.id);
    return declined;
  }
  await speicher.countCallLookup(call.id);
  bookLookupSearchFee({ tenantId: call.tenantId });
  const startedAt = jetztMs();
  const res = await provider.searchFacts({ query, timeoutMs: LOOKUP_TIMEOUT_MS });
  const facts = res.ok ? lookupFactsFrom(res.facts) : [];
  logLookupDone({
    callId: call.id,
    ok: res.ok,
    dauerMs: jetztMs() - startedAt,
    fakten: facts.length,
  });
  if (!facts.length) return { toolResult: tc.lookUpUnavailable };
  const added = await bereiche.recherche.addLookupFacts(call.id, facts);
  return { toolResult: added > 0 ? tc.lookUpResult : tc.lookUpUnavailable };
}
