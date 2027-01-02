import type { Anrufbezug } from "../begriffe/eingang.ts";
import { KOSTEN_QUELLE, zaehleKostenFehlend } from "../utils/eingang.ts";
import { abrechnungsdaten } from "./abrechnungsdaten.ts";

export interface Kostenmeldung {
  betraege: { bein: string; kostenMikroUsd: number }[];
  fehlend: number;
}

interface Erfassung extends Anrufbezug {
  meldung: Kostenmeldung;
}

export async function telnyxKostenErfassen({ tenantId, callId, meldung: { betraege, fehlend } }: Erfassung): Promise<void> {
  await abrechnungsdaten.anrufkosten.telnyxAblegen({ tenantId, callId, betraege });
  if (fehlend === 0) return;
  console.warn(`[telnyx-kosten] Betrag unbrauchbar call=${callId} fehlend=${String(fehlend)}`);
  if (await abrechnungsdaten.anrufkosten.telnyxFehltVermerken({ tenantId, callId })) zaehleKostenFehlend(KOSTEN_QUELLE.telnyx);
}
