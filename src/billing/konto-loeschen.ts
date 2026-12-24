import { kundenzustandAus, KUNDENZUSTAND } from "./kundenzustand.ts";
import { tarifZuPreis } from "./subscribe.ts";
import { nacheinanderJeSchluessel, type SperreStore } from "./abrechnungs-sperre.ts";
import { fehlerText } from "../utils/fehler-text.ts";
import { monthsForward } from "../utils/month.ts";
import { jetztDatum } from "../utils/zeitquelle.ts";

export const KONTO_LOESCHFRIST_MONATE = 12;
const AUDIT_AKTION = "konto_geloescht_nach_frist";

function lesbar(suspendedAt: string): Date | null {
  const zeit = new Date(suspendedAt);
  return zeit.toJSON() === suspendedAt ? zeit : null;
}

export function fristAbgelaufen(suspendedAt: string, jetzt: Date): boolean {
  const seit = lesbar(suspendedAt);
  return seit !== null && jetzt.getTime() >= monthsForward(seit, KONTO_LOESCHFRIST_MONATE).getTime();
}

interface Stand {
  suspendedAt: string;
  stripeCustomerId: string | null;
  stripeSubscriptionId: string | null;
  workosKennungen: string[];
}

interface Abhaengigkeiten {
  store: SperreStore & {
    kontoLoeschKandidaten: () => Promise<{ id: string; suspendedAt: string }[]>;
    kontoLoeschStand: (tenantId: string) => Promise<Stand | null>;
    kontoLoeschen: (tenantId: string, suspendedAt: string) => Promise<boolean>;
  };
  billing: {
    listCustomerSubscriptions: (customerId: string) => Promise<unknown[]>;
    listOpenCheckoutSessions: (customerId: string) => Promise<unknown[]>;
  };
  config: Parameters<typeof tarifZuPreis>[0];
  workos: { deleteUser: (kennung: string) => Promise<unknown> };
  auditStore: {
    record: (eintrag: { actorSub: string; tenantId: string; action: string; detail: string }) => Promise<unknown>;
  };
}

async function pruefenUndLoeschen(id: string, geprueft: string, { store, billing, config, workos, auditStore }: Abhaengigkeiten): Promise<void> {
  const stand = await store.kontoLoeschStand(id);
  if (!stand?.stripeCustomerId || stand.suspendedAt !== geprueft) return;
  if ((await billing.listOpenCheckoutSessions(stand.stripeCustomerId)).length > 0) return;
  const abos = await billing.listCustomerSubscriptions(stand.stripeCustomerId);
  const zustand = kundenzustandAus(abos, { tarifZuPreis: tarifZuPreis(config), kennungInKopie: stand.stripeSubscriptionId });
  if (zustand.ergebnis !== KUNDENZUSTAND.BEENDET) return;
  for (const kennung of stand.workosKennungen) await workos.deleteUser(kennung);
  if (!(await store.kontoLoeschen(id, geprueft))) {
    console.warn(`[konto-loeschen] tenant=${id} grund=nach_workos_nicht_mehr_loeschbar`);
    return;
  }
  await auditStore.record({ actorSub: "system", tenantId: id, action: AUDIT_AKTION, detail: `frist_monate=${String(KONTO_LOESCHFRIST_MONATE)}` });
  console.log(`[konto-loeschen] tenant=${id} geloescht`);
}

export async function runKontoLoeschLauf(deps: Abhaengigkeiten): Promise<void> {
  const { store } = deps;
  const jetzt = jetztDatum();
  for (const { id, suspendedAt } of await store.kontoLoeschKandidaten()) {
    try {
      if (!lesbar(suspendedAt)) {
        console.warn(`[konto-loeschen] tenant=${id} grund=suspended_at_unlesbar`);
        continue;
      }
      if (!fristAbgelaufen(suspendedAt, jetzt)) continue;
      await nacheinanderJeSchluessel(store, `checkout:${id}`, () =>
        nacheinanderJeSchluessel(store, `abgleich:${id}`, () => pruefenUndLoeschen(id, suspendedAt, deps)),
      );
    } catch (fehler) {
      console.error(`[konto-loeschen] tenant=${id} grund=${fehlerText(fehler)}`);
    }
  }
}
