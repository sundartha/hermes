import { texteFuer, type Bestand } from "../anrufe/texte-erzeugen.ts";
import { WIDGET_LABELS_META_KEY, WIDGET_SCHLUESSEL } from "../ui/widget-i18n.js";

const WIDGET_BESTAND: Bestand = { name: "widget", schluessel: WIDGET_SCHLUESSEL };

export async function beschriftungenMeta(sprache: unknown): Promise<Record<string, Record<string, string>>> {
  const texte = await texteFuer(WIDGET_BESTAND, sprache);
  return texte ? { [WIDGET_LABELS_META_KEY]: texte } : {};
}
