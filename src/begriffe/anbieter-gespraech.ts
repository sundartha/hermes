export const ANBIETER_GESPRAECH_DONE = "done";

const FERTIGE_STATUS: readonly unknown[] = Object.freeze([ANBIETER_GESPRAECH_DONE, "failed"]);

export function fertigesAnbieterErgebnis<Gespraech extends { status?: unknown }>(gespraech: Gespraech | null | undefined): Gespraech | null {
  return gespraech && FERTIGE_STATUS.includes(gespraech.status) ? gespraech : null;
}
