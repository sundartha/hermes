import { kiSatzVorErsterFrage } from "../i18n/eroeffnung.ts";

interface Pfadbaum {
  readonly [schluessel: string]: Pfadbaum | undefined;
}

interface Eroeffnungskontext {
  calleeIsOwner?: unknown;
  kiHinweis?: string | null;
}

interface Override {
  agent?: { language?: unknown; first_message?: unknown };
}

interface Anrufkoerper {
  conversation_initiation_client_data?: {
    conversation_config_override?: Override | null;
    dynamic_variables?: { eroeffnung?: unknown; opening_line?: unknown };
  };
}

export const OVERRIDE_ALLOWED_LEAF_PATHS = Object.freeze(["agent.language", "tts.voice_id"]);
export const OVERRIDE_FIRST_MESSAGE_LEAF_PATHS: readonly [string] = Object.freeze(["agent.first_message"]);
export const OVERRIDE_ALL_LEAF_PATHS = Object.freeze([...OVERRIDE_ALLOWED_LEAF_PATHS, ...OVERRIDE_FIRST_MESSAGE_LEAF_PATHS]);
const OVERRIDE_PATH_SEPARATOR = ".";

function overrideOf(body: Anrufkoerper | undefined): Override | null | undefined {
  return body?.conversation_initiation_client_data?.conversation_config_override;
}

export function isPlainObject(wert: unknown): boolean {
  return wert !== null && typeof wert === "object" && !Array.isArray(wert);
}

export function overrideLeafPaths(wert: unknown, prefix: string[]): string[] {
  if (wert === null || typeof wert !== "object" || Array.isArray(wert)) {
    return prefix.length ? [prefix.join(OVERRIDE_PATH_SEPARATOR)] : [];
  }
  return Object.entries(wert).flatMap(([schluessel, kind]) =>
    overrideLeafPaths(kind, [...prefix, schluessel]),
  );
}

export function overrideValueAtPath(override: Pfadbaum | undefined, pfad: string): Pfadbaum | undefined {
  return pfad.split(OVERRIDE_PATH_SEPARATOR).reduce((knoten, schluessel) => knoten?.[schluessel], override);
}

function erlaubtePfadeFuer(calleeIsOwner: unknown): readonly string[] {
  return calleeIsOwner === true ? OVERRIDE_ALL_LEAF_PATHS : OVERRIDE_ALLOWED_LEAF_PATHS;
}

export function verboteneOverridePfade(override: unknown, erlaubt: readonly string[]): string[] {
  if (!isPlainObject(override)) return ["(conversation_config_override ist kein Objekt)"];
  return overrideLeafPaths(override, []).filter((pfad) => !erlaubt.includes(pfad));
}

function assertOverrideWhitelisted(
  body: Anrufkoerper | undefined,
  callId: string,
  { calleeIsOwner = false }: Eroeffnungskontext = {},
): void {
  const override = overrideOf(body);
  if (override === undefined || override === null) return;
  const erlaubt = erlaubtePfadeFuer(calleeIsOwner);
  const verboten = verboteneOverridePfade(override, erlaubt);
  if (verboten.length === 0) return;
  console.error(
    `[el-outbound] conversation_config_override abgelehnt (call=${callId}): verbotene(r) Pfad(e) ${verboten.join(", ")} - erlaubt sind ausschliesslich ${erlaubt.join(", ")}`,
  );
  throw new Error(
    `ElevenLabs-Anrufstart abgebrochen: conversation_config_override enthaelt nicht erlaubte(n) Pfad(e) (${verboten.join(", ")})`,
  );
}

const eroeffnungOderNull = (eroeffnung: unknown): string | null =>
  typeof eroeffnung === "string" && eroeffnung ? eroeffnung : null;

function keineEroeffnungFehler(callId: string): Error {
  return new Error(
    `Anrufstart abgebrochen (call=${callId}): dynamic_variables.eroeffnung oder opening_line fehlt oder traegt ` +
      "nicht den KI-Satz vor der ersten Frage (Artikel 50 EU AI Act).",
  );
}

function assertEroeffnungVariable(body: Anrufkoerper | undefined, callId: string, kiHinweis: string): void {
  const variablen = body?.conversation_initiation_client_data?.dynamic_variables;
  const eroeffnung = eroeffnungOderNull(variablen?.eroeffnung);
  if (
    eroeffnung === null ||
    eroeffnungOderNull(variablen?.opening_line) === null ||
    !kiSatzVorErsterFrage(eroeffnung, kiHinweis)
  )
    throw keineEroeffnungFehler(callId);
}

function assertDisclosureCarried(
  body: Anrufkoerper | undefined,
  callId: string,
  { kiHinweis = null }: Eroeffnungskontext = {},
): void {
  if (kiHinweis === null) return;
  if (!overrideOf(body)?.agent?.first_message) assertEroeffnungVariable(body, callId, kiHinweis);
}

export function assertEroeffnungGeprueft(body: Anrufkoerper | undefined, callId: string, kontext: Eroeffnungskontext): void {
  assertOverrideWhitelisted(body, callId, kontext);
  assertDisclosureCarried(body, callId, kontext);
}
