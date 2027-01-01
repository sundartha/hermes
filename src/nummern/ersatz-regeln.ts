import { NUMBER_STATUS, SWAP_ATTEMPTS_MAX, TAUSCH_ERGEBNIS } from "../begriffe/eingang.ts";
import { ok, fehler, type Ergebnis } from "../utils/eingang.ts";

export interface ErsatzLage {
  altStatus: string;
  spur: { attempts: number } | null;
  ersatz: { status: string; e164: string | null } | null;
  anspruchGilt: boolean;
}

type ErsatzSchritt = "neu" | "fertig" | "fortsetzen";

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
