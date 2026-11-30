import { z } from "zod";
import VORLAGE from "../../elevenlabs/agent_configs/outbound-agent.template.json" with { type: "json" };
import { PROBE_AGENT_FELDER, PROBE_AGENT_NICHT_LESBAR, probeAgentWeichtAb } from "../begriffe/anrufe.ts";
import { anfrage } from "../utils/anfrage.ts";
import { fetchAgent, isPlainObject, overrideValueAtPath, type ConvaiKonto } from "./convai.ts";

const FRIST_JE_VERSUCH_MS = 3500;

type Konfiguration = NonNullable<Parameters<typeof overrideValueAtPath>[0]>;
type AgentKonto = ConvaiKonto & { agentId: string };

const KONFIGURATION = z.custom<Konfiguration>(isPlainObject);
const GELESENER_AGENT = z.object({ conversation_config: KONFIGURATION });
const SOLL = KONFIGURATION.parse(VORLAGE.agent.conversation_config);

async function leseKonfiguration({ agentId, ...account }: AgentKonto): Promise<Konfiguration> {
  const agent = await fetchAgent({ fetchImpl: anfrage, account, agentId, timeoutMs: FRIST_JE_VERSUCH_MS });
  return GELESENER_AGENT.parse(agent).conversation_config;
}

function abweichungen(ist: Konfiguration): string[] {
  const weichtAb = (feld: string) => overrideValueAtPath(ist, feld) !== overrideValueAtPath(SOLL, feld);
  return PROBE_AGENT_FELDER.filter(weichtAb).map(probeAgentWeichtAb);
}

export async function probeAgentMaengel(konto: AgentKonto): Promise<string[]> {
  try {
    return abweichungen(await leseKonfiguration(konto).catch(() => leseKonfiguration(konto)));
  } catch {
    return [PROBE_AGENT_NICHT_LESBAR];
  }
}
