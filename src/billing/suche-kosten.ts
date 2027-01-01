import { randomUUID } from "node:crypto";

import { MIKRO_USD_JE_USD } from "../begriffe/eingang.ts";
import { KOSTEN_QUELLE, zaehleKostenFehlend, fehlerText } from "../utils/eingang.ts";
import { abrechnungsdaten } from "./abrechnungsdaten.ts";

interface Erfassung {
  tenantId: string;
  callId: string;
  kostenUsd: unknown;
}

export function sucheKostenMikroUsd(kostenUsd: unknown): number | null {
  if (typeof kostenUsd !== "number" || !Number.isFinite(kostenUsd) || kostenUsd < 0) return null;
  return Math.round(kostenUsd * MIKRO_USD_JE_USD);
}

export async function sucheKostenErfassen({ tenantId, callId, kostenUsd }: Erfassung): Promise<void> {
  try {
    const kostenMikroUsd = sucheKostenMikroUsd(kostenUsd);
    if (kostenMikroUsd === null) {
      zaehleKostenFehlend(KOSTEN_QUELLE.suche);
      return;
    }
    await abrechnungsdaten.anrufkosten.sucheAblegen({ id: randomUUID(), tenantId, callId, kostenMikroUsd });
  } catch (err) {
    console.warn(`[suche-kosten] ablegen fehlgeschlagen call=${callId}: ${fehlerText(err)}`);
    zaehleKostenFehlend(KOSTEN_QUELLE.suche);
  }
}
