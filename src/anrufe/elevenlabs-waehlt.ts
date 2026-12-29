import { ANRUF_AKTIV, endeZwischenBeginnUndJetzt } from "../begriffe/eingang.ts";
import { CALL_CONTROL_EREIGNIS } from "../telephony/registry.ts";

export interface Leitungsmeldung {
  ereignis?: string | null;
  callControlId?: string | null;
  verbindung?: string;
  von?: string;
  an?: string;
  gemeldetUm?: string | undefined;
  hangupCause?: string;
  sipHangupCause?: string;
}

export interface Anruf {
  id: string;
  tenantId: string;
  provider?: string;
  status?: string | undefined;
  startedAt?: string | undefined;
  answeredAt?: string | undefined;
  maxDurationS?: number;
  minutenfaktor: number;
}

export const kommtVonEigenerVerbindung = ({ verbindung }: Leitungsmeldung, eigene: string | undefined): boolean =>
  Boolean(eigene) && verbindung === eigene;

export const kostenVonEigenerVerbindung = (meldung: Leitungsmeldung, eigene: string | undefined): boolean =>
  meldung.verbindung ? kommtVonEigenerVerbindung(meldung, eigene) : Boolean(eigene);

type Anrufstand = "laeuft" | "beendet" | "unbekannt";
export type Folge = "verarbeiten" | "auflegen" | "auflegen-erledigt" | "uebergehen";

export function folgeDerLeitungsmeldung({ anruf, elevenLabsWaehlt, ereignis }: { anruf: Anrufstand; elevenLabsWaehlt: boolean; ereignis: string }): Folge {
  if (anruf === "laeuft") return "verarbeiten";
  const aufgelegt = ereignis === CALL_CONTROL_EREIGNIS.AUFGELEGT;
  if (anruf === "beendet") return aufgelegt ? "auflegen-erledigt" : "auflegen";
  return elevenLabsWaehlt && !aufgelegt ? "auflegen" : "uebergehen";
}

export const abgehobenUm = ({ startedAt }: Anruf, gemeldetUm: string | undefined): string | undefined =>
  startedAt && gemeldetUm ? endeZwischenBeginnUndJetzt(startedAt, gemeldetUm) : gemeldetUm;

export function standVon(call: Anruf | null | undefined): Anrufstand {
  if (!call) return "unbekannt";
  return call.status === ANRUF_AKTIV ? "laeuft" : "beendet";
}
