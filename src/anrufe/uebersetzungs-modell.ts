import { config } from "../config.ts";
import { createSecondaryLlmClient, forcedTool, istSchutzschaltungOffen, metrics } from "../elevenlabs/registry.ts";
import { jetztMs } from "../utils/eingang.ts";

const UEBERSETZUNG_TOOL = "uebersetzung";
const UEBERSETZUNG_MAX_TOKENS = 5200;
const UEBERSETZUNG_MAX_RETRIES = 0;
const SPERREN_AB_GROESSE = 500;
const SPRACHNAMEN = new Intl.DisplayNames(["en"], { type: "language", fallback: "none" });

export type Texte = Record<string, string>;

interface Werkzeugaufruf {
  name: string;
  input?: { texte?: unknown } | null;
}

interface UebersetzungsClient {
  complete: (anfrage: { [key: string]: unknown; model: string }) => Promise<{ toolCalls: Werkzeugaufruf[]; usage?: unknown }>;
}

export type Uebersetzer = (anfrage: { system: string; texte: readonly string[] }) => Promise<{ antwort: unknown; usage: unknown }>;

export const spracheBekannt = (code: string): boolean => SPRACHNAMEN.of(code) !== undefined;

interface Uebersetzungsauftrag {
  zweck: "uebersetzung" | "oberflaechentexte";
  fristMs: number;
  beschreibung: string;
  form: Record<string, unknown>;
}

export function macheUebersetzer({ zweck, fristMs, beschreibung, form }: Uebersetzungsauftrag): Uebersetzer {
  const llm: UebersetzungsClient = createSecondaryLlmClient({ config, zweck, requestTimeoutMs: fristMs, maxRetries: UEBERSETZUNG_MAX_RETRIES, metrics });
  const werkzeug = {
    name: UEBERSETZUNG_TOOL,
    description: beschreibung,
    parameters: { type: "object", properties: { texte: form }, required: ["texte"] },
  };
  return async ({ system, texte }) => {
    const turn = await llm.complete({
      model: config.llm.llmModel,
      maxTokens: UEBERSETZUNG_MAX_TOKENS,
      system,
      messages: [{ role: "user", content: JSON.stringify(texte) }],
      tools: [werkzeug],
      toolChoice: forcedTool(UEBERSETZUNG_TOOL),
    });
    const aufruf = turn.toolCalls.find((eintrag) => eintrag.name === UEBERSETZUNG_TOOL);
    return { antwort: aufruf?.input?.texte, usage: turn.usage };
  };
}

export interface Sperre {
  aktiv: (schluessel: string) => boolean;
  setzen: (schluessel: string) => void;
  nachFehler: (schluessel: string, fehler: unknown) => void;
}

export function macheSperre(): Sperre {
  const gesperrtSeit = new Map<string, number>();
  const aktiv = (schluessel: string): boolean => {
    const seit = gesperrtSeit.get(schluessel);
    if (seit === undefined) return false;
    if (jetztMs() - seit < config.llm.texteSperrfensterMs) return true;
    gesperrtSeit.delete(schluessel);
    return false;
  };
  const setzen = (schluessel: string): void => {
    if (gesperrtSeit.size >= SPERREN_AB_GROESSE) for (const key of [...gesperrtSeit.keys()]) aktiv(key);
    gesperrtSeit.set(schluessel, jetztMs());
  };
  return {
    aktiv,
    setzen,
    nachFehler: (schluessel, fehler) => {
      if (!istSchutzschaltungOffen(fehler)) setzen(schluessel);
    },
  };
}
