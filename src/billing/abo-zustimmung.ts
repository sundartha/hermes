import { agbZustimmungText, widerrufZustimmungText } from "../i18n/eingang.ts";
import { zustimmungMitAgb, type AboZustimmung } from "./agb-zustimmung.ts";
import { RECHTSTEXTE } from "./rechtstexte.ts";

export function aboZustimmung(sprache: "de" | "en"): AboZustimmung {
  return zustimmungMitAgb({
    satz: agbZustimmungText(sprache),
    kennung: RECHTSTEXTE[sprache].agb.kennung,
    widerruf: widerrufZustimmungText(sprache),
  });
}
