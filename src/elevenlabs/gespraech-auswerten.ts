import {
  ANBIETER_GESPRAECH_DONE,
  type AnrufBeendetZustand,
  type GespeicherterAnruf,
  anbieterAbbruchGrund,
  busyAware,
  erhobeneAngabe,
  providerErrorReason,
} from "../begriffe/eingang.ts";
import { MS_PER_SECOND } from "../utils/eingang.ts";
import { AUDIO_TAG, findeB1Treffer } from "./b1-doppelankaendigung.ts";
import type { ConvaiGespraech, ConvaiZeile } from "./convai.ts";
import { NICHT_ANGENOMMEN_GRUND } from "./nicht-erreicht-frist.ts";

const CALL_COMPLETED = "completed";
export const CALL_FAILED = "failed";

const PROVIDER_IN_PROGRESS = "in-progress";

const ANSWERED_UNCLEAR_REASON = "call_duration_secs_unusable";
export const ANSWERED_REASON_NOT_ANSWERED = "call_duration_secs_zero_not_answered";
const ANSWERED_REASON_CONVERSATION_RUNNING = "call_duration_secs_unknown_conversation_in_progress";
const ANSWERED_REASON_PROVIDER_REJECTED = "provider_rejected_before_answer";

const AGENT_ROLE = "agent";
const CALLER_ROLE = "caller";

export type Sprechzeile = ConvaiZeile & { message: string };

interface Anker {
  answeredAtIso: string | null;
  unclearReason: string | null;
  keepExistingAnchor: boolean;
}

interface ErhobeneFelder {
  appointmentDate: string | null;
  appointmentTime: string | null;
  amount: string | null;
  currency: string | null;
}

export function collectedFieldsOf(conversation: ConvaiGespraech): ErhobeneFelder {
  const ergebnisse = conversation.analysis?.data_collection_results;
  return {
    appointmentDate: erhobeneAngabe(ergebnisse, "appointment_date"),
    appointmentTime: erhobeneAngabe(ergebnisse, "appointment_time"),
    amount: erhobeneAngabe(ergebnisse, "amount"),
    currency: erhobeneAngabe(ergebnisse, "currency"),
  };
}

export const roleOf = (role: unknown): string => (role === AGENT_ROLE ? AGENT_ROLE : CALLER_ROLE);

const endStatusOf = (conversation: ConvaiGespraech): AnrufBeendetZustand =>
  conversation.status === ANBIETER_GESPRAECH_DONE ? CALL_COMPLETED : CALL_FAILED;

const anchorFromProviderDuration = (answeredAtIso: string): Anker => ({
  answeredAtIso,
  unclearReason: null,
  keepExistingAnchor: false,
});
export const clearAnchor = (unclearReason: string): Anker => ({ answeredAtIso: null, unclearReason, keepExistingAnchor: false });
export const keepAnchor = (unclearReason: string | null): Anker => ({ answeredAtIso: null, unclearReason, keepExistingAnchor: true });

function usableProviderDuration(durationSecs: unknown, endedAtMs: number): boolean {
  const durationUsable =
    typeof durationSecs === "number" && Number.isFinite(durationSecs) && durationSecs > 0;
  return durationUsable && Number.isFinite(endedAtMs);
}

export function answeredAnchorOutcome(endedAtIso: string | null, conversation: ConvaiGespraech): Anker {
  const metadata = conversation.metadata;
  const durationSecs = metadata?.call_duration_secs;
  const endedAtMs = Date.parse(String(endedAtIso));
  if (usableProviderDuration(durationSecs, endedAtMs))
    return anchorFromProviderDuration(new Date(endedAtMs - Number(durationSecs) * MS_PER_SECOND).toISOString());
  if (conversation.status === PROVIDER_IN_PROGRESS) return keepAnchor(ANSWERED_REASON_CONVERSATION_RUNNING);
  if (metadata?.error) return clearAnchor(ANSWERED_REASON_PROVIDER_REJECTED);
  if (durationSecs === 0) return clearAnchor(ANSWERED_REASON_NOT_ANSWERED);
  return clearAnchor(ANSWERED_UNCLEAR_REASON);
}

export function spokenLines({ transcript }: ConvaiGespraech): Sprechzeile[] {
  if (!transcript) return [];
  return transcript.flatMap((zeile) => (zeile?.message ? [{ ...zeile, message: zeile.message }] : []));
}

function endeGrundFuer(anchor: Anker, conversation: ConvaiGespraech): string | null {
  if (anchor.answeredAtIso || anchor.keepExistingAnchor) return null;
  if (anchor.unclearReason === ANSWERED_REASON_NOT_ANSWERED && spokenLines(conversation).length === 0) return NICHT_ANGENOMMEN_GRUND;
  return busyAware(providerErrorReason(conversation.metadata?.error));
}

export function endeEntscheidung(
  call: Pick<GespeicherterAnruf, "direction"> | null,
  vorlaeufig: Anker,
  conversation: ConvaiGespraech,
): { grund: string | null; status: AnrufBeendetZustand } {
  const endeGrund = endeGrundFuer(vorlaeufig, conversation);
  const abbruch = call?.direction === "outbound" && !endeGrund ? anbieterAbbruchGrund(conversation) : null;
  const grund = endeGrund ?? abbruch;
  return { grund, status: grund ? CALL_FAILED : endStatusOf(conversation) };
}

export function audioTagMarken(lines: readonly Sprechzeile[]): string[] {
  return lines
    .filter(({ role }) => roleOf(role) === AGENT_ROLE)
    .flatMap(({ message: text }) => text.match(AUDIO_TAG) ?? []);
}

export function reportDoubleAnnouncements(callId: string, lines: readonly Sprechzeile[]): ReturnType<typeof findeB1Treffer> {
  const treffer = findeB1Treffer(lines);
  if (treffer.length === 0) return treffer;
  const cues = treffer.map((einTreffer) => einTreffer.cues.join("+")).join(",");
  const zeilen = [...new Set(treffer.map((einTreffer) => einTreffer.zeile))].join(",");
  console.error(
    `[el-b1] call=${callId} treffer=${String(treffer.length)} cues=${cues} zeilen=${zeilen} - ` +
      "der Agent hat denselben Inhalt doppelt angekuendigt (B1). Heuristik, NUR Diagnose.",
  );
  return treffer;
}
