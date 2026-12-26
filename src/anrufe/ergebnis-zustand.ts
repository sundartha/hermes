import { nurTelefonmenue, type GegenseitenUrteil, type TerminBeleg } from "../begriffe/call-result.ts";
import { AUSWERTUNG } from "../begriffe/auswertung.ts";
import { CONTENT_GUARDRAIL, PROVIDER_ERROR, anbieterAbbruchAus, failureReasonBase } from "../begriffe/failure-reason.ts";

export const RESULT_STATE = Object.freeze({
  DONE_CONFIRMED: "done_confirmed",
  NOT_DONE: "not_done",
  UNCONFIRMED: "unconfirmed",
});

export const RESULT_REASON = Object.freeze({
  MENU_ONLY: "menu-only",
  MAILBOX: "mailbox",
  NO_ANSWER: "no-answer",
  DECLINED: "declined",
  CONTENT_GUARDRAIL,
  PROVIDER_ERROR,
});

export interface ErgebnisZustand {
  result_state: string;
  result_reason: string | null;
}

interface AnrufSicht {
  answeredAt?: string | null;
  auswertung?: string | null;
  failureReason?: string | null;
  menuOnly?: boolean | null;
  objectiveAchieved?: boolean | string | null;
  result?: { counterparty?: GegenseitenUrteil } | null;
  transcript: readonly { role?: string; text?: string }[];
}

function nichtErledigt(grund: string): ErgebnisZustand {
  return { result_state: RESULT_STATE.NOT_DONE, result_reason: grund };
}

const gespraechUnvollstaendig = ({ auswertung }: AnrufSicht): boolean => auswertung === AUSWERTUNG.OFFEN || auswertung === AUSWERTUNG.NICHT_MOEGLICH;

function urteilZustand(call: AnrufSicht): ErgebnisZustand {
  const gegenseite = call.result?.counterparty;
  if (gegenseite?.declined) return nichtErledigt(RESULT_REASON.DECLINED);
  if (gegenseite?.confirmed && call.objectiveAchieved === true) {
    return { result_state: RESULT_STATE.DONE_CONFIRMED, result_reason: null };
  }
  return { result_state: RESULT_STATE.UNCONFIRMED, result_reason: null };
}

export function ergebnisZustand(call: AnrufSicht): ErgebnisZustand {
  const abbruch = anbieterAbbruchAus(call.failureReason);
  if (abbruch) return nichtErledigt(abbruch);
  if (failureReasonBase(call.failureReason) === RESULT_REASON.NO_ANSWER || call.answeredAt == null) {
    return nichtErledigt(RESULT_REASON.NO_ANSWER);
  }
  if (call.result?.counterparty?.mailbox) return nichtErledigt(RESULT_REASON.MAILBOX);
  if (!gespraechUnvollstaendig(call) && (call.menuOnly === true || nurTelefonmenue(call.transcript))) return nichtErledigt(RESULT_REASON.MENU_ONLY);
  return urteilZustand(call);
}

export function terminLage(call: AnrufSicht): (TerminBeleg & { bestaetigt: boolean }) | null {
  const termin = call.result?.counterparty?.appointment;
  if (!termin) return null;
  return { ...termin, bestaetigt: ergebnisZustand(call).result_state === RESULT_STATE.DONE_CONFIRMED };
}
