import { isDeepStrictEqual } from "node:util";

export interface TrunkZugang {
  benutzer?: string | undefined;
  passwort?: string | undefined;
}

export interface AusgangsTrunkKoerper {
  outbound_trunk_config?: {
    address: string;
    transport: string;
    media_encryption: string;
    enabled_codecs: string[];
    credentials: { username: string; password: string };
  };
}

export interface Ausgang {
  address?: unknown;
  transport?: unknown;
  enabled_codecs?: unknown;
  has_auth_credentials?: unknown;
  username?: unknown;
}

const ADRESSE = "sip.telnyx.com";
const TRANSPORT = "tcp";
const CODECS = ["PCMU/8000"];

export function ausgangsTrunkKoerper({ benutzer, passwort }: TrunkZugang): AusgangsTrunkKoerper {
  if (!benutzer || !passwort) return {};
  return {
    outbound_trunk_config: {
      address: ADRESSE,
      transport: TRANSPORT,
      media_encryption: "disabled",
      enabled_codecs: [...CODECS],
      credentials: { username: benutzer, password: passwort },
    },
  };
}

function zeigtAnderenBenutzer(ausgang: Ausgang, benutzer: string | undefined) {
  return Boolean(benutzer) && typeof ausgang.username === "string" && ausgang.username !== benutzer;
}

export function hatUnserenAusgang(
  registrierung: { outbound_trunk?: Ausgang | null } | null | undefined,
  { trunkBenutzer, trunkPasswort }: { trunkBenutzer?: string | undefined; trunkPasswort?: string | undefined },
): boolean {
  const soll = ausgangsTrunkKoerper({ benutzer: trunkBenutzer, passwort: trunkPasswort }).outbound_trunk_config;
  return traegtAusgang({ registrierung, benutzer: soll?.credentials.username });
}

export function traegtAusgang({
  registrierung,
  benutzer,
}: {
  registrierung: { outbound_trunk?: Ausgang | null } | null | undefined;
  benutzer: string | undefined;
}): boolean {
  const ausgang = registrierung?.outbound_trunk;
  if (ausgang?.has_auth_credentials !== true || zeigtAnderenBenutzer(ausgang, benutzer)) return false;
  return (
    ausgang.address === ADRESSE && ausgang.transport === TRANSPORT && isDeepStrictEqual(ausgang.enabled_codecs, CODECS)
  );
}
