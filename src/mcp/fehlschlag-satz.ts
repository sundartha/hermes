import { texteFuer } from "../anrufe/texte-erzeugen.ts";
import { ERGEBNIS_BESTAND, anrufsprache, fehlschlagSatzAusTexten } from "../i18n/ergebnis-zustand-texte.ts";

export async function fehlschlagSatzFremd(call: { language?: string | undefined; failureReason?: string | null }): Promise<string | null> {
  const sprache = anrufsprache(call);
  if (sprache.eigen) return null;
  const texte = await texteFuer(ERGEBNIS_BESTAND, sprache.code);
  return texte ? fehlschlagSatzAusTexten(texte, call.failureReason) : null;
}
