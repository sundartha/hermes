import { config } from "../config.ts";
import { ANRUF_AKTIV } from "../begriffe/anruf-zustand.ts";
import { inCallSearchProvider } from "./registry.ts";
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

type Suchanbieter = NonNullable<ReturnType<typeof inCallSearchProvider>>;

export const LOOK_UP_TOOL_NAME = "look_up";

export function lookupProviderFor(call: LookupAnruf): Suchanbieter | null {
  if (!config.tenancy.assistantContextEnabled) return null;
  if (call.direction !== "outbound") return null;
  if (call.status !== ANRUF_AKTIV) return null;
  return inCallSearchProvider();
}

export const lookupAvailableFor = (call: LookupAnruf): boolean => lookupProviderFor(call) !== null;
