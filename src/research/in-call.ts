import { config } from "../config.ts";
import * as store from "../store.js";
import { ANRUF_AKTIV } from "../begriffe/anruf-zustand.ts";
import { callLookups } from "../store/state-ops.js";
import { LOOKUP_MAX_PER_CALL, inCallSearchProvider } from "./registry.ts";
import type { TranscriptLine } from "../utils/text.ts";

interface LookupAnruf {
  id: string;
  tenantId?: string;
  direction?: unknown;
  status?: unknown;
  language?: string;
  to?: unknown;
  transcript?: TranscriptLine[] | null;
}

interface Speicher {
  resolveProfile: (tenantId: string | undefined) => { allowLookup?: unknown } | null | undefined;
}

type Suchanbieter = NonNullable<ReturnType<typeof inCallSearchProvider>>;

const speicher: Speicher = store;

export const LOOK_UP_TOOL_NAME = "look_up";

export { LOOKUP_MAX_PER_CALL } from "./registry.ts";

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
