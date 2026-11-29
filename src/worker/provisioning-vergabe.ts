import { PROVISION_NUMBER_JOB } from "../begriffe/nummern-vergabe.ts";
import { PROVISION_REASON } from "../billing/provision-outcome.ts";
import { fehler as ablehnung, ok, type Ergebnis } from "../utils/ergebnis.ts";
import type { Bereitstellung, Nummer, Zustand } from "./provisioning-abgleich.ts";

export interface Auftrag {
  kind: string;
  payload: unknown;
  idempotencyKey: string;
}

export interface JobEingabe {
  numberId: string;
  tenantId: string;
  idempotencyKey: string;
}

export type JobSpur = Ergebnis<{ jobId: string }>;

export interface VergabeNummernkauf {
  legeAuftragAn: (eingabe: JobEingabe & { number: Nummer; jetztIso: string }) => Promise<Bereitstellung | null>;
}

export interface VergabeMessung {
  recordDueNumberMonthMeters: (
    zustand: Zustand,
    eingabe: { nowIso: string; tenantId: string | null },
  ) => Promise<{ faellig: number; gebucht: number; ohnePreis: number; fehler: number }>;
}

export interface Vergabe {
  queueProvisioning: (numberId: string, tenantId: string) => Promise<JobSpur>;
  settleDueNumberMonthMeters: (optionen?: { tenantId?: string | null }) => Promise<{ gebucht: number }>;
}

interface VergabeSpeicher {
  withStoreLock: <T>(arbeit: () => Promise<T> | T) => Promise<T>;
  load: () => Zustand;
  save: () => void;
}

interface VergabeDeps {
  store: VergabeSpeicher;
  config: { billing: { paymentEnabled: boolean } };
  bereiche: { nummernkauf: VergabeNummernkauf };
  metering: VergabeMessung;
  findNumber: (zustand: Zustand, numberId: string) => Nummer | null;
  recordProvisioningJob: (zustand: Zustand, eingabe: JobEingabe) => Bereitstellung;
  einreihen: (auftrag: Auftrag) => unknown;
  jetzt: () => number;
}

export function makeProvisioningVergabe({
  store,
  config,
  bereiche,
  metering,
  findNumber,
  recordProvisioningJob,
  einreihen,
  jetzt,
}: VergabeDeps): Vergabe {
  async function jobAnlegen(zustand: Zustand, eingabe: JobEingabe) {
    const number = findNumber(zustand, eingabe.numberId);
    if (!number) return recordProvisioningJob(zustand, eingabe);
    const inDatenbank = await bereiche.nummernkauf.legeAuftragAn({
      ...eingabe,
      number,
      jetztIso: new Date(jetzt()).toISOString(),
    });
    if (!inDatenbank) return recordProvisioningJob(zustand, eingabe);
    const vorhanden = zustand.provisioningJobs.find((job) => job.idempotencyKey === eingabe.idempotencyKey);
    if (vorhanden) return vorhanden;
    zustand.provisioningJobs.push(inDatenbank);
    return inDatenbank;
  }

  async function queueProvisioning(numberId: string, tenantId: string): Promise<JobSpur> {
    const idempotencyKey = `provision_${numberId}`;
    return store
      .withStoreLock(async (): Promise<JobSpur> => {
        const zustand = store.load();
        const job = await jobAnlegen(zustand, { numberId, tenantId, idempotencyKey });
        store.save();
        return ok({ jobId: job.id });
      })
      .then(async (res) => {
        await einreihen({ kind: PROVISION_NUMBER_JOB, payload: { numberId }, idempotencyKey });
        return res;
      })
      .catch((fehler: unknown): JobSpur => {
        console.error("[provision] Job-Spur fehlgeschlagen:", Reflect.get(Object(fehler), "message"));
        return ablehnung(PROVISION_REASON.PERSIST_ERROR);
      });
  }

  async function settleDueNumberMonthMeters({ tenantId = null }: { tenantId?: string | null } = {}) {
    if (!config.billing.paymentEnabled) return { gebucht: 0 };
    try {
      const bilanz = await store.withStoreLock(() =>
        metering.recordDueNumberMonthMeters(store.load(), {
          nowIso: new Date(jetzt()).toISOString(),
          tenantId,
        }),
      );
      if (bilanz.faellig)
        console.log(
          `[number-month] faellig=${String(bilanz.faellig)} gebucht=${String(bilanz.gebucht)} ` +
            `ohne_preis=${String(bilanz.ohnePreis)} fehler=${String(bilanz.fehler)}`,
        );
      return { gebucht: bilanz.gebucht };
    } catch (fehler) {
      console.error("[number-month] Buchung fehlgeschlagen:", Reflect.get(Object(fehler), "message"));
      return { gebucht: 0 };
    }
  }

  return { queueProvisioning, settleDueNumberMonthMeters };
}
