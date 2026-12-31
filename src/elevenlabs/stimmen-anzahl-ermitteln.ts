import { anfrage, MS_PER_SECOND } from "../utils/eingang.ts";
import { callLocaleOf, inboundElLocaleOf } from "./call-locale.ts";
import { fetchAgent, type ConvaiKonto } from "./convai.ts";
import { stimmenAnzahlVon } from "./wirksame-stimme.ts";

const STIMMEN_FRIST_S = 10;

const STIMMEN_FRIST_MS = STIMMEN_FRIST_S * MS_PER_SECOND;

interface Anruf {
  direction?: string;
  tenantId: string;
  from?: string;
  to: string;
  language?: string | null | undefined;
  bridgedAt?: string | null;
}

interface Speicher {
  leseCall: (callId: string) => Promise<Anruf | null>;
}

interface Konfiguration {
  voice: { elevenLabsOutbound: ConvaiKonto & { agentId: string } };
}

function angeforderteStimme({ call }: { call: Anruf }): string {
  const wahl = call.direction === "inbound" ? inboundElLocaleOf : callLocaleOf;
  return wahl({ call }).voiceId;
}

export async function ermittleStimmenAnzahl({
  store,
  config,
  callId,
  fetchImpl = anfrage,
}: {
  store: Speicher;
  config: Konfiguration;
  callId: string;
  fetchImpl?: Parameters<typeof fetchAgent>[0]["fetchImpl"];
}): Promise<number | null> {
  try {
    const call = await store.leseCall(callId);
    if (!call) return null;
    const angefordert = angeforderteStimme({ call });
    const { agentId, ...konto } = config.voice.elevenLabsOutbound;
    const agent = await fetchAgent({ fetchImpl, account: konto, agentId, timeoutMs: STIMMEN_FRIST_MS });
    return stimmenAnzahlVon({ angefordert, agent, vorspannGespielt: Boolean(call.bridgedAt) });
  } catch (fehler) {
    console.warn(`[el-stimmen] nicht ermittelt (call=${callId}): ${fehler instanceof Error ? fehler.message : "unbekannt"}`);
    return null;
  }
}
