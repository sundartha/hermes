import {
  BRIDGE_STATE,
  bridgeStateOf,
  dialSip,
  hangup,
  redirect,
  sayWithVoiceId,
  ANRUF_AKTIV,
  ELEVENLABS_HOECHSTDAUER_S,
  EL_BEGRUESSUNGSLAUT_PFAD,
  type GespeicherterAnruf,
} from "../begriffe/eingang.ts";
import { EL_RUECKFALL_QUELLE, elRueckfallUrl } from "./inbound-bridges.ts";
import { elSipUri } from "../elevenlabs/registry.ts";
import { callMaxDurationMs } from "./call-duration.ts";
import { MS_PER_SECOND } from "../utils/eingang.ts";

type Anruf = Pick<
  GespeicherterAnruf,
  | "id"
  | "to"
  | "streamToken"
  | "status"
  | "elBoundAt"
  | "answeredAt"
  | "maxDurationS"
  | "costProfile"
  | "elFallbackAt"
  | "elevenlabsConversationId"
>;

type AnrufOderLeer = Anruf | null | undefined;

interface Zugang {
  username: string;
  password: string;
}

export const EL_DIAL_RING_TIMEOUT_S = 10;
export const EL_MIN_CONVERSATION_MS = 5000;

export const EL_DIAL_ANSWER_ON_BRIDGE = false;

export const EL_BEIN_PFAD = "/voice/el-bein";

export function elBegruessungslautUrl(publicUrl: string): string {
  return `${publicUrl}${EL_BEGRUESSUNGSLAUT_PFAD}`;
}

export const RUECKFALL_ENTSCHEIDUNG = Object.freeze({
  AUFLEGEN: "auflegen",
  FEHLERSATZ: "fehlersatz",
});

export const AUSGEHENDE_RUECKFALL_ENTSCHEIDUNG = Object.freeze({
  AUFLEGEN: "auflegen",
  AUFLEGEN_GESCHEITERT: "auflegen_gescheitert",
});

const BEKANNTE_QUELLEN: readonly string[] = Object.freeze(Object.values(EL_RUECKFALL_QUELLE));
const QUELLE_UNBEKANNT = "unbekannt";

export function elBeinUrl(callId: string): string {
  return `${EL_BEIN_PFAD}?${new URLSearchParams({ callId }).toString()}`;
}

function msSeitIso(iso: string | null | undefined, nowMs: number): number | null {
  const zeitpunktMs = Date.parse(String(iso));
  return Number.isNaN(zeitpunktMs) ? null : nowMs - zeitpunktMs;
}

export function msSeitBindung(call: AnrufOderLeer, nowMs: number): number | null {
  return msSeitIso(call?.elBoundAt, nowMs);
}

export function msSeitAnnahme(call: Pick<Anruf, "answeredAt"> | null | undefined, nowMs: number): number | null {
  return msSeitIso(call?.answeredAt, nowMs);
}

function gespraechLiefLangGenug(call: AnrufOderLeer, nowMs: number): boolean {
  const dauerMs = msSeitBindung(call, nowMs);
  return dauerMs !== null && dauerMs >= EL_MIN_CONVERSATION_MS;
}

function nurNochAuflegen({ zustand, call, nowMs }: { zustand: string; call: AnrufOderLeer; nowMs: number }): boolean {
  if (zustand === BRIDGE_STATE.RUECKFALL) return true;
  return zustand === BRIDGE_STATE.GEBUNDEN && gespraechLiefLangGenug(call, nowMs);
}

export function rueckfallEntscheidungFuer({ call, nowMs }: { call: AnrufOderLeer; nowMs: number }): string {
  if (call?.status !== ANRUF_AKTIV) return RUECKFALL_ENTSCHEIDUNG.AUFLEGEN;
  const zustand = bridgeStateOf(call);
  if (zustand === BRIDGE_STATE.KEIN_EL_INBOUND || nurNochAuflegen({ zustand, call, nowMs })) return RUECKFALL_ENTSCHEIDUNG.AUFLEGEN;
  return RUECKFALL_ENTSCHEIDUNG.FEHLERSATZ;
}

export function ausgehendeRueckfallEntscheidungFuer({ call, nowMs }: { call: AnrufOderLeer; nowMs: number }): string {
  const nurAuflegen = call?.status !== ANRUF_AKTIV || nurNochAuflegen({ zustand: bridgeStateOf(call), call, nowMs });
  return nurAuflegen ? AUSGEHENDE_RUECKFALL_ENTSCHEIDUNG.AUFLEGEN : AUSGEHENDE_RUECKFALL_ENTSCHEIDUNG.AUFLEGEN_GESCHEITERT;
}

export function rueckfallQuelleFuerLog(quelle: string): string {
  return BEKANNTE_QUELLEN.includes(quelle) ? quelle : QUELLE_UNBEKANNT;
}

export function elUebergabeDirektiven({
  call,
  did = call.to,
  zugang,
  publicUrl,
  begruessungslautUrl,
}: {
  call: Anruf;
  did?: string | null;
  zugang: Zugang;
  publicUrl: string;
  begruessungslautUrl?: string | undefined;
}): (ReturnType<typeof dialSip> | ReturnType<typeof redirect>)[] {
  return [
    dialSip({
      uri: elSipUri({ did, token: call.streamToken }),
      username: zugang.username,
      password: zugang.password,
      callerId: did,
      timeoutS: EL_DIAL_RING_TIMEOUT_S,
      timeLimitS: callMaxDurationMs(call, ELEVENLABS_HOECHSTDAUER_S) / MS_PER_SECOND,
      statusCallbackUrl: `${publicUrl}${elBeinUrl(call.id)}`,
      answerOnBridge: EL_DIAL_ANSWER_ON_BRIDGE,
      ringbackAudioUrl: begruessungslautUrl,
    }),
    redirect(`${publicUrl}${elRueckfallUrl({ callId: call.id, quelle: EL_RUECKFALL_QUELLE.DIAL_ENDE })}`),
  ];
}

export function elFehlersatzDirektiven(fehlersatz: Parameters<typeof sayWithVoiceId>[0]): (ReturnType<typeof sayWithVoiceId> | ReturnType<typeof hangup>)[] {
  return [sayWithVoiceId(fehlersatz), hangup()];
}
