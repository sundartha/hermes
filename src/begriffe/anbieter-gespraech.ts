import { MS_PER_MINUTE } from "../utils/eingang.ts";

export const ANBIETER_GESPRAECH_DONE = "done";

const FERTIGE_STATUS: readonly unknown[] = Object.freeze([ANBIETER_GESPRAECH_DONE, "failed"]);

export function fertigesAnbieterErgebnis<Gespraech extends { status?: unknown }>(gespraech: Gespraech | null | undefined): Gespraech | null {
  return gespraech && FERTIGE_STATUS.includes(gespraech.status) ? gespraech : null;
}

export type ErhobeneAngaben = Readonly<Record<string, { value?: unknown } | null | undefined>> | null | undefined;

const KEINE_ANGABE: readonly unknown[] = Object.freeze([null, undefined, ""]);

export function erhobeneAngabe(angaben: ErhobeneAngaben, kennung: string): string | null {
  const wert = angaben?.[kennung]?.value;
  return KEINE_ANGABE.includes(wert) ? null : String(wert);
}

const ERSTER_ABRUF_NACH_MS = MS_PER_MINUTE;

const NICHT_LESBAR_ALSO_LAENGST_BEENDET_MS = 0;

export const beendetMsAus = (endedAt: string | null): number => Date.parse(endedAt ?? "") || NICHT_LESBAR_ALSO_LAENGST_BEENDET_MS;

interface NachDemEnde {
  beendetMs: number;
  wartezeitMs: number;
}

export function ersterAbrufMs({ beendetMs, wartezeitMs }: NachDemEnde): number {
  return beendetMs + Math.min(ERSTER_ABRUF_NACH_MS, wartezeitMs);
}

export function naechsterAbrufMs({ beendetMs, jetztMs, wartezeitMs }: NachDemEnde & { jetztMs: number }): number {
  const erster = ersterAbrufMs({ beendetMs, wartezeitMs });
  return jetztMs < erster ? erster : beendetMs + wartezeitMs;
}
