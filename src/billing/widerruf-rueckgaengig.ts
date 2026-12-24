import { KUNDENZUSTAND } from "../begriffe/abrechnung.ts";
import { safeEqual } from "../util.ts";
import { jetztDatum } from "../utils/zeitquelle.ts";
import type { GespeicherterWiderruf, WiderrufAblage } from "./widerruf-ablage.ts";
import type { Widerruf } from "./widerruf-erklaerung.ts";
import { vertragsLage, type ZustellDienste } from "./widerruf-zustellung.ts";

const SCHLUESSEL_FORM = /^(\d{1,18})\.([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/;

export type Ruecknahme =
  | { ausgang: "unbekannt" }
  | { ausgang: "beendet"; widerruf: Widerruf }
  | { ausgang: "rueckgaengig"; widerruf: Widerruf; neu: boolean };

async function zumSchluessel(ablage: WiderrufAblage, schluessel: string): Promise<GespeicherterWiderruf | null> {
  const [, id, uuid] = SCHLUESSEL_FORM.exec(schluessel) ?? [];
  if (id === undefined) return null;
  const gespeichert = await ablage.lesen(id);
  return gespeichert && safeEqual(uuid, gespeichert.widerruf.rueckgaengigSchluessel) ? gespeichert : null;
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
