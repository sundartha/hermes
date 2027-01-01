import { leseVerbindung } from "../store/eingang.js";
import { macheRueckfrageLesen, type Laeufer } from "./rueckfrage-lesen.ts";
import { macheAnrufStaende } from "./ueber-alle-kunden.ts";

export { makeAnrufAenderungen } from "./aenderungen.ts";
export {
  CONSULT_EVENT,
  CONSULT_POLL_ABORT_MS,
  CONSULT_POLL_HOLD_MS,
  CONSULT_POLL_TICK_MS,
  makeConsultDelivery,
  NO_EVENT,
} from "./delivery.ts";
export { consultAllowedFor, consultAllowedForCall, consultToreFor } from "./gate.ts";
export { CONSULT_OPEN_MS } from "./in-call.ts";
export { CONSULT_RESULT, makeConsultRaised, makeOpeningWait } from "./consult-raised.ts";

interface Rueckfragedaten {
  rueckfrageGelesen: ReturnType<typeof macheRueckfrageLesen>;
  anrufStaende: ReturnType<typeof macheAnrufStaende>;
}

export function macheRueckfragedaten({ lesend }: { lesend: Laeufer }): Rueckfragedaten {
  return {
    rueckfrageGelesen: macheRueckfrageLesen(lesend),
    anrufStaende: macheAnrufStaende(lesend),
  };
}

export const rueckfragedaten = macheRueckfragedaten({ lesend: leseVerbindung });
