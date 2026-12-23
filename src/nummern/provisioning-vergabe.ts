import {
  GLOBAL_CAP_REASON,
  PROVISION_NUMBER_JOB,
  kaufSchluessel,
} from "../begriffe/nummern-vergabe.ts";
import { PROVISION_REASON } from "../billing/eingang.ts";
import { makeKeyedChainMutex } from "../chain-mutex.ts";
import { NUMBER_STATUS } from "../begriffe/nummern.ts";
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
  legeAuftragAn: (eingabe: JobEingabe & { jetztIso: string }) => Promise<Bereitstellung>;
}

interface Monatsbilanz {
  faellig: number;
  gebucht: number;
  ohnePreis: number;
  fehler: number;
  abgelehnt?: PromiseRejectedResult | undefined;
}

export interface VergabeMessung {
  recordDueNumberMonthMeters: (eingabe: {
    nowIso: string;
    tenantId: string;
    unterSperre: <T>(arbeit: (zustand: Zustand) => T) => Promise<T>;
  }) => Promise<Monatsbilanz>;
  nachzuholendeMandanten: () => string[];
}

export interface Vergabe {
  queueProvisioning: (numberId: string, tenantId: string) => Promise<JobSpur>;
  settleDueNumberMonthMeters: (optionen?: { tenantId?: string | null }) => Promise<{ gebucht: number }>;
}

interface VergabeSpeicher {
  withStoreLock: <T>(arbeit: () => Promise<T> | T) => Promise<T>;
  load: () => Zustand;
}

interface VergabeDeps {
  store: VergabeSpeicher;
  bereiche: { nummernkauf: VergabeNummernkauf };
  metering: VergabeMessung;
  einreihen: (auftrag: Auftrag) => unknown;
  jetzt: () => number;
}

export function makeProvisioningVergabe({
  store,
  bereiche,
  metering,
  einreihen,
  jetzt,
}: VergabeDeps): Vergabe {
  async function queueProvisioning(numberId: string, tenantId: string): Promise<JobSpur> {
    const idempotencyKey = kaufSchluessel(numberId);
    try {
      const job = await bereiche.nummernkauf.legeAuftragAn({
        numberId,
        tenantId,
        idempotencyKey,
        jetztIso: new Date(jetzt()).toISOString(),
      });
      await einreihen({ kind: PROVISION_NUMBER_JOB, payload: { numberId, tenantId }, idempotencyKey });
      return ok({ jobId: job.id });
    } catch (fehler) {
      console.error("[provision] Job-Spur fehlgeschlagen:", Reflect.get(Object(fehler), "message"));
      return ablehnung(PROVISION_REASON.PERSIST_ERROR);
    }
  }

  const monatslaufJeMandant = makeKeyedChainMutex();

  function mandantenMitMonatslauf(tenantId: string | null): string[] {
    if (tenantId !== null) return [tenantId];
    const { numbers } = store.load();
    const aktive = numbers.filter((nummer) => nummer.status === NUMBER_STATUS.ACTIVE).map((nummer) => nummer.tenantId);
    return [...new Set([...aktive, ...metering.nachzuholendeMandanten()])];
  }

  async function bucheMonateFuer(tenantId: string, nowIso: string): Promise<Monatsbilanz> {
    try {
      return await monatslaufJeMandant(tenantId, () =>
        metering.recordDueNumberMonthMeters({
          nowIso,
          tenantId,
          unterSperre: (arbeit) => store.withStoreLock(() => arbeit(store.load())),
        }),
      );
    } catch (fehler) {
      console.error("[number-month] Buchung fehlgeschlagen:", Reflect.get(Object(fehler), "message"));
      return { faellig: 0, gebucht: 0, ohnePreis: 0, fehler: 0 };
    }
  }

  async function bucheFaelligeMonate(tenantId: string | null): Promise<Monatsbilanz> {
    try {
      const nowIso = new Date(jetzt()).toISOString();
      const summe: Monatsbilanz = { faellig: 0, gebucht: 0, ohnePreis: 0, fehler: 0 };
      for (const kunde of mandantenMitMonatslauf(tenantId)) {
        const bilanz = await bucheMonateFuer(kunde, nowIso);
        summe.faellig += bilanz.faellig;
        summe.gebucht += bilanz.gebucht;
        summe.ohnePreis += bilanz.ohnePreis;
        summe.fehler += bilanz.fehler;
        summe.abgelehnt ??= bilanz.abgelehnt;
      }
      if (summe.faellig)
        console.log(
          `[number-month] faellig=${String(summe.faellig)} gebucht=${String(summe.gebucht)} ` +
            `ohne_preis=${String(summe.ohnePreis)} fehler=${String(summe.fehler)}`,
        );
      return summe;
    } catch (fehler) {
      console.error("[number-month] Buchung fehlgeschlagen:", Reflect.get(Object(fehler), "message"));
      return { faellig: 0, gebucht: 0, ohnePreis: 0, fehler: 0 };
    }
  }

  async function settleDueNumberMonthMeters({ tenantId = null }: { tenantId?: string | null } = {}) {
    const { gebucht, abgelehnt } = await bucheFaelligeMonate(tenantId);
    if (abgelehnt) throw abgelehnt.reason;
    return { gebucht };
  }

  return { queueProvisioning, settleDueNumberMonthMeters };
}

type Wiederaufnahme = Ergebnis<
  | { reason: "redrive"; numberId: string; jobId: string; job: Bereitstellung }
  | { reason?: undefined; number: Nummer }
>;

type Triggerergebnis = Ergebnis<{ reason: string; numberId: string; jobId?: string }>;

type Kaufentscheid = Ergebnis<{ numberId: string; job?: Bereitstellung | undefined; wiederaufnahme: boolean }>;

interface Anlage {
  tenantId: string;
  number: Nummer;
  hoechstens: number;
  plattformHoechstens: number;
  auftrag: { idempotencyKey: string; jetztIso: string } | null;
}

export interface AusloeserNummernkauf {
  ensureTenant: (tenantId: string) => Promise<unknown>;
  kaufbild: (tenantId: string) => Promise<Zustand>;
  legeNummerAn: (eingabe: Anlage) => Promise<{ ok: boolean; grund?: "mandant" | "plattform"; job?: Bereitstellung }>;
  vermerkeKauf: (tenantId: string, grund: string | null) => Promise<void>;
}

export interface Ausloeser {
  triggerTenantProvisioning: (tenantId: string) => Promise<Triggerergebnis>;
}

export interface AusloeserDeps extends Pick<Vergabe, "settleDueNumberMonthMeters"> {
  config: {
    provisioning: {
      maxNumbers: number;
      maxNumbersPerTenant: number;
      provisioningEnabled: boolean;
      provisioningRedriveMaxAgeMs: number;
    };
  };
  bereiche: {
    nummernkauf: AusloeserNummernkauf;
    mandantProfil: { tenantGeo: (tenantId: string) => Promise<{ country: string | null | undefined }> };
  };
  resolveProvisionRetry: (
    zustand: Zustand,
    eingabe: { tenantId: string; maxNumbers: number; maxNumbersPerTenant: number; tenantCountry: string | null | undefined },
  ) => Wiederaufnahme;
  audit: (aktion: string, kennung: string | null, detail: string) => unknown;
  reiheKaufEin: (job: Bereitstellung) => unknown;
  redriveProvisioningJobs: (jobs: Bereitstellung[]) => void;
  runProvisioningDrainExclusive: () => Promise<unknown>;
  jetzt: () => number;
}

export function makeProvisioningAusloeser({
  config,
  bereiche,
  resolveProvisionRetry,
  audit,
  settleDueNumberMonthMeters,
  reiheKaufEin,
  redriveProvisioningJobs,
  runProvisioningDrainExclusive,
  jetzt,
}: AusloeserDeps): Ausloeser {
  async function bucheNummer(tenantId: string, number: Nummer): Promise<Kaufentscheid> {
    const auftrag = config.provisioning.provisioningEnabled
      ? { idempotencyKey: kaufSchluessel(number.id), jetztIso: new Date(jetzt()).toISOString() }
      : null;
    const gebucht = await bereiche.nummernkauf.legeNummerAn({
      tenantId,
      number,
      hoechstens: Math.min(1, config.provisioning.maxNumbersPerTenant),
      plattformHoechstens: config.provisioning.maxNumbers,
      auftrag,
    });
    if (gebucht.grund === "mandant") return ablehnung(PROVISION_REASON.ALREADY_PROVISIONED);
    if (gebucht.grund === "plattform") return ablehnung(GLOBAL_CAP_REASON);
    return ok({ numberId: number.id, job: gebucht.job, wiederaufnahme: false });
  }

  async function entscheideKauf(tenantId: string): Promise<Kaufentscheid> {
    const bild = await bereiche.nummernkauf.kaufbild(tenantId);
    const { country: tenantCountry } = await bereiche.mandantProfil.tenantGeo(tenantId);
    const retry = resolveProvisionRetry(bild, {
      tenantId,
      tenantCountry,
      maxNumbers: config.provisioning.maxNumbers,
      maxNumbersPerTenant: config.provisioning.maxNumbersPerTenant,
    });
    if (!retry.ok) {
      if (retry.fehler === GLOBAL_CAP_REASON) await bereiche.nummernkauf.vermerkeKauf(tenantId, GLOBAL_CAP_REASON);
      return ablehnung(retry.fehler);
    }
    if (retry.wert.reason !== PROVISION_REASON.REDRIVE) return bucheNummer(tenantId, retry.wert.number);
    return ok({ numberId: retry.wert.numberId, job: retry.wert.job, wiederaufnahme: true });
  }

  async function reiheNeuenKaufEin(job: Bereitstellung | undefined): Promise<Ergebnis<{ jobId: string }>> {
    try {
      if (!job) throw new Error("Nummer ohne Auftrag angelegt");
      await reiheKaufEin(job);
      return ok({ jobId: job.id });
    } catch (fehler) {
      console.error("[provision] Einreihen fehlgeschlagen:", Reflect.get(Object(fehler), "message"));
      return ablehnung(PROVISION_REASON.PERSIST_ERROR);
    }
  }

  async function triggerTenantProvisioning(tenantId: string): Promise<Triggerergebnis> {
    await bereiche.nummernkauf.ensureTenant(tenantId);
    await settleDueNumberMonthMeters({ tenantId }).catch((fehler: unknown) => {
      console.error("[number-month]", Reflect.get(Object(fehler), "message"));
    });
    const kauf = await entscheideKauf(tenantId).catch((fehler: unknown): Kaufentscheid => {
      console.error(
        "[webhook-provision] Persistenz fehlgeschlagen:",
        Reflect.get(Object(fehler), "message"),
      );
      return ablehnung(PROVISION_REASON.PERSIST_ERROR);
    });
    if (!kauf.ok) {
      if (kauf.fehler !== PROVISION_REASON.ALREADY_PROVISIONED)
        audit("webhook_provision_skipped", null, `tenant=${tenantId} grund=${kauf.fehler}`);
      return ablehnung(kauf.fehler);
    }
    const { numberId, job, wiederaufnahme } = kauf.wert;
    if (!config.provisioning.provisioningEnabled) return ok({ reason: PROVISION_REASON.DRY_RUN, numberId });
    if (wiederaufnahme && job) {
      redriveProvisioningJobs([job]);
      return ok({ reason: PROVISION_REASON.REDRIVE, numberId, jobId: job.id });
    }
    const eingereiht = await reiheNeuenKaufEin(job);
    if (!eingereiht.ok) return ablehnung(eingereiht.fehler);
    runProvisioningDrainExclusive().catch((fehler: unknown) => {
      console.error("[provision-drain]", Reflect.get(Object(fehler), "message"));
    });
    return ok({ reason: PROVISION_REASON.QUEUED, numberId, jobId: eingereiht.wert.jobId });
  }

  return { triggerTenantProvisioning };
}
