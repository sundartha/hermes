import type { Bestand, Texterzeugung } from "../anrufe/eingang.ts";
import { ergebnisVorbefuellung } from "../i18n/ergebnis-zustand-texte.ts";
import { spracheVon } from "../i18n/sprache.ts";
import {
  ERGEBNIS_SAETZE,
  ERGEBNIS_SCHLUESSEL,
  WIDGET_LABELS_META_KEY,
  WIDGET_LOCALE_META_KEY,
  WIDGET_SCHLUESSEL,
} from "../ui/widgets/gemeinsam/woerterbuch.ts";

const WIDGET_BESTAND: Bestand = { name: "widget", schluessel: WIDGET_SCHLUESSEL };
const ERGEBNIS_BESTAND: Bestand = {
  name: "ergebnis",
  schluessel: ERGEBNIS_SCHLUESSEL,
  vorbefuellt: ergebnisVorbefuellung(ERGEBNIS_SAETZE),
};

export async function anzeigeSpracheMeta(texte: Texterzeugung, angabe: unknown): Promise<Record<string, unknown>> {
  const sprache = spracheVon(angabe);
  const [widget, ergebnis] = await Promise.all([
    texte.texteFuer(WIDGET_BESTAND, sprache),
    texte.texteFuer(ERGEBNIS_BESTAND, sprache),
  ]);
  const beschriftungen = { ...widget, ...ergebnis };
  return { [WIDGET_LOCALE_META_KEY]: sprache, ...(widget || ergebnis ? { [WIDGET_LABELS_META_KEY]: beschriftungen } : {}) };
}
