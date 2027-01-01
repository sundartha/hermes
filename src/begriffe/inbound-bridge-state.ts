import type { GespeicherterAnruf } from "./anruf.ts";
import { KOSTENPROFIL } from "./kostenarten.ts";

export const BRIDGE_STATE = Object.freeze({
  KEIN_EL_INBOUND: "kein_el_inbound",
  WARTET: "wartet",
  GEBUNDEN: "gebunden",
  RUECKFALL: "rueckfall",
});

type Profil = Pick<GespeicherterAnruf, "costProfile">;
type Gespraechsbeginn = Pick<GespeicherterAnruf, "costProfile" | "answeredAt" | "bridgedAt">;
type Rueckfall = Profil & { elFallbackAt: GespeicherterAnruf["elFallbackAt"] | Date };
type Bruecke = Rueckfall & Pick<GespeicherterAnruf, "answeredAt" | "elevenlabsConversationId">;

export const elevenLabsWaehlt = (call: Profil | null | undefined): boolean => call?.costProfile === KOSTENPROFIL.TELNYX_OUTBOUND_EL_WAEHLT;

export const istOutboundElProfil = (call: Profil | null | undefined): boolean =>
  call?.costProfile === KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI || elevenLabsWaehlt(call);

export const gespraechBegann = (call: Gespraechsbeginn): boolean => Boolean(elevenLabsWaehlt(call) ? call.answeredAt : call.bridgedAt);

function istElBruecke(call: Bruecke): boolean {
  if (call.costProfile === KOSTENPROFIL.TELNYX_INBOUND_EL_CONVAI) return true;
  return call.costProfile === KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI && Boolean(call.answeredAt);
}

export function bridgeStateOf(call: Bruecke | null | undefined): string {
  if (!call || !istElBruecke(call)) return BRIDGE_STATE.KEIN_EL_INBOUND;
  if (call.elFallbackAt) return BRIDGE_STATE.RUECKFALL;
  if (call.elevenlabsConversationId) return BRIDGE_STATE.GEBUNDEN;
  return BRIDGE_STATE.WARTET;
}

export function uebergabeGescheitert(call: Bruecke | null | undefined): boolean {
  return Boolean(call?.elFallbackAt) || bridgeStateOf(call) === BRIDGE_STATE.WARTET;
}

export function inboundAbgewiesen(call: Rueckfall | null | undefined): boolean {
  return call?.costProfile === KOSTENPROFIL.TELNYX_INBOUND_BUDGET && Boolean(call.elFallbackAt);
}
