import { z } from "zod";

const HEBT_KUENDIGUNG_AUF = z.boolean().default(false);
const NACH_OBEN = z.enum(["plus", "business"]).default("business");
const NACH_UNTEN = z.enum(["starter", "plus"]).default("starter");
export const HOEHERER_TARIF = z.object({ plan: NACH_OBEN }).default({});
export const HERABSTUFUNG = z.object({ plan: NACH_UNTEN, liftsCancellation: HEBT_KUENDIGUNG_AUF }).default({});
export const HOCHSTUFUNG = z.object({ plan: NACH_OBEN, prorationDate: z.number().int(), liftsCancellation: HEBT_KUENDIGUNG_AUF });

const CENTS = z.number().int().nonnegative();
export const ZAHLUNGSMITTEL_AUFTRAG = z.object({
  setupIntentId: z.string().regex(/^seti_\w+$/),
  announcedCents: CENTS.default(0),
});
