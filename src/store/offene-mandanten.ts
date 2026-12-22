export interface TenantKennung {
  id: string;
}

interface MitKunde {
  tenantId: string;
}

export interface OffeneZeilen<N, A> {
  tenantId: string;
  nummern: N[];
  auftraege: A[];
}

export function offeneMandanten<N extends MitKunde, A extends MitKunde>(
  tenants: readonly TenantKennung[],
  { nummern, auftraege }: { nummern: { zeilen: readonly N[]; offen: (zeile: N) => boolean }; auftraege: { zeilen: readonly A[]; offen: (zeile: A) => boolean } },
): OffeneZeilen<N, A>[] {
  const nachKunde = new Map<string, OffeneZeilen<N, A>>();
  const eintrag = (tenantId: string): OffeneZeilen<N, A> => {
    let vorhanden = nachKunde.get(tenantId);
    if (!vorhanden) {
      vorhanden = { tenantId, nummern: [], auftraege: [] };
      nachKunde.set(tenantId, vorhanden);
    }
    return vorhanden;
  };
  for (const zeile of nummern.zeilen) if (nummern.offen(zeile)) eintrag(zeile.tenantId).nummern.push(zeile);
  for (const zeile of auftraege.zeilen) if (auftraege.offen(zeile)) eintrag(zeile.tenantId).auftraege.push(zeile);
  const ergebnis: OffeneZeilen<N, A>[] = [];
  for (const tenant of tenants) {
    const offen = nachKunde.get(tenant.id);
    if (offen) ergebnis.push(offen);
  }
  return ergebnis;
}
