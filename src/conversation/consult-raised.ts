import { config } from "../config.ts";
import { jetztMs, schlafe } from "../utils/zeitquelle.ts";
import { CONSULT_POLL_TICK_MS } from "../consult/delivery.ts";
import { sanitizeConsultQuestion } from "../consult/question.ts";
import { CONSULT_STATUS, CONSULT_TIMEOUT_REASON } from "../begriffe/rueckfrage.ts";
import { ANRUF_AKTIV } from "../begriffe/anruf-zustand.ts";
import { speicherBereiche } from "../store.js";
import { fehlerText } from "../utils/fehler-text.ts";
import type { TranscriptLine } from "../utils/text.ts";

interface Rueckfrage {
  id: string;
  status: string;
  askedAt?: string | null | undefined;
  askDeliveredAt?: string | null | undefined;
  ackedAt?: string | null | undefined;
  answeredFacts: number;
  answeredFactsFrom: number;
}

interface Anruf {
  id: string;
  tenantId: string;
  status?: unknown;
  consults?: Rueckfrage[] | null | undefined;
  context?: { key_facts?: string[] | null | undefined } | null | undefined;
  transcript?: TranscriptLine[] | null | undefined;
}

interface Stufen {
  deliveryDeadlineMs: number;
  ackDeadlineMs: number;
  answerDeadlineMs: number;
}

interface AbbruchSpur {
  consultId: string;
  holdMs: number;
  deliveredAfterMs: number | null;
  ackedAfterMs: number | null;
}

interface Konsultergebnis {
  kind: string;
  facts: string[];
  reason?: string;
  abortTrace?: AbbruchSpur | null;
}

type Speicher = Record<string, unknown>;

interface Bereiche {
  rueckfrage: {
    emitConsult: (callId: string, fragen: string[]) => Promise<Anruf | null | undefined>;
    takeLateOpeningAnswer: (callId: string) => Promise<{ facts: string[] }>;
    timeOutStagedConsult: (
      callId: string,
      eingabe: { consultId: string; reason: string; nowMs: number; stageMs: number },
    ) => Promise<unknown>;
  };
  rueckfrageAbschluss: {
    zustellzeitGelesen: (callId: string, tenantId: string, eventId: string) => Promise<string | null | undefined>;
    verwaisteSchliessen: (callId: string, eingabe: { nowMs: number; openMs: number }) => Promise<unknown>;
  };
  gespraech: { getCall: (callId: string) => Promise<Anruf | null | undefined> };
}

export const CONSULT_RESULT = Object.freeze({
  ANSWERED: "answered",
  REJECTED: "rejected",
  TIMEOUT: "timeout",
});

const EL_CONSULT_STAGES = Object.freeze({
  deliveryDeadlineMs: config.tenancy.elConsultDeliveryMs,
  ackDeadlineMs: config.tenancy.elConsultDeliveryMs + config.tenancy.elConsultAckMs,
  answerDeadlineMs: config.tenancy.elConsultAnswerMs,
});

const ABLAUF_SCHREIBEN_FEHLER = "[consult-raised] Ablauf der Rueckfrage schreiben fehlgeschlagen:";
const ZUSTELLZEIT_FEHLER = "[consult-raised] Zustellzeit lesen fehlgeschlagen:";

const rejected = (reason: string): Konsultergebnis => ({ kind: CONSULT_RESULT.REJECTED, facts: [], reason });
const timedOut = (reason: string, abortTrace: AbbruchSpur | null = null): Konsultergebnis => ({
  kind: CONSULT_RESULT.TIMEOUT,
  facts: [],
  reason,
  abortTrace,
});

function spanMs(vonIso: string | null | undefined, bisIso: string | null | undefined): number | null {
  const von = Date.parse(vonIso ?? "");
  const bis = Date.parse(bisIso ?? "");
  return Number.isFinite(von) && Number.isFinite(bis) ? bis - von : null;
}

function makeAbortTrace(consult: Rueckfrage, holdMs: number): AbbruchSpur {
  return {
    consultId: consult.id,
    holdMs,
    deliveredAfterMs: spanMs(consult.askedAt, consult.askDeliveredAt),
    ackedAfterMs: spanMs(consult.askDeliveredAt, consult.ackedAt),
  };
}

function expiredStage(
  consult: Rueckfrage,
  ageMs: number,
  stages: Stufen,
): { reason: string; stageMs: number } | null {
  if (!consult.askDeliveredAt && ageMs >= stages.deliveryDeadlineMs)
    return { reason: CONSULT_TIMEOUT_REASON.NOT_DELIVERED, stageMs: stages.deliveryDeadlineMs };
  if (!consult.ackedAt && ageMs >= stages.ackDeadlineMs)
    return { reason: CONSULT_TIMEOUT_REASON.NOT_ACKED, stageMs: stages.ackDeadlineMs };
  if (ageMs >= stages.answerDeadlineMs)
    return { reason: CONSULT_TIMEOUT_REASON.TIMEOUT, stageMs: stages.answerDeadlineMs };
  return null;
}

function logConsultRaised(callId: string, consultId: string, stages: Stufen): void {
  console.log(
    `[consult-raised] gestellt call=${callId} event=${consultId} ` +
      `zustellung_ms=${String(stages.deliveryDeadlineMs)} quittung_ms=${String(stages.ackDeadlineMs)} ` +
      `antwort_ms=${String(stages.answerDeadlineMs)}`,
  );
}

function keyFactsOf(call: Anruf): string[] {
  const context = call.context;
  return Array.isArray(context?.key_facts) ? context.key_facts : [];
}

function consultById(call: Anruf, consultId: string): Rueckfrage | null {
  const chain = Array.isArray(call.consults) ? call.consults : [];
  return chain.find((consult) => consult.id === consultId) ?? null;
}

export function makeConsultRaised({
  store,
  isDraining = () => false,
  stages = EL_CONSULT_STAGES,
  tickMs = CONSULT_POLL_TICK_MS,
}: {
  store: Speicher;
  isDraining?: () => boolean;
  stages?: Stufen;
  tickMs?: number;
}) {
  const bereiche: Bereiche = speicherBereiche(store);

  async function raise(callId: string, question: string): Promise<Rueckfrage | null> {
    const call = await bereiche.rueckfrage.emitConsult(callId, [question]);
    const chain = Array.isArray(call?.consults) ? call.consults : [];
    return chain.at(-1) ?? null;
  }

  function answeredFacts(call: Anruf, consult: Rueckfrage): string[] {
    const from = consult.answeredFactsFrom;
    if (!Number.isSafeInteger(from) || from < 0) return [];
    return keyFactsOf(call).slice(from, from + consult.answeredFacts);
  }

  async function zustellzeitLesen(call: Anruf, consult: Rueckfrage): Promise<string | null | undefined> {
    if (consult.askDeliveredAt) return null;
    try {
      return await bereiche.rueckfrageAbschluss.zustellzeitGelesen(call.id, call.tenantId, consult.id);
    } catch (fehler) {
      console.error(ZUSTELLZEIT_FEHLER, fehlerText(fehler));
      return null;
    }
  }

  async function ablaufSchreiben(
    callId: string,
    eingabe: { consultId: string; reason: string; nowMs: number; stageMs: number },
  ): Promise<void> {
    try {
      await bereiche.rueckfrage.timeOutStagedConsult(callId, eingabe);
    } catch (fehler) {
      console.error(ABLAUF_SCHREIBEN_FEHLER, fehlerText(fehler));
    }
  }

  async function awaitAnswer({ callId, consultId }: { callId: string; consultId: string }): Promise<Konsultergebnis> {
    const startedAtMs = jetztMs();
    for (;;) {
      const call = await bereiche.gespraech.getCall(callId);
      if (call?.status !== ANRUF_AKTIV) return timedOut("anruf_beendet");
      const consult = consultById(call, consultId);
      if (!consult) return timedOut("consult_verschwunden");
      if (consult.status === CONSULT_STATUS.ANSWERED)
        return { kind: CONSULT_RESULT.ANSWERED, facts: answeredFacts(call, consult) };
      if (consult.status !== CONSULT_STATUS.OPEN) return timedOut(consult.status);
      const gelesen = await zustellzeitLesen(call, consult);
      if (gelesen) consult.askDeliveredAt = gelesen;
      const nowMs = jetztMs();
      const ageMs = nowMs - startedAtMs;
      const stage = expiredStage(consult, ageMs, stages);
      if (stage) {
        await ablaufSchreiben(callId, {
          consultId,
          reason: stage.reason,
          nowMs,
          stageMs: stage.stageMs,
        });
        return timedOut(stage.reason, makeAbortTrace(consult, ageMs));
      }
      if (isDraining()) {
        await bereiche.rueckfrageAbschluss.verwaisteSchliessen(callId, {
          nowMs,
          openMs: stages.answerDeadlineMs,
        });
        return timedOut("drain");
      }
      await schlafe(tickMs);
    }
  }

  return async function onConsultRaised({ callId, question }: { callId: string; question: unknown }): Promise<Konsultergebnis> {
    const call = await bereiche.gespraech.getCall(callId);
    if (!call) return rejected("kein_anruf");
    const asked = sanitizeConsultQuestion(question, call.transcript);
    if (!asked) return rejected("frage_abgelehnt");
    const consult = await raise(callId, asked);
    if (!consult) return rejected("nicht_emittiert");
    logConsultRaised(callId, consult.id, stages);
    return awaitAnswer({ callId, consultId: consult.id });
  };
}

export function makeOpeningWait({
  store,
  isDraining = () => false,
  stages = EL_CONSULT_STAGES,
  tickMs = CONSULT_POLL_TICK_MS,
}: {
  store: Speicher;
  isDraining?: () => boolean;
  stages?: Stufen;
  tickMs?: number;
}) {
  const bereiche: Bereiche = speicherBereiche(store);

  return async function awaitOpening({ callId, consultId }: { callId: string; consultId: string }): Promise<Konsultergebnis> {
    const startedAtMs = jetztMs();
    for (;;) {
      const call = await bereiche.gespraech.getCall(callId);
      if (call?.status !== ANRUF_AKTIV) return timedOut("anruf_beendet");
      const consult = consultById(call, consultId);
      if (!consult) return timedOut("consult_verschwunden");
      if (consult.status === CONSULT_STATUS.ANSWERED) {
        const { facts } = await bereiche.rueckfrage.takeLateOpeningAnswer(callId);
        return facts.length ? { kind: CONSULT_RESULT.ANSWERED, facts } : timedOut("bereits_zugestellt");
      }
      if (consult.status !== CONSULT_STATUS.OPEN) return timedOut(consult.status);
      if (jetztMs() - startedAtMs >= stages.answerDeadlineMs) return timedOut(CONSULT_TIMEOUT_REASON.TIMEOUT);
      if (isDraining()) return timedOut("drain");
      await schlafe(tickMs);
    }
  };
}
