import { KOSTENPROFIL, OUTBOUND_WEG, inboundElPathFor } from "../begriffe/eingang.ts";

export const WEG_GRUND = Object.freeze({
  INBOUND_WEG_NICHT_BEREIT: "inbound_weg_nicht_bereit",
  KEINE_CALL_CONTROL_APP: "keine_call_control_app",
  KEINE_AUSGANGSVERBINDUNG: "keine_ausgangsverbindung",
  KEINE_EIGENE_REGISTRIERUNG: "keine_eigene_registrierung",
});

export const KOSTENPROFIL_FUER_WEG = Object.freeze({
  [OUTBOUND_WEG.TELNYX_VORSPANN]: KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI,
  [OUTBOUND_WEG.ELEVENLABS]: KOSTENPROFIL.TELNYX_OUTBOUND_EL_WAEHLT,
});

type EntscheidungsFall = Parameters<typeof inboundElPathFor>[0];

interface WegConfig {
  voice: {
    elevenLabsInbound: EntscheidungsFall["config"]["voice"]["elevenLabsInbound"];
    elevenLabsOutbound?: { weg?: string };
  };
  telephony: { telnyxCallControlAppId: string | undefined; telnyxSipTrunkConnectionId?: string };
}

type WegNummer = (NonNullable<EntscheidungsFall["numberRecord"]> & { providerAgentPhoneNumberId?: string | null }) | null | undefined;

interface WegStore {
  numberRecordByE164: (e164: string, nurUnter: { mandant: unknown }) => Promise<WegNummer>;
}

interface WegAnruf {
  tenantId: unknown;
  from: string;
}

type WegArt = keyof typeof KOSTENPROFIL_FUER_WEG;

type Wahl = { weg: WegArt; grund: null } | { weg: null; grund: string };

const LOG_PREFIX = "[el-outbound-weg]";

const vorspannWeg: Wahl = { weg: OUTBOUND_WEG.TELNYX_VORSPANN, grund: null };
const elevenLabsWeg: Wahl = { weg: OUTBOUND_WEG.ELEVENLABS, grund: null };

function abbruch(grund: string): Wahl {
  return { weg: null, grund };
}

interface WegFall {
  config: WegConfig;
  store: WegStore;
  call: WegAnruf;
}

export async function outboundWegFuer(fall: WegFall): Promise<Wahl> {
  const { weg } = fall.config.voice.elevenLabsOutbound ?? {};
  return weg === OUTBOUND_WEG.ELEVENLABS ? elevenLabsWegFuer(fall) : vorspannWegFuer(fall);
}

async function elevenLabsWegFuer({ config, store, call }: WegFall): Promise<Wahl> {
  if (!config.telephony.telnyxSipTrunkConnectionId) return abbruch(WEG_GRUND.KEINE_AUSGANGSVERBINDUNG);
  const numberRecord = await store.numberRecordByE164(call.from, { mandant: call.tenantId });
  return numberRecord?.providerAgentPhoneNumberId ? elevenLabsWeg : abbruch(WEG_GRUND.KEINE_EIGENE_REGISTRIERUNG);
}

async function vorspannWegFuer({ config, store, call }: WegFall): Promise<Wahl> {
  if (!config.telephony.telnyxCallControlAppId) return abbruch(WEG_GRUND.KEINE_CALL_CONTROL_APP);
  const numberRecord = await store.numberRecordByE164(call.from, { mandant: call.tenantId });
  if (!numberRecord?.providerAgentPhoneNumberId) return abbruch(WEG_GRUND.KEINE_EIGENE_REGISTRIERUNG);
  if (!inboundElPathFor({ config, tenantId: call.tenantId, numberRecord }))
    return abbruch(WEG_GRUND.INBOUND_WEG_NICHT_BEREIT);
  return vorspannWeg;
}

export function meldeOutboundWeg({ callId, wahl }: { callId: string; wahl: Wahl }): void {
  const grund = wahl.grund ? ` grund=${wahl.grund}` : "";
  console.log(`${LOG_PREFIX} weg=${wahl.weg ?? "abbruch"}${grund} call=${callId}`);
}
