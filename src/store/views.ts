import {
  ANRUF_AKTIV,
  type GespeicherterAnruf,
} from "../begriffe/eingang.ts";
import { omitKeys, jetztDatum } from "../utils/eingang.ts";

export type AnrufSicht = Partial<GespeicherterAnruf>;

type AltesFeld = "_finished" | "summarySmsSentAt" | "summaryMailSentAt" | "notPlacedMailSentAt" | "fromRegistrationSource";

const CALL_FIELDS_HIDDEN_FROM_VIEW: readonly (keyof GespeicherterAnruf | AltesFeld)[] = [
  "streamToken",
  "_finished",
  "summarySmsSentAt",
  "summaryMailSentAt",
  "notPlacedMailSentAt",
  "bridgedAt",
  "elCallControlId",
  "telnyxConversationId",
  "callerTurns",
  "inboxEntryAt",
  "inboxSeenAt",
  "fromRegistrationSource",
  "costProfile",
  "elDetectorCounts",
  "webhookAnchors",
  "elBoundAt",
  "elFallbackAt",
  "instanz",
];

export function publicCall(call: AnrufSicht): Record<string, unknown> {
  const sicht = omitKeys(call, CALL_FIELDS_HIDDEN_FROM_VIEW);
  if (call.status !== ANRUF_AKTIV && "transcript" in sicht) sicht["transcript"] = [];
  const stimmenAnzahl = call.elDetectorCounts?.stimmenAnzahl;
  return Number.isInteger(stimmenAnzahl) ? { ...sicht, stimmenAnzahl } : sicht;
}

export async function upcomingCalendar(
  store: { getCalendar: (tenantId: string) => { end: string }[] | Promise<{ end: string }[]> },
  tenantId: string,
): Promise<{ end: string }[]> {
  return (await store.getCalendar(tenantId)).filter((event) => event.end >= jetztDatum().toISOString());
}
