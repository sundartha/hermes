import { readFileSync, readdirSync } from "node:fs";
import { z } from "zod";
import { alleAgentDateien, agentKonfiguration, agentStimme, vorlagenKonfiguration } from "./agent-stimme.ts";
import { pruefeVorlageTts } from "../begriffe/tts-modelle.ts";
import { GET_CONSULT_TOOL_NAME } from "../begriffe/rueckfrage.ts";

type AgentConfig = Readonly<{ prompt: string; toolNames: readonly string[] }>;

const SECTION_SEPARATOR = "\n\n";

const DYNAMIC_VARIABLE = /\{\{\s*[A-Za-z0-9_]+\s*\}\}/g;

const TOOL_CONFIGS_ORDNER = new URL("../../elevenlabs/tool_configs/", import.meta.url);

function promptVon(konfiguration: ReturnType<typeof agentKonfiguration>): string {
  return konfiguration.agent?.prompt?.prompt ?? "";
}

function withoutConsultSections(prompt: string): string {
  return prompt
    .split(SECTION_SEPARATOR)
    .filter((section) => !section.includes(GET_CONSULT_TOOL_NAME))
    .join(SECTION_SEPARATOR);
}

function dynamicVariablesIn(text: string): string[] {
  return [...new Set(text.match(DYNAMIC_VARIABLE) ?? [])];
}

function pruefeAgentDatei(datei: string): void {
  const konfiguration = agentKonfiguration(datei);
  try {
    pruefeVorlageTts(konfiguration.tts);
  } catch (err) {
    throw new Error(`${datei}: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
  }
  const fullPrompt = promptVon(konfiguration);
  const promptWithoutConsult = withoutConsultSections(fullPrompt);
  if (promptWithoutConsult === fullPrompt) {
    throw new Error(
      `${datei}: der Prompt nennt ${GET_CONSULT_TOOL_NAME} in keinem Abschnitt - dann ` +
        "liefert diese Naht bei offenem und bei gesperrtem Gate denselben Text und entscheidet " +
        "nichts. Entweder traegt die Agent-Datei den Rueckfrage-Abschnitt wieder, oder diese Naht " +
        "wird samt ihrer Verdrahtung entfernt.",
    );
  }
  const lostVariables = dynamicVariablesIn(fullPrompt).filter(
    (variable) => !promptWithoutConsult.includes(variable),
  );
  if (lostVariables.length > 0) {
    throw new Error(
      `${datei}: ohne den Rueckfrage-Weg verliert der Prompt die Platzhalter ` +
        `${lostVariables.join(", ")}. Ein Abschnitt, der ${GET_CONSULT_TOOL_NAME} nennt, traegt ` +
        "damit zugleich Auftragsinhalt - er kann nicht als Ganzes wegfallen. Den Inhalt in " +
        "einen eigenen Abschnitt trennen.",
    );
  }
}

for (const datei of alleAgentDateien()) pruefeAgentDatei(datei);

const WERKZEUG_SCHEMA = z.object({ name: z.string() });

function werkzeugName(text: string): string {
  return WERKZEUG_SCHEMA.parse(JSON.parse(text)).name;
}

const DECLARED_TOOL_NAMES: readonly string[] = readdirSync(TOOL_CONFIGS_ORDNER)
  .filter((datei) => datei.endsWith(".json"))
  .map((datei) => werkzeugName(readFileSync(new URL(datei, TOOL_CONFIGS_ORDNER), "utf8")));

function eingefroren(prompt: string, toolNames: readonly string[]): AgentConfig {
  return Object.freeze({ prompt, toolNames: Object.freeze([...toolNames]) });
}

export function outboundAgentConfigFor({ consultAllowed }: { consultAllowed?: unknown }): AgentConfig {
  const prompt = promptVon(vorlagenKonfiguration());
  if (consultAllowed === true) return eingefroren(prompt, DECLARED_TOOL_NAMES);
  return eingefroren(
    withoutConsultSections(prompt),
    DECLARED_TOOL_NAMES.filter((name) => name !== GET_CONSULT_TOOL_NAME),
  );
}

export { agentStimme };
