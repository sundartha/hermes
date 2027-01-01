import { PROVIDER, kaufSchluessel, type BekannteNummer, type GespeicherteNummer, type Mandant, type Nummernauftrag } from "../begriffe/eingang.ts";
import { ok, type Ergebnis } from "../utils/eingang.ts";
import type { Nummernbild } from "./nummern-regeln.ts";
import { aktiveKundenOhneNummer, kaufNummer, mandantenMitHaengenderNummer } from "./nummernkauf-regeln.ts";
import type { KaufSchreiben } from "./onboarding.ts";
import type { Nummernkauf } from "./provisioning.ts";

interface Auftragsdaten {
  idempotencyKey: string;
  jetztIso: string;
}

interface Anlage {
  tenantId: string;
  number: GespeicherteNummer;
  hoechstens: number;
  auftrag: Auftragsdaten | null;
}

interface Kundenangaben {
  idpSubject?: string | null;
  ergaenzung?: Record<string, unknown> | null;
}

interface Anmeldung extends Kundenangaben {
  tenantId: string;
  country: string;
  hoechstens: number;
  auftragUm?: string | null;
}

interface Auftragsanlage extends Auftragsdaten {
  tenantId: string;
  numberId: string;
}

interface Markierung {
  tenantId: string;
  jobId: string;
  status: string;
  lastError?: unknown;
}

interface Uebernahme {
  tenantId: string;
  jobId: string;
  alt: string | null;
  neu: string | null;
}

interface FremderAuftrag {
  job: Nummernauftrag;
  nummer: GespeicherteNummer | null;
  instanz: string | null;
}

type Angelegt = Ergebnis<{ job: Nummernauftrag | null }, "mandant">;

interface Kaufabfragen {
  nummernbildVon: (tenantId: string) => Promise<Nummernbild>;
  alleNummern: () => Promise<GespeicherteNummer[]>;
  bekannte: () => Promise<BekannteNummer[]>;
  offene: () => Promise<FremderAuftrag[]>;
  nummerAnlegen: (eingabe: Anlage) => Promise<Angelegt>;
  anmeldungEintragen: (eingabe: Anlage & Kundenangaben) => Promise<Angelegt | Ergebnis<never, "inaktiv">>;
  auftragAnlegen: (eingabe: Auftragsanlage) => Promise<Nummernauftrag>;
  auftragMarkieren: (eingabe: Markierung) => Promise<Nummernauftrag | null>;
  auftragUebernehmen: (eingabe: Uebernahme) => Promise<boolean>;
}

type Kaufschritte = Pick<KaufSchreiben, "preisMerken" | "nummerAktivieren" | "nummerScheitern">;

export interface Kaufzugang {
  kundendaten: {
    ensureTenant: (tenantId: string) => Promise<boolean>;
    mandantenSperren: (auswahl?: { ids: string[] }) => Promise<Mandant[]>;
  };
  nummernSql: () => Kaufabfragen;
  nummernkaufSql: () => Kaufschritte & {
    beanspruchen: Nummernkauf["kaufBeanspruchen"];
    freigeben: Nummernkauf["kaufFreigeben"];
  };
}

export interface Kaufstand {
  number: GespeicherteNummer | null;
  job: Nummernauftrag | null;
}

export interface NummernkaufAblage extends Kaufschritte, Pick<Nummernkauf, "kaufBeanspruchen" | "kaufFreigeben"> {
  kaufstand: (eingabe: { numberId: string; tenantId?: string | undefined; idempotencyKey: string }) => Promise<Kaufstand>;
  auftragMarkieren: Kaufabfragen["auftragMarkieren"];
  legeAuftragAn: Kaufabfragen["auftragAnlegen"];
  uebernimmAuftrag: Kaufabfragen["auftragUebernehmen"];
  ladeFremdeOffeneAuftraege: (eigene: string | null) => Promise<{ tenants: Mandant[]; kandidaten: FremderAuftrag[] }>;
  mandantenMitHaengenderNummer: () => Promise<string[]>;
  aktiveKundenOhneNummer: () => Promise<string[]>;
  bekannteNummern: Kaufabfragen["bekannte"];
  legeNummerAn: Kaufabfragen["nummerAnlegen"];
  meldeKundenAn: (eingabe: Anmeldung) => Promise<Ergebnis<{ number: GespeicherteNummer }, "mandant" | "inaktiv">>;
}

export function macheNummernkaufAblage({ kundendaten, nummernSql, nummernkaufSql }: Kaufzugang): NummernkaufAblage {
  const alleKundenUndNummern = async () => ({ tenants: await kundendaten.mandantenSperren(), numbers: await nummernSql().alleNummern() });

  const mandantDerNummer = async (numberId: string) =>
    (await nummernSql().alleNummern()).find((nummer) => nummer.id === numberId)?.tenantId ?? null;

  return {
    kaufstand: async ({ numberId, tenantId, idempotencyKey }) => {
      const mandant = tenantId ?? (await mandantDerNummer(numberId));
      if (!mandant) return { number: null, job: null };
      if (!(await kundendaten.ensureTenant(mandant))) throw new Error(`Kaufstand nicht lesbar: tenant=${mandant}`);
      const bild = await nummernSql().nummernbildVon(mandant);
      const number = bild.numbers.find((nummer) => nummer.id === numberId) ?? null;
      const job = bild.provisioningJobs.find((auftrag) => auftrag.idempotencyKey === idempotencyKey) ?? null;
      return { number, job };
    },
    kaufBeanspruchen: async (eingabe) => nummernkaufSql().beanspruchen(eingabe),
    kaufFreigeben: async (eingabe) => nummernkaufSql().freigeben(eingabe),
    preisMerken: async (eingabe) => nummernkaufSql().preisMerken(eingabe),
    nummerAktivieren: async (eingabe) => nummernkaufSql().nummerAktivieren(eingabe),
    nummerScheitern: async (eingabe) => nummernkaufSql().nummerScheitern(eingabe),
    auftragMarkieren: async (eingabe) => nummernSql().auftragMarkieren(eingabe),
    legeAuftragAn: async (eingabe) => {
      if (!(await kundendaten.ensureTenant(eingabe.tenantId))) throw new Error(`Auftrag nicht anlegbar: tenant=${eingabe.tenantId}`);
      return nummernSql().auftragAnlegen(eingabe);
    },
    uebernimmAuftrag: async (eingabe) => nummernSql().auftragUebernehmen(eingabe),
    ladeFremdeOffeneAuftraege: async (eigene) => {
      const fremde = (await nummernSql().offene()).filter(({ instanz }) => instanz !== eigene);
      if (fremde.length === 0) return { tenants: [], kandidaten: [] };
      const tenants = await kundendaten.mandantenSperren({ ids: [...new Set(fremde.map(({ job }) => job.tenantId))] });
      const vorhanden = new Set(tenants.map(({ id }) => id));
      return { tenants, kandidaten: fremde.filter(({ job }) => vorhanden.has(job.tenantId)) };
    },
    mandantenMitHaengenderNummer: async () => mandantenMitHaengenderNummer(await alleKundenUndNummern()),
    aktiveKundenOhneNummer: async () => aktiveKundenOhneNummer(await alleKundenUndNummern()),
    bekannteNummern: async () => nummernSql().bekannte(),
    legeNummerAn: async (eingabe) => nummernSql().nummerAnlegen(eingabe),
    meldeKundenAn: async ({ country, auftragUm = null, ...anmeldung }) => {
      const number = kaufNummer({ tenantId: anmeldung.tenantId, provider: PROVIDER.TELNYX, country });
      const auftrag = auftragUm === null ? null : { idempotencyKey: kaufSchluessel(number.id), jetztIso: auftragUm };
      const gebucht = await nummernSql().anmeldungEintragen({ ...anmeldung, number, auftrag });
      return gebucht.ok ? ok({ number }) : gebucht;
    },
  };
}
