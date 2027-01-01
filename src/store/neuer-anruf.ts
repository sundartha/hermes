import crypto from "node:crypto";

import { z } from "zod";

import {
  type AktiverAnruf,
  type Anrufkontext,
  type Anrufmandat,
  ANRUF_AKTIV,
  DEFAULT_PROVIDER,
  OHNE_BESTAETIGTE_ZEITZONE,
  openingLineHash,
} from "../begriffe/eingang.ts";
import { RUECKFALL_SPRACHE } from "../i18n/eingang.ts";
import { jetztDatum } from "../utils/eingang.ts";
import { newId } from "./zustand/grundlagen.js";

const STREAM_TOKEN_BYTES = 16;

function leerWirdNull<T>(wert: T | null | undefined): T | null {
  if (!wert) return null;
  return wert;
}
const text = z.string().nullish().transform(leerWirdNull);
const ungeprueft = <T>() => z.custom<T | null | undefined>().transform((wert) => leerWirdNull<T>(wert));
const nurWahr = z.unknown().transform((wert) => wert === true);

const FELDER = z.object({
  id: text,
  tenantId: text,
  direction: z.string(),
  from: text,
  to: text,
  goal: ungeprueft<string>(),
  recipientName: text,
  openingLine: text,
  twilioSid: text,
  briefing: ungeprueft<string>(),
  constraints: ungeprueft<string>(),
  context: ungeprueft<Anrufkontext>(),
  mandate: ungeprueft<Anrufmandat>(),
  language: text,
  languageExplicit: nurWahr,
  maxDurationS: z.number().nullish().transform(leerWirdNull),
  minutenfaktor: z.number().default(1),
  requestedBy: text,
  provider: text,
  reserveCents: z.number().default(0),
  calleeIsOwner: nurWahr,
  callerIsOwner: nurWahr,
  instanz: text,
  costProfile: text,
});

export interface NeuerAnruf extends AktiverAnruf {
  reserveCents: number;
  reserveReleased: boolean;
}

const nochLeer = () => ({
  callerName: null,
  answeredAt: null,
  answeredUnclearReason: null,
  endedAt: null,
  transcript: [],
  summary: null,
  result: null,
  auswertung: null,
  menuOnly: null,
  consults: null,
  lookupLog: null,
  elDetectorCounts: null,
  failureReason: null,
  billedAt: null,
  callControlId: null,
  elCallControlId: null,
  assistantId: null,
  reserveReleased: false,
  noSpeechStreak: 0,
  consultPolledAtMs: 0,
  telnyxConversationId: null,
  elevenlabsConversationId: null,
  elBoundAt: null,
  elFallbackAt: null,
  bridgedAt: null,
  sipCallId: null,
  appointmentDate: null,
  appointmentTime: null,
  amount: null,
  currency: null,
  ...OHNE_BESTAETIGTE_ZEITZONE,
  callerTurns: 0,
  inboxEntryAt: null,
  inboxSeenAt: null,
  fromActualE164: null,
  fromSource: null,
  webhookAnchors: [],
  actionItemIds: [],
});

export function neuerAnruf(eingabe: object): NeuerAnruf {
  const felder = FELDER.parse(eingabe);
  const { tenantId, openingLine } = felder;
  if (!tenantId) throw new Error("createCall: tenantId ist Pflicht (kein Default-Tenant)");
  return {
    ...felder,
    ...nochLeer(),
    tenantId,
    id: felder.id ?? newId("call"),
    streamToken: crypto.randomBytes(STREAM_TOKEN_BYTES).toString("hex"),
    provider: felder.provider ?? DEFAULT_PROVIDER,
    language: felder.language ?? RUECKFALL_SPRACHE,
    openingLineSha256: openingLine === null ? null : openingLineHash(openingLine),
    status: ANRUF_AKTIV,
    startedAt: jetztDatum().toISOString(),
  };
}
