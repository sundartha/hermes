import { KOSTENPROFIL, OUTBOUND_WEG, inboundElPathFor, type GespeicherteNummer, type GespeicherterAnruf } from "../begriffe/eingang.ts";
import { fehlerText } from "../utils/eingang.ts";

export const WEG_GRUND = Object.freeze({
  INBOUND_WEG_NICHT_BEREIT: "inbound_weg_nicht_bereit",
  KEINE_CALL_CONTROL_APP: "keine_call_control_app",
  KEINE_AUSGANGSVERBINDUNG: "keine_ausgangsverbindung",
  KEINE_EIGENE_REGISTRIERUNG: "keine_eigene_registrierung",
  NUMMER_NICHT_LESBAR: "nummer_nicht_lesbar",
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

type WegNummer = Pick<GespeicherteNummer, "providerAgentPhoneNumberId"> | null | undefined;

interface WegStore {
  numberRecordByE164: (e164: string | null, nurUnter: { mandant: unknown }) => Promise<WegNummer>;
}

type WegAnruf = Pick<GespeicherterAnruf, "id" | "tenantId" | "from">;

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

async function nummerHindernis({ store, call }: WegFall): Promise<string | null> {
  try {
    const nummer = await store.numberRecordByE164(call.from, { mandant: call.tenantId });
    return nummer?.providerAgentPhoneNumberId ? null : WEG_GRUND.KEINE_EIGENE_REGISTRIERUNG;
  } catch (fehler) {
    console.error(`${LOG_PREFIX} Absendernummer nicht lesbar call=${call.id}:`, fehlerText(fehler));
    return WEG_GRUND.NUMMER_NICHT_LESBAR;
  }
}

async function elevenLabsWegFuer(fall: WegFall): Promise<Wahl> {
  if (!fall.config.telephony.telnyxSipTrunkConnectionId) return abbruch(WEG_GRUND.KEINE_AUSGANGSVERBINDUNG);
  const hindernis = await nummerHindernis(fall);
  return hindernis ? abbruch(hindernis) : elevenLabsWeg;
}

async function vorspannWegFuer(fall: WegFall): Promise<Wahl> {
  const { config } = fall;
  if (!config.telephony.telnyxCallControlAppId) return abbruch(WEG_GRUND.KEINE_CALL_CONTROL_APP);
  const hindernis = await nummerHindernis(fall);
  if (hindernis) return abbruch(hindernis);
  return inboundElPathFor({ config }) ? vorspannWeg : abbruch(WEG_GRUND.INBOUND_WEG_NICHT_BEREIT);
}

export function meldeOutboundWeg({ callId, wahl }: { callId: string; wahl: Wahl }): void {
  const grund = wahl.grund ? ` grund=${wahl.grund}` : "";
  console.log(`${LOG_PREFIX} weg=${wahl.weg ?? "abbruch"}${grund} call=${callId}`);
}
