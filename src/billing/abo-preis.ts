import { z } from "zod";
import { MS_PER_SECOND } from "../utils/eingang.ts";
import { RECHNUNGSZEILE, monatszeileAus, nachRabatt } from "./wechselgutschrift.ts";

const RECHNUNG = z.object({ lines: z.object({ data: z.array(RECHNUNGSZEILE).min(1) }) });
const KAUFRECHNUNG = RECHNUNG.extend({
  billing_reason: z.literal("subscription_create"),
  amount_due: z.number().int(),
});

export interface Kaufbetraege {
  einrichtungCents: number;
  heuteCents: number;
}

export function kaufbetraegeAus(rechnung: unknown): Kaufbetraege | null {
  const gelesen = KAUFRECHNUNG.safeParse(rechnung);
  if (!gelesen.success) return null;
  const { amount_due: heuteCents, lines } = gelesen.data;
  const einmalig = lines.data.filter(({ parent }) => !parent?.subscription_item_details);
  return { einrichtungCents: einmalig.reduce((summe, zeile) => summe + nachRabatt(zeile), 0), heuteCents };
}

interface Abopreis {
  listenpreisCents: number | null;
  periodenbeginn: number | null;
}

export function monatCentsAus(rechnung: unknown, { listenpreisCents, periodenbeginn }: Abopreis): number | null {
  const gelesen = RECHNUNG.safeParse(rechnung);
  if (!gelesen.success || periodenbeginn == null) return null;
  const zeile = monatszeileAus(gelesen.data.lines.data, periodenbeginn);
  return zeile?.amount === listenpreisCents ? nachRabatt(zeile) : null;
}

export interface Rabattstand {
  listenpreisCents: number | null;
  monatCents: number | null;
  rabattEnden: readonly (number | null)[];
  periodenende: number | null;
}

export interface Monatspreis {
  preisCents: number | null;
  danachCents?: number;
  rabattBis?: string;
}

function laufendeRabatte({ rabattEnden, periodenende }: Rabattstand): (number | null)[] {
  return rabattEnden.filter((ende) => ende == null || ende > (periodenende ?? 0));
}

export function preisNachRabatt(stand: Rabattstand): Monatspreis {
  const { listenpreisCents, monatCents } = stand;
  const laufende = laufendeRabatte(stand);
  if (listenpreisCents == null) return { preisCents: null };
  if (monatCents == null) return { preisCents: laufende.length > 0 ? null : listenpreisCents };
  if (monatCents >= listenpreisCents) return { preisCents: listenpreisCents };
  if (laufende.length === 0) return { preisCents: monatCents, danachCents: listenpreisCents };
  const enden = laufende.filter((ende) => ende != null);
  if (enden.length === 0) return { preisCents: monatCents };
  return { preisCents: monatCents, danachCents: listenpreisCents, rabattBis: new Date(Math.min(...enden) * MS_PER_SECOND).toISOString() };
}

export function preisAbNaechsterAbbuchung(stand: Rabattstand): Monatspreis {
  const { listenpreisCents, monatCents } = stand;
  if (laufendeRabatte(stand).length === 0) return { preisCents: listenpreisCents };
  const rabattNochNichtBerechnet = listenpreisCents != null && monatCents != null && monatCents >= listenpreisCents;
  return rabattNochNichtBerechnet ? { preisCents: null } : preisNachRabatt(stand);
}
