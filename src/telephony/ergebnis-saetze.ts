import {
  ERGEBNIS_BESTAND,
  anrufsprache,
  ergebnisGrundSatz,
  grundSatzAusTexten,
  terminSatz,
  terminSatzAusTexten,
  type FremdTexte,
} from "../i18n/ergebnis-zustand-texte.ts";
import { ergebnisZustand, terminLage } from "./ergebnis-zustand.ts";

type AnrufSicht = Parameters<typeof ergebnisZustand>[0] & { language?: string | undefined };

export type FremdeTexte = (bestand: typeof ERGEBNIS_BESTAND, sprache: string) => Promise<FremdTexte | null>;

const mitLeerzeichen = (teile: (string | null)[]): string | null => teile.filter(Boolean).join(" ") || null;

export async function grundUndTerminSatz(call: AnrufSicht, fremdeTexte: FremdeTexte): Promise<string | null> {
  const sprache = anrufsprache(call);
  const grund = ergebnisZustand(call).result_reason;
  const lage = terminLage(call);
  if (sprache.eigen) return mitLeerzeichen([ergebnisGrundSatz(sprache.sprache, grund), terminSatz(sprache.sprache, lage)]);
  const texte = await fremdeTexte(ERGEBNIS_BESTAND, sprache.code);
  if (!texte) return null;
  return mitLeerzeichen([grundSatzAusTexten(texte, grund), terminSatzAusTexten(texte, sprache.code, lage)]);
}
