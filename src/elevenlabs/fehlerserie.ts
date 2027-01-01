import type { GespeicherterAnruf } from "../begriffe/eingang.ts";

export const PERMANENT_ERROR_STREAK_LIMIT = 3;

const FEHLER = "[fristen] Fehlerserie schreiben fehlgeschlagen:";

interface FehlerserieStore {
  fortschreibeFehlerserie(eingabe: { callId: string; tenantId: string; permanent: boolean }): Promise<number>;
}

export async function permanentErrorStreakExceeded({
  store,
  call,
  permanent,
}: {
  store: FehlerserieStore;
  call: Pick<GespeicherterAnruf, "id" | "tenantId">;
  permanent: boolean;
}): Promise<boolean> {
  try {
    const serie = await store.fortschreibeFehlerserie({ callId: call.id, tenantId: call.tenantId, permanent });
    return serie >= PERMANENT_ERROR_STREAK_LIMIT;
  } catch (fehler) {
    console.error(FEHLER, call.id, String(fehler));
    return false;
  }
}
