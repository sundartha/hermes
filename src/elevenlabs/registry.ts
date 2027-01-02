import { endConversation, fetchConversation, fetchPhoneNumber } from "./convai.ts";
import { ANSWERED_REASON_NOT_ANSWERED } from "./gespraech-auswerten.ts";
import { endeZeitpunktFuer } from "./gespraech-beenden.ts";
import { makeElevenLabsOutbound } from "./outbound.ts";
import { callLocaleOf, inboundElLocaleOf } from "./call-locale.ts";
import { makeVorspannErzeuger } from "./outbound-vorspann.ts";
import { probeAgentMaengel } from "./probe-agent-einstellung.ts";
import { anrufSprechtextHatKlammer } from "./sprechtext.ts";
import type * as Sprachdienste from "./sprachdienste.ts";

export type { ConvaiGespraech, ConvaiKonto } from "./convai.ts";
export { elevenlabsNummernKonto } from "./nummern-konto-port.ts";
export type { AnrufBeauftragung } from "./anruf-beauftragen.ts";
export { ANRUFSTART_SPERR_TORE, makeAnrufstartAuftrag } from "./anrufstart-auftrag.ts";
export { LOG_TAG, beginneAnrufstartMessung, beginneTeilzeiten, eroeffnungsFelder, meldeAuftragBisKlingeln, meldeFirstMessageErgebnis, type Teilzeiten } from "./anrufstart-messung.ts";
export {
  INITIATION_RESPONSE_TYPE,
  buildInitiationResponse,
  callBindingTokenOf,
  inboundEroeffnungsDefekteFuer,
  sipHeadersFormOf,
  type Bindungskoerper,
  type InitiationsSpeicher,
  type Kundenstand,
} from "./inbound-initiation.ts";
export { EL_CALL_BINDING_SIP_HEADER, elSipUri, elSipZiel } from "./inbound-sip-uri.ts";
export { LOG_PREFIX, createMetrics, metrics } from "./metrics.ts";
export { nachlaufPolitikFuer } from "./nachlauf-politik.ts";
export { TENANT_TOKEN_VERDICT, tenantTokenVerdict } from "./tenant-tool-token.ts";
export { NICHT_ABGESPIELT_URSACHE, instanzKennung, meldeVorspannAbgespielt, meldeVorspannBereit, meldeVorspannMessung, meldeVorspannRueckfall, mitInstanz, setzeInstanzKennung, statusUrsache, type Vorspann } from "./vorspann-erzeugen.ts";
export { VORSPANN_ABLAGE_TTL_MS, VORSPANN_TTS_FRIST_MS, VORSPANN_WAHL_GRUND, vorspannZeileTtlMs, wahlSperrGrund } from "./vorspann-pruefung.ts";

interface KontoPort {
  fetchConversation: typeof fetchConversation;
  endConversation: typeof endConversation;
  fetchPhoneNumber: typeof fetchPhoneNumber;
  probeAgentMaengel: typeof probeAgentMaengel;
}

interface AnrufstartPort {
  makeElevenLabsOutbound: typeof makeElevenLabsOutbound;
  makeVorspannErzeuger: typeof makeVorspannErzeuger;
  callLocaleOf: typeof callLocaleOf;
  inboundElLocaleOf: typeof inboundElLocaleOf;
  anrufSprechtextHatKlammer: typeof anrufSprechtextHatKlammer;
  endeZeitpunktFuer: typeof endeZeitpunktFuer;
  ANSWERED_REASON_NOT_ANSWERED: typeof ANSWERED_REASON_NOT_ANSWERED;
}

const ADAPTER_CONVAI: KontoPort = Object.freeze({ fetchConversation, endConversation, fetchPhoneNumber, probeAgentMaengel });
const ADAPTER_OUTBOUND: AnrufstartPort = Object.freeze({
  makeElevenLabsOutbound,
  makeVorspannErzeuger,
  callLocaleOf,
  inboundElLocaleOf,
  anrufSprechtextHatKlammer,
  endeZeitpunktFuer,
  ANSWERED_REASON_NOT_ANSWERED,
});

export const elevenlabsConvai = (): KontoPort => ADAPTER_CONVAI;
export const elevenlabsOutbound = (): AnrufstartPort => ADAPTER_OUTBOUND;

export const ladeSprachdienste = (): Promise<typeof Sprachdienste> => import("./sprachdienste.ts");

export { createSecondaryLlmClient, istSchutzschaltungOffen } from "./llm/registry.ts";
export { forcedTool } from "./llm/tool-choice.ts";
export { lookupFactsFrom, sanitizeLookupQuery } from "./research/lookup-guard.ts";
export { elevenLabsLookupAvailableFor, elevenLabsLookupProviderFor } from "./research/registry.ts";
