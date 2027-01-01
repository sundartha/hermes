import {
  DEFAULT_PROVIDER,
  SWAP_ATTEMPTS_MAX,
  TAUSCH_ERGEBNIS,
  DEFAULT_COUNTRY,
  NUMBER_STATUS,
  normNum,
  type GespeicherteNummer,
} from "../../begriffe/eingang.ts";
import { ok, fehler, type Ergebnis } from "../../utils/eingang.ts";
import { newId } from "./grundlagen.js";

export interface ErsatzLage {
  altStatus: string;
  spur: { attempts: number } | null;
  ersatz: { status: string; e164: string | null } | null;
  anspruchGilt: boolean;
}

export type ErsatzSchritt = "neu" | "fertig" | "fortsetzen";

function ersatzKaufBestaetigt(ersatz: { status: string; e164: string | null }): boolean {
  return ersatz.status === NUMBER_STATUS.PROVISIONING && Boolean(ersatz.e164);
}

function ersatzFortsetzen({ spur, ersatz, anspruchGilt }: ErsatzLage & { spur: { attempts: number } }): Ergebnis<ErsatzSchritt> {
  if (ersatz?.status === NUMBER_STATUS.ACTIVE) return ok("fertig");
  if (!ersatz || ersatz.status === NUMBER_STATUS.RELEASED || spur.attempts >= SWAP_ATTEMPTS_MAX || ersatzKaufBestaetigt(ersatz))
    return fehler(TAUSCH_ERGEBNIS.MANUELL);
  if (anspruchGilt) return fehler(TAUSCH_ERGEBNIS.KAUF_FEHLGESCHLAGEN);
  return ok("fortsetzen");
}

export function ersatzEntscheidung(lage: ErsatzLage): Ergebnis<ErsatzSchritt> {
  if (lage.spur) return ersatzFortsetzen({ ...lage, spur: lage.spur });
  if (lage.altStatus !== NUMBER_STATUS.ACTIVE) return fehler(TAUSCH_ERGEBNIS.KAUF_FEHLGESCHLAGEN);
  return ok("neu");
}

export function startnummer(
  e164: string,
  {
    tenantId,
    provider = DEFAULT_PROVIDER,
    country = DEFAULT_COUNTRY,
  }: { tenantId: string; provider?: string; country?: string },
): GespeicherteNummer | null {
  const norm = normNum(e164);
  if (!norm) return null;
  return {
    id: newId("num"),
    e164: norm,
    tenantId,
    provider,
    country,
    status: NUMBER_STATUS.ACTIVE,
    providerNumberId: null,
  };
}
