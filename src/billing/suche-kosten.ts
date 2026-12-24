import { randomUUID } from "node:crypto";

import { FX_MICRO_PER_UNIT } from "../konfiguration/preise.ts";
import { anrufkosten } from "../store.js";
import { KOSTEN_QUELLE, zaehleKostenFehlend } from "../utils/betriebsmessung.ts";
import { fehlerText } from "../utils/fehler-text.ts";

interface Erfassung {
  tenantId: string;
  callId: string;
  kostenUsd: unknown;
}

export function sucheKostenMikroUsd(kostenUsd: unknown): number | null {
  if (typeof kostenUsd !== "number" || !Number.isFinite(kostenUsd) || kostenUsd < 0) return null;
  return Math.round(kostenUsd * FX_MICRO_PER_UNIT);
}

export async function sucheKostenErfassen({ tenantId, callId, kostenUsd }: Erfassung): Promise<void> {
  try {
    const kostenMikroUsd = sucheKostenMikroUsd(kostenUsd);
    if (kostenMikroUsd === null) {
      zaehleKostenFehlend(KOSTEN_QUELLE.suche);
      return;
    }
    await anrufkosten.sucheAblegen({ id: randomUUID(), tenantId, callId, kostenMikroUsd });
  } catch (err) {
    console.warn(`[suche-kosten] ablegen fehlgeschlagen call=${callId}: ${fehlerText(err)}`);
    zaehleKostenFehlend(KOSTEN_QUELLE.suche);
  }
}
