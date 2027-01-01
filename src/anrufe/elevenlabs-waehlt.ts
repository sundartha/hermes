import { ANRUF_AKTIV, endeZwischenBeginnUndJetzt, fertigesAnbieterErgebnis } from "../begriffe/eingang.ts";
import { CALL_CONTROL_EREIGNIS } from "../telephony/registry.ts";
import { MS_PER_SECOND } from "../utils/eingang.ts";

export interface Leitungsmeldung {
  ereignis?: string | null;
  callControlId?: string | null;
  verbindung?: string;
  von?: string;
  an?: string;
  gemeldetUm?: string | undefined;
  gewaehltUm?: string | undefined;
  hangupCause?: string;
  sipHangupCause?: string;
}

export interface Anruf {
  id: string;
  tenantId: string;
  provider?: string | null;
  status?: string | undefined;
  startedAt?: string | undefined;
  answeredAt?: string | null | undefined;
  maxDurationS?: number | null;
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

export const abgehobenUm = ({ startedAt }: Pick<Anruf, "startedAt">, gemeldetUm: string | undefined): string | undefined =>
  startedAt && gemeldetUm ? endeZwischenBeginnUndJetzt(startedAt, gemeldetUm) : gemeldetUm;

export function standVon(call: Anruf | null | undefined): Anrufstand {
  if (!call) return "unbekannt";
  return call.status === ANRUF_AKTIV ? "laeuft" : "beendet";
}

export interface AnbieterGespraech {
  status?: unknown;
  metadata?: { call_duration_secs?: unknown; accepted_time_unix_secs?: unknown; start_time_unix_secs?: unknown } | null;
}

const zahlOderNull = (wert: unknown): number | null => (typeof wert === "number" && Number.isFinite(wert) ? wert : null);

const gesprochenS = (gespraech: AnbieterGespraech | null): number | null =>
  zahlOderNull(fertigesAnbieterErgebnis(gespraech)?.metadata?.call_duration_secs);

export function gespraechsendeVorDerGrenze({ abgehobenUm: seit, grenzeUm, gespraech }: { abgehobenUm: string; grenzeUm: string; gespraech: AnbieterGespraech | null }): string | null {
  const dauerS = gesprochenS(gespraech);
  if (dauerS === null) return null;
  const endeMs = Date.parse(seit) + dauerS * MS_PER_SECOND;
  return endeMs < Date.parse(grenzeUm) ? new Date(endeMs).toISOString() : null;
}

interface Gespraechszeiten {
  abgehobenUm: string;
  beendetUm: string;
}

interface Zeitfrage {
  call: { startedAt?: string | null; answeredAt?: string | null };
  grenzeUm: string;
  gespraech: AnbieterGespraech | null;
}

function abhebenLautElevenLabs({ call, gespraech }: Zeitfrage): string | undefined {
  if (!gesprochenS(gespraech)) return undefined;
  const { accepted_time_unix_secs: angenommen, start_time_unix_secs: begonnen } = gespraech?.metadata ?? {};
  const abgehobenS = zahlOderNull(angenommen) ?? zahlOderNull(begonnen);
  if (abgehobenS === null) return undefined;
  return abgehobenUm({ startedAt: call.startedAt ?? undefined }, new Date(abgehobenS * MS_PER_SECOND).toISOString());
}

export function zeitenLautElevenLabs(frage: Zeitfrage): Gespraechszeiten | null {
  const { call, grenzeUm, gespraech } = frage;
  const gemeldet = call.answeredAt;
  const seit = gemeldet ?? abhebenLautElevenLabs(frage);
  if (!seit) return null;
  const ende = gespraechsendeVorDerGrenze({ abgehobenUm: seit, grenzeUm, gespraech });
  if (ende) return { abgehobenUm: seit, beendetUm: ende };
  return gemeldet ? null : { abgehobenUm: seit, beendetUm: grenzeUm };
}
