export type TranscriptLine =
  | { readonly role?: unknown; readonly text?: unknown }
  | null
  | undefined;

export function clampAtWordBoundary(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const cut = text.slice(0, maxChars);
  const lastSpace = text.lastIndexOf(" ", maxChars);
  return lastSpace > 0 ? cut.slice(0, lastSpace) : cut;
}

export function csvEnv(raw: string | undefined): string[] {
  return (raw ?? "")
    .split(",")
    .map((eintrag) => eintrag.trim())
    .filter(Boolean);
}

export function normalizeEmail<T>(email: T): T | string {
  return typeof email === "string" ? email.trim().toLowerCase() : email;
}

export const VERBATIM_QUOTE_MIN_WORDS = 6;

const QUOTE_CHAR_CLASS = "\"'„“”«»‚‘’";
const QUOTED_SPAN = new RegExp(`[${QUOTE_CHAR_CLASS}][^${QUOTE_CHAR_CLASS}]*[${QUOTE_CHAR_CLASS}]`, "g");
const QUOTE_CHAR = new RegExp(`[${QUOTE_CHAR_CLASS}]`, "g");

export function stripQuotedSpans(text: string): string {
  return text.replace(QUOTED_SPAN, " ").replace(QUOTE_CHAR, " ");
}

export function comparableWords(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .split(" ")
    .filter(Boolean);
}

export function containsVerbatimQuote(
  text: string,
  transcript: TranscriptLine[] | null | undefined,
): boolean {
  const words = comparableWords(text);
  if (words.length < VERBATIM_QUOTE_MIN_WORDS) return false;
  const callerLines = (Array.isArray(transcript) ? transcript : []).flatMap((entry) =>
    entry?.role === "caller" && typeof entry.text === "string"
      ? [comparableWords(entry.text).join(" ")]
      : [],
  );
  if (!callerLines.length) return false;
  for (let i = 0; i + VERBATIM_QUOTE_MIN_WORDS <= words.length; i++) {
    const window = words.slice(i, i + VERBATIM_QUOTE_MIN_WORDS).join(" ");
    if (callerLines.some((line) => line.includes(window))) return true;
  }
  return false;
}

const XML_ENTITY_BY_CHAR: Readonly<Record<string, string>> = Object.freeze({
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&apos;",
});

export function escapeXml(value: unknown): string {
  return String(value).replace(/[&<>"']/g, (char) => XML_ENTITY_BY_CHAR[char] ?? char);
}
