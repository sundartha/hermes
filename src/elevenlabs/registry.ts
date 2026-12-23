import { fetchConversation, fetchPhoneNumber } from "./convai.ts";
import {
  ANSWERED_REASON_NOT_ANSWERED,
  anrufSprechtextHatKlammer,
  endeZeitpunktFuer,
  makeElevenLabsOutbound,
  mitAuftragsurteil,
} from "./outbound.js";
import { callLocaleOf, inboundElLocaleOf } from "./call-locale.ts";
import { makeVorspannErzeuger } from "./outbound-vorspann.ts";
import { probeAgentMaengel } from "./probe-agent-einstellung.ts";

export type { ConvaiKonto } from "./convai.ts";
export { elevenlabsNummernKonto } from "./nummern-konto-port.ts";

interface KontoPort {
  fetchConversation: typeof fetchConversation;
  fetchPhoneNumber: typeof fetchPhoneNumber;
  probeAgentMaengel: typeof probeAgentMaengel;
}

interface AnrufstartPort {
  makeElevenLabsOutbound: typeof makeElevenLabsOutbound;
  mitAuftragsurteil: typeof mitAuftragsurteil;
  makeVorspannErzeuger: typeof makeVorspannErzeuger;
  callLocaleOf: typeof callLocaleOf;
  inboundElLocaleOf: typeof inboundElLocaleOf;
  anrufSprechtextHatKlammer: typeof anrufSprechtextHatKlammer;
  endeZeitpunktFuer: typeof endeZeitpunktFuer;
  ANSWERED_REASON_NOT_ANSWERED: typeof ANSWERED_REASON_NOT_ANSWERED;
}

const ADAPTER_CONVAI: KontoPort = Object.freeze({ fetchConversation, fetchPhoneNumber, probeAgentMaengel });
const ADAPTER_OUTBOUND: AnrufstartPort = Object.freeze({
  makeElevenLabsOutbound,
  mitAuftragsurteil,
  makeVorspannErzeuger,
  callLocaleOf,
  inboundElLocaleOf,
  anrufSprechtextHatKlammer,
  endeZeitpunktFuer,
  ANSWERED_REASON_NOT_ANSWERED,
});

export const elevenlabsConvai = (): KontoPort => ADAPTER_CONVAI;
export const elevenlabsOutbound = (): AnrufstartPort => ADAPTER_OUTBOUND;
