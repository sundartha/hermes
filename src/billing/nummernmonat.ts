import { NUMBER_STATUS, ersatzZuAlterNummer, type GespeicherteNummer, type MitNummern, type Nummernauftrag } from "../begriffe/eingang.ts";
import { yearMonthKey } from "../utils/eingang.ts";

export interface GebuchterMonat {
  numberId: string;
  occurredAt: string;
}

export function monatsschluesselVon(iso: string): string | null {
  return Number.isNaN(Date.parse(iso)) ? null : yearMonthKey(new Date(iso));
}

export function numbersDueForMonthMeter(
  bild: MitNummern & { provisioningJobs: Nummernauftrag[] },
  { nowIso, tenantId = null, belege }: { nowIso: string; tenantId?: string | null; belege: readonly GebuchterMonat[] },
): GespeicherteNummer[] {
  const monthKey = monatsschluesselVon(nowIso);
  if (!monthKey) return [];
  const ersatzZuAlt = ersatzZuAlterNummer(bild);
  const platzOf = (numberId: string): string => ersatzZuAlt.get(numberId) ?? numberId;
  const gebucht = new Set<string>();
  for (const beleg of belege) {
    if (monatsschluesselVon(beleg.occurredAt) !== monthKey) continue;
    gebucht.add(platzOf(beleg.numberId));
  }
  const aktiv = bild.numbers.filter((number) => number.status === NUMBER_STATUS.ACTIVE);
  const ersetzteMitAktivemErsatz = new Set(
    aktiv.filter((number) => ersatzZuAlt.has(number.id)).map((number) => ersatzZuAlt.get(number.id)),
  );
  return aktiv.filter(
    (number) =>
      (tenantId === null || number.tenantId === tenantId) &&
      !gebucht.has(platzOf(number.id)) &&
      !ersetzteMitAktivemErsatz.has(number.id),
  );
}
