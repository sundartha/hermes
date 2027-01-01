import type { MandantZuAnmeldung } from "./mandant-zu-anmeldung.ts";

interface Pruefung {
  sub: string | null | undefined;
  tenantId: string;
  mandantZuAnmeldung: MandantZuAnmeldung;
}

export async function checkSubAlreadyMerged({ sub, tenantId, mandantZuAnmeldung }: Pruefung): Promise<{ status: number; error: string } | null> {
  if (!sub) return null;
  const canonical = await mandantZuAnmeldung(sub);
  if (canonical && canonical !== tenantId) {
    return { status: 409, error: "sub_already_merged" };
  }
  return null;
}
