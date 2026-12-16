import { METHOD_TOOL_RESULT } from "./nachrichten.ts";
import {
  DEFAULT_LOCALE,
  ERGEBNIS_SAETZE,
  ERGEBNIS_SCHLUESSEL,
  WIDGET_LABELS_META_KEY,
  WIDGET_LOCALE_META_KEY,
  WIDGET_SCHLUESSEL,
} from "./woerterbuch.ts";

type Beschriftungen = Record<string, string>;

interface BeschriftbarerKnoten {
  textContent: string | null;
  getAttribute(name: string): string | null;
}

interface Dokument {
  readyState: string;
  documentElement: { lang: string };
  querySelectorAll(selektor: string): Iterable<BeschriftbarerKnoten>;
  addEventListener(art: string, hoerer: () => void): void;
}

interface Nachricht {
  data?: unknown;
}

interface Uebersetzung {
  locale: string;
  uebersetze: (schluessel: string) => string;
  observe: (meta: unknown) => void;
  ERGEBNIS_SAETZE: typeof ERGEBNIS_SAETZE;
}

export interface Fenster {
  document: Dokument;
  addEventListener(art: string, hoerer: (ereignis: Nachricht | null) => void): void;
  HermesI18n?: Uebersetzung;
}

export function primaryLanguage(tag: string | null | undefined): string {
  return (tag ?? "").toLowerCase().split(/[-_]/)[0] ?? "";
}

export function knownLabels(candidate: unknown, keys: readonly string[]): Beschriftungen {
  const labels: Beschriftungen = {};
  if (typeof candidate !== "object" || candidate === null) return labels;
  const eigene = new Map<string, unknown>(Object.entries(candidate));
  for (const key of keys) {
    const wert = eigene.get(key);
    if (typeof wert === "string") labels[key] = wert;
  }
  return labels;
}

export function translate(labels: Beschriftungen, key: string): string {
  if (Object.prototype.hasOwnProperty.call(labels, key)) return labels[key] ?? key;
  return key;
}

function feld(wert: unknown, name: string): unknown {
  if (typeof wert !== "object" || wert === null) return undefined;
  return new Map<string, unknown>(Object.entries(wert)).get(name);
}

export function uebersetzungStarten(fenster: Fenster): void {
  const seite = fenster;
  const dokument = seite.document;
  let locale = DEFAULT_LOCALE;
  let callTag = locale;
  let labels: Beschriftungen = {};
  const schluessel = WIDGET_SCHLUESSEL.concat(ERGEBNIS_SCHLUESSEL);

  function uebersetze(key: string): string {
    return translate(labels, key);
  }

  function localizeDocument(): void {
    dokument.documentElement.lang = callTag;
    for (const knoten of dokument.querySelectorAll("[data-i18n]")) {
      knoten.textContent = uebersetze(knoten.getAttribute("data-i18n") ?? "");
    }
  }

  function observe(meta: unknown): void {
    const sprache = feld(meta, WIDGET_LOCALE_META_KEY);
    if (typeof sprache !== "string") return;
    callTag = sprache;
    locale = primaryLanguage(callTag) || DEFAULT_LOCALE;
    labels = knownLabels(feld(meta, WIDGET_LABELS_META_KEY), schluessel);
    if (seite.HermesI18n) seite.HermesI18n.locale = locale;
    localizeDocument();
  }

  seite.HermesI18n = { locale, uebersetze, observe, ERGEBNIS_SAETZE };
  if (dokument.readyState === "loading") dokument.addEventListener("DOMContentLoaded", localizeDocument);
  else localizeDocument();
  seite.addEventListener("message", (ereignis) => {
    const nachricht = ereignis?.data;
    if (feld(nachricht, "method") !== METHOD_TOOL_RESULT) return;
    observe(feld(feld(nachricht, "params"), "_meta"));
  });
}
