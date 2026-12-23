import { alleAgentDateien, agentKonfiguration, agentStimme } from "./agent-stimme.ts";
import { pruefeVorlageTts } from "../begriffe/tts-modelle.ts";

function pruefeAgentDatei(datei: string): void {
  try {
    pruefeVorlageTts(agentKonfiguration(datei).tts);
  } catch (err) {
    throw new Error(`${datei}: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
  }
}

for (const datei of alleAgentDateien()) pruefeAgentDatei(datei);

export { agentStimme };
