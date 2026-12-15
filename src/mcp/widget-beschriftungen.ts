import { texteFuer, type Bestand } from "../anrufe/texte-erzeugen.ts";
import { spracheVon } from "../i18n/sprache.ts";
import { WIDGET_LABELS_META_KEY, WIDGET_LOCALE_META_KEY, WIDGET_SCHLUESSEL } from "../ui/widget-i18n.js";

const WIDGET_BESTAND: Bestand = { name: "widget", schluessel: WIDGET_SCHLUESSEL };

export async function anzeigeSpracheMeta(angabe: unknown): Promise<Record<string, unknown>> {
  const sprache = spracheVon(angabe);
  const texte = await texteFuer(WIDGET_BESTAND, sprache);
  return { [WIDGET_LOCALE_META_KEY]: sprache, ...(texte ? { [WIDGET_LABELS_META_KEY]: texte } : {}) };
}
