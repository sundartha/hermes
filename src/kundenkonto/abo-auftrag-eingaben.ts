import { z } from "zod";

const HEBT_KUENDIGUNG_AUF = z.boolean().default(false);
export const STARTER_AUFTRAG = z.object({ liftsCancellation: HEBT_KUENDIGUNG_AUF }).default({});
export const PRO_AUFTRAG = z.object({ prorationDate: z.number().int(), liftsCancellation: HEBT_KUENDIGUNG_AUF });

const CENTS = z.number().int().nonnegative();
export const ZAHLUNGSMITTEL_AUFTRAG = z.object({
  setupIntentId: z.string().regex(/^seti_\w+$/),
  announcedCents: CENTS.default(0),
});
