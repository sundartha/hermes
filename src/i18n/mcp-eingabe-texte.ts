export interface EingabeEinzelheiten {
  field?: string;
  max?: number;
  allowed?: readonly string[];
}

type EingabeText = (einzelheiten: EingabeEinzelheiten) => string;

const feldName = ({ field }: EingabeEinzelheiten): string => field ?? "field";

export const MCP_EINGABE_TEXTE: Readonly<Record<string, EingabeText>> = Object.freeze({
  not_a_string: (einzelheiten) => `${feldName(einzelheiten)} must be a string`,
  too_long: (einzelheiten) => `${feldName(einzelheiten)} is too long (max. ${String(einzelheiten.max)} characters)`,
  not_a_list: (einzelheiten) => `${feldName(einzelheiten)} must be a list`,
  too_many_entries: (einzelheiten) => `${feldName(einzelheiten)} has too many entries (max. ${String(einzelheiten.max)})`,
  list_entry_not_a_string: (einzelheiten) => `${feldName(einzelheiten)} may only contain strings`,
  list_entry_too_long: (einzelheiten) => `${feldName(einzelheiten)}: entry too long (max. ${String(einzelheiten.max)} characters)`,
  not_allowed_value: (einzelheiten) => `${feldName(einzelheiten)} must be one of ${(einzelheiten.allowed ?? []).join(", ")}`,
  not_an_object: (einzelheiten) => `${feldName(einzelheiten)} must be an object`,
  to_and_objective_required: () => "to and objective are required",
  invalid_e164: () => "'to' must be E.164, e.g. +4917212345678",
  invalid_language: () => "language must be an ISO language code such as de, es or pt-br",
  invalid_event_id: () => "event_id is invalid",
  invalid_status: () => "status is invalid",
  invalid_offset: () => "offset must be a whole number of 0 or more",
  answers_required: () => "answers is required",
  invalid_opening_sentence: () =>
    "opening_sentence is invalid: at most 200 characters, no question mark, no square or curly brackets",
});
