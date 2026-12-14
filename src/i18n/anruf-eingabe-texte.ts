import { KEY_FACTS_LIMITS, MANDATE_OUT_OF_SCOPE_VALUES } from "../begriffe/anrufe.ts";
import { TEXT_LIMITS, type TextName } from "../begriffe/anruf-pruefung.ts";

interface Grenzen {
  maxItems: number;
  maxLen: number;
}
type Felder = Record<string, unknown>;
export interface Eingabefehler {
  code: string;
  field: string;
  max?: number;
  allowed?: readonly string[];
}
type Teilobjekt = { value: Felder | null; error?: undefined } | { error: Eingabefehler; value?: undefined };

const OPEN_QUESTIONS_LIMITS = { maxItems: 10, maxLen: 300 };

export function eingabefehlerKoerper({ code, ...einzelheiten }: Eingabefehler): { error: string } & Omit<Eingabefehler, "code"> {
  return { error: code, ...einzelheiten };
}

export function invalidText(name: TextName, value: unknown): Eingabefehler | null {
  if (value == null) return null;
  if (typeof value !== "string") return { code: "not_a_string", field: name };
  if (value.length > TEXT_LIMITS[name]) return { code: "too_long", field: name, max: TEXT_LIMITS[name] };
  return null;
}

export function invalidStringArray(name: string, value: unknown, { maxItems, maxLen }: Grenzen): Eingabefehler | null {
  if (value == null) return null;
  if (!Array.isArray(value)) return { code: "not_a_list", field: name };
  if (value.length > maxItems) return { code: "too_many_entries", field: name, max: maxItems };
  for (const entry of value) {
    if (typeof entry !== "string") return { code: "list_entry_not_a_string", field: name };
    if (entry.length > maxLen) return { code: "list_entry_too_long", field: name, max: maxLen };
  }
  return null;
}

export function invalidEnum(name: string, value: unknown, allowed: readonly string[]): Eingabefehler | null {
  if (value == null) return null;
  if (typeof value !== "string") return { code: "not_a_string", field: name };
  if (!allowed.includes(value)) return { code: "not_allowed_value", field: name, allowed };
  return null;
}

function pickKnownFields(raw: object, fields: readonly string[]): Felder | null {
  const out: Felder = {};
  for (const field of fields) if (Reflect.get(raw, field) != null) out[field] = Reflect.get(raw, field);
  return Object.keys(out).length ? out : null;
}

function validateSubObject({
  name,
  raw,
  fields,
  checkFields,
}: {
  name: string;
  raw: unknown;
  fields: readonly string[];
  checkFields: (felder: Felder) => Eingabefehler | null;
}): Teilobjekt {
  if (raw == null) return { value: null };
  if (typeof raw !== "object" || Array.isArray(raw)) return { error: { code: "not_an_object", field: name } };
  const value = pickKnownFields(raw, fields);
  if (value == null) return { value: null };
  const error = checkFields(value);
  return error ? { error } : { value };
}

const CONTEXT_FIELDS = [
  "summary",
  "recipient_relationship",
  "desired_outcome",
  "key_facts",
  "open_questions",
];
const MANDATE_FIELDS = ["decide_freely", "fallback_order", "on_out_of_scope"];

export function validateAssistantContext(raw: unknown): Teilobjekt {
  return validateSubObject({
    name: "context",
    raw,
    fields: CONTEXT_FIELDS,
    checkFields: (felder) =>
      invalidText("context.summary", felder["summary"]) ??
      invalidText("context.recipient_relationship", felder["recipient_relationship"]) ??
      invalidText("context.desired_outcome", felder["desired_outcome"]) ??
      invalidStringArray("context.key_facts", felder["key_facts"], KEY_FACTS_LIMITS) ??
      invalidStringArray("context.open_questions", felder["open_questions"], OPEN_QUESTIONS_LIMITS),
  });
}

export function validateMandate(raw: unknown): Teilobjekt {
  return validateSubObject({
    name: "mandate",
    raw,
    fields: MANDATE_FIELDS,
    checkFields: (felder) =>
      invalidText("mandate.decide_freely", felder["decide_freely"]) ??
      invalidText("mandate.fallback_order", felder["fallback_order"]) ??
      invalidEnum("mandate.on_out_of_scope", felder["on_out_of_scope"], MANDATE_OUT_OF_SCOPE_VALUES),
  });
}
