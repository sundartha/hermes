import { z } from "zod";
import { RECHNUNGSZEILE, nachRabatt } from "./wechselgutschrift.ts";

const KAUFRECHNUNG = z.object({
  billing_reason: z.literal("subscription_create"),
  amount_due: z.number().int(),
  lines: z.object({ data: z.array(RECHNUNGSZEILE).min(1) }),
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
