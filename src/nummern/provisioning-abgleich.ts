import { makeSingleFlight } from "../single-flight.ts";
import { PROVISIONING_JOB_STATUS } from "../begriffe/nummern.ts";
import { KYC_OUTBOUND_MIN } from "../begriffe/mandant.ts";
import { auftragHaltGrund } from "../store.js";

const FREMDER_AUFTRAG = "fremd";
const KEINE_LAGE: Besitzlage = { eigene: null, lebende: [] };

export interface Nummer {
  id: string;
  tenantId: string;
  e164: string | null;
  status: string;
  provider?: string;
  country?: string | undefined;
  providerNumberId?: string | null;
  providerAgentPhoneNumberId?: string | null;
  [feld: string]: unknown;
}

interface ProvisionZustand {
  numbers: Nummer[];
  [feld: string]: unknown;
}

export interface Bereitstellung {
  id: string;
  numberId: string;
  tenantId: string;
  idempotencyKey: string;
}

export interface Zustand extends ProvisionZustand {
  provisioningJobs: Bereitstellung[];
}

export interface Besitzlage {
  eigene: string | null;
  lebende: unknown[];
}

export interface FremderAuftrag {
  job: Bereitstellung;
  nummer: Nummer | null;
  instanz: string | null;
}

export interface Einteilbar extends Pick<Zustand, "numbers" | "provisioningJobs"> {
  tenants: unknown[];
}

export interface OffeneAuftraege {
  tenants: Einteilbar["tenants"];
  kandidaten: FremderAuftrag[];
}

interface AbgleichSpeicher {
  besitzLage?: () => Promise<Besitzlage>;
}

interface AbgleichBereiche {
  nummernkauf: {
    ladeFremdeOffeneAuftraege: (eigene: string | null) => Promise<OffeneAuftraege>;
    auftragMarkieren: (eingabe: { tenantId: string; jobId: string; status: string }) => Promise<void>;
    uebernimmAuftrag: (eingabe: { tenantId: string; jobId: string; alt: string | null; neu: string | null }) => Promise<boolean>;
  };
}

interface AbgleichDeps {
  store: AbgleichSpeicher;
  config: { provisioning: { provisioningEnabled: boolean; provisioningRedriveMaxAgeMs: number } };
  bereiche: AbgleichBereiche;
  classifyQueuedProvisioningJobs: (
    zustand: Einteilbar,
    eingabe: { nowMs: number; maxAgeMs: number; kycMinLevel: string },
  ) => { close: Bereitstellung[]; hold: { job: Bereitstellung; reason: string }[]; redrive: Bereitstellung[] };
  redriveProvisioningJobs: (jobs: Bereitstellung[]) => void;
  jetzt: () => number;
}

export function makeProvisioningAbgleich({
  store,
  config,
  bereiche,
  classifyQueuedProvisioningJobs,
  redriveProvisioningJobs,
  jetzt,
}: AbgleichDeps): () => Promise<void> {
    async function closeSettledProvisioningJobs(jobs: Bereitstellung[]) {
      for (const { tenantId, id } of jobs) {
        try {
          await bereiche.nummernkauf.auftragMarkieren({ tenantId, jobId: id, status: PROVISIONING_JOB_STATUS.DONE });
        } catch (fehler) {
          console.error(`[provision-reconcile] close: tenant=${tenantId}`, Reflect.get(Object(fehler), "message"));
        }
      }
    }

    const gemeldeterHalt = new Map<string, string>();

    function meldeHalt(job: Bereitstellung, grund: string) {
      if (gemeldeterHalt.get(job.id) === grund) return;
      gemeldeterHalt.set(job.id, grund);
      console.warn(
        `[provision-reconcile] hold job=${job.id} number=${job.numberId} tenant=${job.tenantId} grund=${grund}`,
      );
    }

    async function versuchtUebernahme(job: Bereitstellung, alt: string | null, lage: Besitzlage) {
      try {
        return await bereiche.nummernkauf.uebernimmAuftrag({ tenantId: job.tenantId, jobId: job.id, alt, neu: lage.eigene });
      } catch {
        console.error(`[provision-reconcile] Uebernahme fehlgeschlagen job=${job.id}`);
        return false;
      }
    }

    async function uebernehmbareAuftraege(jobs: Bereitstellung[], lage: Besitzlage, besitzer: Map<string, string | null>) {
      const frei: Bereitstellung[] = [];
      for (const job of jobs) {
        const alt = besitzer.get(job.id) ?? null;
        const grund = auftragHaltGrund(alt, lage);
        if (grund === FREMDER_AUFTRAG) {
          console.log(`[provision-reconcile] fremd job=${job.id}`);
          continue;
        }
        if (grund) {
          meldeHalt(job, grund);
          continue;
        }
        if (await versuchtUebernahme(job, alt, lage)) frei.push(job);
      }
      return frei;
    }

    async function reconcileOrphanedJobs() {
      const lage = (await store.besitzLage?.()) ?? KEINE_LAGE;
      const { tenants, kandidaten } = await bereiche.nummernkauf.ladeFremdeOffeneAuftraege(lage.eigene);
      const buckets = classifyQueuedProvisioningJobs(
        {
          tenants,
          provisioningJobs: kandidaten.map(({ job }) => job),
          numbers: kandidaten.flatMap(({ nummer }) => (nummer ? [nummer] : [])),
        },
        {
          nowMs: jetzt(),
          maxAgeMs: config.provisioning.provisioningRedriveMaxAgeMs,
          kycMinLevel: KYC_OUTBOUND_MIN,
        },
      );
      await closeSettledProvisioningJobs(buckets.close);
      const besitzer = new Map(kandidaten.map(({ job, instanz }) => [job.id, instanz]));
      for (const { job, reason } of buckets.hold)
        if (auftragHaltGrund(besitzer.get(job.id) ?? null, lage) !== FREMDER_AUFTRAG) meldeHalt(job, reason);
      redriveProvisioningJobs(await uebernehmbareAuftraege(buckets.redrive, lage, besitzer));
    }

    return makeSingleFlight(async () => {
      if (!config.provisioning.provisioningEnabled) return;
      try {
        await reconcileOrphanedJobs();
      } catch {
        console.error("[provision-reconcile] Abgleich der offenen Auftraege fehlgeschlagen");
      }
    });
}
