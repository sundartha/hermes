import { type GespeicherteNummer, type GespeicherterKunde, type Nummernauftrag, PROVISION_NUMBER_JOB, kaufSchluessel } from "../begriffe/eingang.ts";
import { PROVISION_REASON } from "../billing/eingang.ts";
import { makeKeyedChainMutex, fehler as ablehnung, ok, type Ergebnis } from "../utils/eingang.ts";
import type { NummernAblage } from "./nummern-ablage.ts";
import type { Zustand } from "./provisioning-abgleich.ts";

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
  nummernbild: (tenantId: string) => Promise<Zustand>;
  legeAuftragAn: (eingabe: JobEingabe & { jetztIso: string }) => Promise<Nummernauftrag>;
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
    bild: Zustand;
  }) => Promise<Monatsbilanz>;
  nachzuholendeMandanten: () => string[];
}

export interface Vergabe {
  queueProvisioning: (numberId: string, tenantId: string) => Promise<JobSpur>;
  settleDueNumberMonthMeters: (optionen?: { tenantId?: string | null }) => Promise<{ gebucht: number }>;
}

export interface VergabeDeps {
  store: Pick<NummernAblage, "aktiveNummern">;
  bereiche: { nummernkauf: VergabeNummernkauf };
  metering: VergabeMessung;
  stelleEin: (auftrag: Auftrag) => unknown;
  jetzt: () => number;
}

export function makeProvisioningVergabe({
  store,
  bereiche,
  metering,
  stelleEin,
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
      await stelleEin({ kind: PROVISION_NUMBER_JOB, payload: { numberId, tenantId }, idempotencyKey });
      return ok({ jobId: job.id });
    } catch (fehler) {
      console.error("[provision] Job-Spur fehlgeschlagen:", Reflect.get(Object(fehler), "message"));
      return ablehnung(PROVISION_REASON.PERSIST_ERROR);
    }
  }

  const monatslaufJeMandant = makeKeyedChainMutex();

  async function mandantenMitMonatslauf(tenantId: string | null): Promise<string[]> {
    if (tenantId !== null) return [tenantId];
    const aktive = (await store.aktiveNummern()).map((nummer) => nummer.tenantId);
    return [...new Set([...aktive, ...metering.nachzuholendeMandanten()])];
  }

  async function bucheMonateFuer(tenantId: string, nowIso: string): Promise<Monatsbilanz> {
    try {
      return await monatslaufJeMandant(tenantId, async () =>
        metering.recordDueNumberMonthMeters({ nowIso, tenantId, bild: await bereiche.nummernkauf.nummernbild(tenantId) }),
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
      for (const kunde of await mandantenMitMonatslauf(tenantId)) {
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
  | { reason: "redrive"; numberId: string; jobId: string; job: Nummernauftrag }
  | { reason?: undefined; number: GespeicherteNummer }
>;

type Triggerergebnis = Ergebnis<{ reason: string; numberId: string; jobId?: string }>;

type Kaufentscheid = Ergebnis<{ numberId: string; job?: Nummernauftrag | undefined; wiederaufnahme: boolean }>;

interface Anlage {
  tenantId: string;
  number: GespeicherteNummer;
  hoechstens: number;
  auftrag: { idempotencyKey: string; jetztIso: string } | null;
}

export interface AusloeserNummernkauf {
  kaufbild: (tenantId: string) => Promise<Zustand>;
  legeNummerAn: (eingabe: Anlage) => Promise<Ergebnis<{ job: Nummernauftrag | null }, "mandant">>;
}

export interface Ausloeser {
  triggerTenantProvisioning: (tenantId: string) => Promise<Triggerergebnis>;
}

export interface AusloeserDeps extends Pick<Vergabe, "settleDueNumberMonthMeters"> {
  config: {
    provisioning: {
      maxNumbersPerTenant: number;
      provisioningEnabled: boolean;
      provisioningRedriveMaxAgeMs: number;
    };
  };
  store: { kunde: (tenantId: string) => Promise<Pick<GespeicherterKunde, "country">> };
  bereiche: { nummernkauf: AusloeserNummernkauf };
  resolveProvisionRetry: (
    zustand: Zustand,
    eingabe: { tenantId: string; maxNumbersPerTenant: number; tenantCountry: string | null | undefined },
  ) => Wiederaufnahme;
  audit: (aktion: string, kennung: string | null, detail: string) => unknown;
  reiheKaufEin: (job: Nummernauftrag) => unknown;
  redriveProvisioningJobs: (jobs: Nummernauftrag[]) => void;
  runProvisioningDrainExclusive: () => Promise<unknown>;
  jetzt: () => number;
}

export function makeProvisioningAusloeser({
  config,
  store,
  bereiche,
  resolveProvisionRetry,
  audit,
  settleDueNumberMonthMeters,
  reiheKaufEin,
  redriveProvisioningJobs,
  runProvisioningDrainExclusive,
  jetzt,
}: AusloeserDeps): Ausloeser {
  async function bucheNummer(tenantId: string, number: GespeicherteNummer): Promise<Kaufentscheid> {
    const auftrag = config.provisioning.provisioningEnabled
      ? { idempotencyKey: kaufSchluessel(number.id), jetztIso: new Date(jetzt()).toISOString() }
      : null;
    const gebucht = await bereiche.nummernkauf.legeNummerAn({
      tenantId,
      number,
      hoechstens: Math.min(1, config.provisioning.maxNumbersPerTenant),
      auftrag,
    });
    if (!gebucht.ok) return ablehnung(PROVISION_REASON.ALREADY_PROVISIONED);
    return ok({ numberId: number.id, job: gebucht.wert.job ?? undefined, wiederaufnahme: false });
  }

  async function entscheideKauf(tenantId: string): Promise<Kaufentscheid> {
    const bild = await bereiche.nummernkauf.kaufbild(tenantId);
    const { country: tenantCountry } = await store.kunde(tenantId);
    const retry = resolveProvisionRetry(bild, {
      tenantId,
      tenantCountry,
      maxNumbersPerTenant: config.provisioning.maxNumbersPerTenant,
    });
    if (!retry.ok) return ablehnung(retry.fehler);
    if (retry.wert.reason !== PROVISION_REASON.REDRIVE) return bucheNummer(tenantId, retry.wert.number);
    return ok({ numberId: retry.wert.numberId, job: retry.wert.job, wiederaufnahme: true });
  }

  async function reiheNeuenKaufEin(job: Nummernauftrag | undefined): Promise<Ergebnis<{ jobId: string }>> {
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
