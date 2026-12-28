import { ansichtFuer, ueberschrift, type Lage } from "./ansichten.ts";
import type { Anzeige } from "./anzeige.ts";

export function zeigeUeberschrift(anzeige: Anzeige, lage: Lage): void {
  const { satz, mitName, betont } = ueberschrift(lage);
  const phase = anzeige.element("[data-hud-phase]");
  if (satz && mitName) anzeige.feldVon(phase).schreibe(null, anzeige.uebersetze(satz).split("{name}").join(lage.name));
  else anzeige.feldVon(phase).schreibe(satz);
  const hervorgehoben = anzeige.element("[data-hud-em]");
  if (betont) anzeige.feldVon(hervorgehoben).schreibe(betont);
  else anzeige.feldVon(hervorgehoben).schreibe(null, "");
}

export function zeigeKopf(anzeige: Anzeige, lage: Lage): void {
  const karte = anzeige.element(".w");
  const ansicht = ansichtFuer(lage.status);
  if (karte && ansicht) karte.className = "w ph-" + ansicht.phase;
  zeigeUeberschrift(anzeige, lage);
}
