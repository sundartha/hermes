import { kundenzustandAus, KUNDENZUSTAND } from "./kundenzustand.ts";
import { tarifZuPreis } from "./subscribe.ts";
import { nacheinanderJeSchluessel, type SperreStore } from "./abrechnungs-sperre.ts";
import { fehlerText } from "../utils/fehler-text.ts";
import { monthsForward } from "../utils/month.ts";
import { jetztDatum } from "../utils/zeitquelle.ts";

export const KONTO_LOESCHFRIST_MONATE = 12;
const ISO_ZEIT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;
const AUDIT_AKTION = "konto_geloescht_nach_frist";

function lesbar(suspendedAt: unknown): Date | null {
  if (typeof suspendedAt !== "string" || !ISO_ZEIT.test(suspendedAt)) return null;
  const zeit = new Date(suspendedAt);
  return Number.isNaN(zeit.getTime()) ? null : zeit;
}

export function fristAbgelaufen(suspendedAt: unknown, jetzt: Date): boolean {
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
    kontoLoeschKandidaten: () => Promise<{ id: string; suspendedAt: unknown }[]>;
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
  log?: Pick<Console, "log" | "warn" | "error">;
}

type Anlass = "uebersprungen" | "geloescht";

async function pruefenUndLoeschen(id: string, geprueft: string, { store, billing, config, workos, auditStore, log = console }: Abhaengigkeiten): Promise<Anlass> {
  const stand = await store.kontoLoeschStand(id);
  if (!stand?.stripeCustomerId || stand.suspendedAt !== geprueft) return "uebersprungen";
  const abos = await billing.listCustomerSubscriptions(stand.stripeCustomerId);
  const zustand = kundenzustandAus(abos, { tarifZuPreis: tarifZuPreis(config), kennungInKopie: stand.stripeSubscriptionId });
  if (zustand.ergebnis !== KUNDENZUSTAND.BEENDET) return "uebersprungen";
  if ((await billing.listOpenCheckoutSessions(stand.stripeCustomerId)).length > 0) return "uebersprungen";
  for (const kennung of stand.workosKennungen) await workos.deleteUser(kennung);
  if (!(await store.kontoLoeschen(id, geprueft))) {
    log.warn(`[konto-loeschen] tenant=${id} grund=nach_workos_nicht_mehr_loeschbar`);
    return "uebersprungen";
  }
  await auditStore.record({ actorSub: "system", tenantId: id, action: AUDIT_AKTION, detail: `frist_monate=${String(KONTO_LOESCHFRIST_MONATE)}` });
  return "geloescht";
}

export async function runKontoLoeschLauf(deps: Abhaengigkeiten): Promise<void> {
  const { store, log = console } = deps;
  const jetzt = jetztDatum();
  for (const { id, suspendedAt } of await store.kontoLoeschKandidaten()) {
    try {
      if (!lesbar(suspendedAt)) {
        log.warn(`[konto-loeschen] tenant=${id} grund=suspended_at_unlesbar`);
        continue;
      }
      if (!fristAbgelaufen(suspendedAt, jetzt)) continue;
      const anlass = await nacheinanderJeSchluessel(store, `checkout:${id}`, () =>
        nacheinanderJeSchluessel(store, `abgleich:${id}`, () => pruefenUndLoeschen(id, String(suspendedAt), deps)),
      );
      if (anlass === "geloescht") log.log(`[konto-loeschen] tenant=${id} geloescht`);
    } catch (fehler) {
      log.error(`[konto-loeschen] tenant=${id} grund=${fehlerText(fehler)}`);
    }
  }
}
