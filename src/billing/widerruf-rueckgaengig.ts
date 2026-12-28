import { KUNDENZUSTAND } from "../begriffe/eingang.ts";
import { safeEqual, jetztDatum } from "../utils/eingang.ts";
import type { GespeicherterWiderruf, WiderrufAblage } from "./widerruf-ablage.ts";
import type { Widerruf } from "./widerruf-erklaerung.ts";
import { zerlegeSchluessel } from "./widerruf-eingaben.ts";
import { vertragsLage, type ZustellDienste } from "./widerruf-zustellung.ts";

export type Ruecknahme =
  | { ausgang: "unbekannt" }
  | { ausgang: "beendet"; widerruf: Widerruf }
  | { ausgang: "rueckgaengig"; widerruf: Widerruf; neu: boolean };

async function zumSchluessel(ablage: WiderrufAblage, schluessel: string): Promise<GespeicherterWiderruf | null> {
  const teile = zerlegeSchluessel(schluessel);
  if (!teile) return null;
  const gespeichert = await ablage.lesen(teile.id);
  return gespeichert && safeEqual(teile.uuid, gespeichert.widerruf.rueckgaengigSchluessel) ? gespeichert : null;
}

export async function nimmZurueck(dienste: ZustellDienste, schluessel: string): Promise<Ruecknahme> {
  const gespeichert = await zumSchluessel(dienste.ablage, schluessel);
  if (!gespeichert) return { ausgang: "unbekannt" };
  const { widerruf, rueckgaengig } = gespeichert;
  if (rueckgaengig) return { ausgang: "rueckgaengig", widerruf, neu: false };
  const lage = await vertragsLage(dienste, widerruf.email);
  if (lage?.zustand === KUNDENZUSTAND.BEENDET) return { ausgang: "beendet", widerruf };
  const neu = await dienste.ablage.alsRueckgaengigMerken(widerruf.id, jetztDatum());
  return { ausgang: "rueckgaengig", widerruf, neu };
}
