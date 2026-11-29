const JSON_INDENT_SPACES = 2;

interface TextInhalt {
  content: { type: "text"; text: string }[];
}

interface FehlerAntwort extends TextInhalt {
  isError: true;
}

interface NichtAngenommenAntwort extends TextInhalt {
  structuredContent: { accepted: false; merged_facts: 0 };
}

export function jsonText(value: unknown): string {
  return JSON.stringify(value, null, JSON_INDENT_SPACES);
}

export function text(content: unknown): TextInhalt {
  return {
    content: [{ type: "text", text: typeof content === "string" ? content : jsonText(content) }],
  };
}

export function errText(message: string): FehlerAntwort {
  return { content: [{ type: "text", text: message }], isError: true };
}

export function makeDateFormatter(dateLocale: string): (iso: string | number | Date) => string {
  return (iso: string | number | Date) =>
    new Date(iso).toLocaleString(dateLocale, {
      weekday: "short",
      day: "2-digit",
      month: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
}

export function notAccepted(message: string): NichtAngenommenAntwort {
  return {
    content: [{ type: "text", text: message }],
    structuredContent: { accepted: false, merged_facts: 0 },
  };
}
