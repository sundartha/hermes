import { z } from "zod";
import {
  PROBE_AGENT_FELDER,
  PROBE_AGENT_NICHT_LESBAR,
  probeAgentWeichtAb,
} from "../begriffe/eingang.ts";
import { vorlagenKonfiguration } from "./agent-stimme.ts";
import { anfrage } from "../utils/eingang.ts";
import { fetchAgent, type ConvaiKonto } from "./convai.ts";
import { isPlainObject, overrideValueAtPath } from "./eroeffnungs-waechter.ts";

const FRIST_JE_VERSUCH_MS = 3500;

type Konfiguration = NonNullable<Parameters<typeof overrideValueAtPath>[0]>;
type AgentKonto = ConvaiKonto & { agentId: string };

const KONFIGURATION = z.custom<Konfiguration>(isPlainObject);
const GELESENER_AGENT = z.object({ conversation_config: KONFIGURATION });

async function leseKonfiguration({ agentId, ...account }: AgentKonto): Promise<Konfiguration> {
  const agent = await fetchAgent({ fetchImpl: anfrage, account, agentId, timeoutMs: FRIST_JE_VERSUCH_MS });
  return GELESENER_AGENT.parse(agent).conversation_config;
}

function abweichungen(ist: Konfiguration): string[] {
  const soll = KONFIGURATION.parse(vorlagenKonfiguration());
  const weichtAb = (feld: string) => overrideValueAtPath(ist, feld) !== overrideValueAtPath(soll, feld);
  return PROBE_AGENT_FELDER.filter(weichtAb).map(probeAgentWeichtAb);
}

export async function probeAgentMaengel(konto: AgentKonto): Promise<string[]> {
  try {
    return abweichungen(await leseKonfiguration(konto).catch(() => leseKonfiguration(konto)));
  } catch {
    return [PROBE_AGENT_NICHT_LESBAR];
  }
}
