import {
  BRIDGE_STATE,
  bridgeStateOf,
  istOutboundElProfil,
  ANRUF_AKTIV,
  type GespeicherterAnruf,
} from "../begriffe/eingang.ts";

type Anruf = Pick<
  GespeicherterAnruf,
  "status" | "costProfile" | "answeredAt" | "elFallbackAt" | "elevenlabsConversationId"
>;

interface NachlaufPolitik {
  ankerNachziehen: boolean;
  beendeVersuch: string;
  endeAnker: string;
  frischPruefenNachAbruf: boolean;
}

export const BEENDE_VERSUCH = Object.freeze({ EL: "el", TRAEGER: "traeger" });
export const ENDE_ANKER = Object.freeze({ JETZT: "jetzt", CARRIER_ENDE: "carrier_ende" });

const HEUTIGE_POLITIK = Object.freeze({
  ankerNachziehen: true,
  beendeVersuch: BEENDE_VERSUCH.EL,
  endeAnker: ENDE_ANKER.JETZT,
  frischPruefenNachAbruf: false,
});

const EL_POLITIK = Object.freeze({
  ankerNachziehen: false,
  beendeVersuch: BEENDE_VERSUCH.TRAEGER,
  endeAnker: ENDE_ANKER.CARRIER_ENDE,
  frischPruefenNachAbruf: true,
});

export function nachlaufPolitikFuer(call: Anruf | null | undefined): NachlaufPolitik {
  if (istOutboundElProfil(call)) return EL_POLITIK;
  return bridgeStateOf(call) === BRIDGE_STATE.KEIN_EL_INBOUND ? HEUTIGE_POLITIK : EL_POLITIK;
}

export function pollDarfWirken(call: Anruf | null | undefined): boolean {
  return call?.status === ANRUF_AKTIV && bridgeStateOf(call) !== BRIDGE_STATE.RUECKFALL;
}
