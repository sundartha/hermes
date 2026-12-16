import { aboAbgleichen, type AbgleichAbhaengigkeiten } from "./abo-abgleich.ts";
import { KUNDENZUSTAND } from "./kundenzustand.ts";

interface Logger {
  warn: (message: string) => void;
}

const fehlertext = (err: unknown): string => (err instanceof Error ? err.message : String(err));

interface Bereiche {
  abgleich: { stripeKandidaten: () => Promise<{ id: string; stripeSubscriptionId: string }[]> };
}

async function bereicheVon(store: { load: () => unknown }): Promise<Bereiche> {
  const { speicherBereiche } = await import("../store.js");
  return speicherBereiche(store);
}

export async function runStripeSubscriptionReconcile({
  store,
  abgleichDeps,
  logger = console,
}: {
  store: { load: () => unknown };
  abgleichDeps: AbgleichAbhaengigkeiten["deps"];
  logger?: Logger;
}): Promise<{ checked: number; healed: number; errors: number }> {
  const bereiche = await bereicheVon(store);
  const candidates = await bereiche.abgleich.stripeKandidaten();
  let healed = 0;
  let errors = 0;
  for (const tenant of candidates) {
    try {
      const abgleich = await aboAbgleichen({ tenant: tenant.id, deps: abgleichDeps });
      if (abgleich.stripeFehler) {
        logger.warn(`[stripe-reconcile] Abgleich fehlgeschlagen tenant=${tenant.id}: Stripe nicht erreichbar`);
        errors++;
      } else if (abgleich.ergebnis === KUNDENZUSTAND.BEENDET) {
        logger.warn(`[stripe-reconcile] Abo bei Stripe beendet, Tenant nicht suspendiert (verlorener Webhook) -> geheilt tenant=${tenant.id}`);
        healed++;
      }
    } catch (err) {
      logger.warn(`[stripe-reconcile] Abgleich fehlgeschlagen tenant=${tenant.id}: ${fehlertext(err)}`);
      errors++;
    }
  }
  return { checked: candidates.length, healed, errors };
}
