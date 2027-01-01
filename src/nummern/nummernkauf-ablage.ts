import { PROVIDER, kaufSchluessel, type GespeicherteNummer, type Mandant, type Nummernauftrag } from "../begriffe/eingang.ts";
import { ok, type Ergebnis } from "../utils/eingang.ts";
import type { NummernLesen } from "./nummern-lesen.ts";
import type { Anmeldung, NummernSchreiben } from "./nummern-schreiben.ts";
import type { KaufAnspruch } from "./nummernkauf-anspruch.ts";
import { aktiveKundenOhneNummer, kaufNummer, mandantenMitHaengenderNummer } from "./nummernkauf-regeln.ts";
import type { NummernkaufSchreiben } from "./nummernkauf-schreiben.ts";
import type { OffenerAuftrag } from "./offene-auftraege.ts";

interface Anmeldeauftrag extends Omit<Anmeldung, "number" | "auftrag"> {
  country: string;
  auftragUm?: string | null;
}

export interface Kaufzugang {
  kundendaten: {
    ensureTenant: (tenantId: string) => Promise<boolean>;
    mandantenSperren: (auswahl?: { ids: string[] }) => Promise<Mandant[]>;
  };
}

interface Abfragen {
  lesen: NummernLesen;
  schreiben: NummernSchreiben;
  anspruch: KaufAnspruch;
  kaufschritte: NummernkaufSchreiben;
}

export interface Kaufstand {
  number: GespeicherteNummer | null;
  job: Nummernauftrag | null;
}

export interface NummernkaufAblage extends NummernkaufSchreiben, KaufAnspruch, Pick<NummernSchreiben, "auftragMarkieren"> {
  kaufstand: (eingabe: { numberId: string; tenantId: string; idempotencyKey: string }) => Promise<Kaufstand>;
  legeAuftragAn: NummernSchreiben["auftragAnlegen"];
  uebernimmAuftrag: NummernSchreiben["auftragUebernehmen"];
  ladeFremdeOffeneAuftraege: (eigene: string | null) => Promise<{ tenants: Mandant[]; kandidaten: OffenerAuftrag[] }>;
  mandantenMitHaengenderNummer: () => Promise<string[]>;
  aktiveKundenOhneNummer: () => Promise<string[]>;
  bekannteNummern: NummernLesen["bekannte"];
  legeNummerAn: NummernSchreiben["nummerAnlegen"];
  meldeKundenAn: (eingabe: Anmeldeauftrag) => Promise<Ergebnis<{ number: GespeicherteNummer }, "mandant" | "inaktiv">>;
}

export function macheNummernkaufAblage({ kundendaten, lesen, schreiben, anspruch, kaufschritte }: Kaufzugang & Abfragen): NummernkaufAblage {
  const alleKundenUndNummern = async () => ({ tenants: await kundendaten.mandantenSperren(), numbers: await lesen.alleNummern() });

  return {
    kaufstand: async ({ numberId, tenantId, idempotencyKey }) => {
      if (!(await kundendaten.ensureTenant(tenantId))) throw new Error(`Kaufstand nicht lesbar: tenant=${tenantId}`);
      const bild = await lesen.nummernbildVon(tenantId);
      const number = bild.numbers.find((nummer) => nummer.id === numberId) ?? null;
      const job = bild.provisioningJobs.find((auftrag) => auftrag.idempotencyKey === idempotencyKey) ?? null;
      return { number, job };
    },
    kaufBeanspruchen: anspruch.kaufBeanspruchen,
    kaufFreigeben: anspruch.kaufFreigeben,
    preisMerken: kaufschritte.preisMerken,
    nummerAktivieren: kaufschritte.nummerAktivieren,
    nummerScheitern: kaufschritte.nummerScheitern,
    auftragMarkieren: schreiben.auftragMarkieren,
    legeAuftragAn: schreiben.auftragAnlegen,
    uebernimmAuftrag: schreiben.auftragUebernehmen,
    ladeFremdeOffeneAuftraege: async (eigene) => {
      const kandidaten = (await lesen.offene()).filter(({ instanz }) => instanz !== eigene);
      const tenants = await kundendaten.mandantenSperren({ ids: kandidaten.map(({ job }) => job.tenantId) });
      return { tenants, kandidaten };
    },
    mandantenMitHaengenderNummer: async () => mandantenMitHaengenderNummer(await alleKundenUndNummern()),
    aktiveKundenOhneNummer: async () => aktiveKundenOhneNummer(await alleKundenUndNummern()),
    bekannteNummern: lesen.bekannte,
    legeNummerAn: schreiben.nummerAnlegen,
    meldeKundenAn: async ({ country, auftragUm = null, ...anmeldung }) => {
      const number = kaufNummer({ tenantId: anmeldung.tenantId, provider: PROVIDER.TELNYX, country });
      const auftrag = auftragUm === null ? null : { idempotencyKey: kaufSchluessel(number.id), jetztIso: auftragUm };
      const gebucht = await schreiben.anmeldungEintragen({ ...anmeldung, number, auftrag });
      return gebucht.ok ? ok({ number }) : gebucht;
    },
  };
}
