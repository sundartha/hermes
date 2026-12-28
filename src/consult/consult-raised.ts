import { config } from "../config.ts";
import { jetztMs, schlafe, fehlerText, type TranscriptLine } from "../utils/eingang.ts";
import { CONSULT_POLL_TICK_MS } from "./delivery.ts";
import type { AnrufAenderungen } from "./aenderungen.ts";
import { sanitizeConsultQuestion } from "./question.ts";
import { CONSULT_STATUS, CONSULT_TIMEOUT_REASON, ANRUF_AKTIV } from "../begriffe/eingang.ts";
import { speicherBereiche } from "../store/eingang.js";

interface Rueckfrage {
  id: string;
  status: string;
  askedAt?: string | null | undefined;
  askDeliveredAt?: string | null | undefined;
  ackedAt?: string | null | undefined;
  answeredFacts: number;
  answeredFactsFrom?: number;
}

interface Anruf {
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
    verwaisteSchliessen: (callId: string) => Promise<unknown>;
  };
  gespraech: { getCall: (callId: string) => Promise<Anruf | null | undefined> };
}

interface WarteOptionen {
  store: Speicher;
  aenderungen: AnrufAenderungen;
  isDraining: () => boolean;
  stages: Stufen;
  tickMs: number;
}

type WarteEingabe = Pick<WarteOptionen, "store" | "aenderungen"> & Partial<WarteOptionen>;

interface Lesung {
  call: Anruf | null | undefined;
}

type Ausgang =
  | { art: "beantwortet"; facts: string[] }
  | { art: "beendet"; reason: string }
  | { art: "drain" }
  | { art: "frist"; reason: string; stageMs: number; consult: Rueckfrage; ageMs: number };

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

function answeredFacts(call: Anruf, consult: Rueckfrage): string[] {
  const from = consult.answeredFactsFrom;
  if (from === undefined || !Number.isSafeInteger(from) || from < 0) return [];
  return keyFactsOf(call).slice(from, from + consult.answeredFacts);
}

function beurteile({ call }: Lesung, consultId: string, { ageMs, stages }: { ageMs: number; stages: Stufen }): Ausgang | null {
  if (call?.status !== ANRUF_AKTIV) return { art: "beendet", reason: "anruf_beendet" };
  const consult = consultById(call, consultId);
  if (!consult) return { art: "beendet", reason: "consult_verschwunden" };
  if (consult.status === CONSULT_STATUS.ANSWERED) return { art: "beantwortet", facts: answeredFacts(call, consult) };
  if (consult.status !== CONSULT_STATUS.OPEN) return { art: "beendet", reason: consult.status };
  const stage = expiredStage(consult, ageMs, stages);
  return stage && { art: "frist", ...stage, consult, ageMs };
}

function makeWarten({ bereiche, aenderungen, isDraining, tickMs }: Omit<WarteOptionen, "store" | "stages"> & { bereiche: Bereiche }) {
  return async function warteAufAntwort(callId: string, gestellt: Rueckfrage, stages: Stufen): Promise<Ausgang> {
    const startedAtMs = jetztMs();
    const angenommen: Lesung = { call: { status: ANRUF_AKTIV, consults: [gestellt] } };
    const anmeldung = aenderungen.anmelden<Lesung>(callId, async () => ({ call: await bereiche.gespraech.getCall(callId) }));
    const stand = (gelesen: Lesung | null) =>
      beurteile(gelesen ?? angenommen, gestellt.id, { ageMs: jetztMs() - startedAtMs, stages });
    try {
      for (;;) {
        let ausgang = stand(await anmeldung.liesBeiAenderung());
        const drain = isDraining();
        if (ausgang?.art === "frist" || (!ausgang && drain)) ausgang = stand(await anmeldung.liesFrisch());
        if (ausgang) return ausgang;
        if (drain) return { art: "drain" };
        await schlafe(tickMs);
      }
    } finally {
      anmeldung.abmelden();
    }
  };
}

export function makeConsultRaised({
  store,
  aenderungen,
  isDraining = () => false,
  stages = EL_CONSULT_STAGES,
  tickMs = CONSULT_POLL_TICK_MS,
}: WarteEingabe) {
  const bereiche: Bereiche = speicherBereiche(store);
  const warteAufAntwort = makeWarten({ bereiche, aenderungen, isDraining, tickMs });

  async function raise(callId: string, question: string): Promise<Rueckfrage | null> {
    const call = await bereiche.rueckfrage.emitConsult(callId, [question]);
    const chain = Array.isArray(call?.consults) ? call.consults : [];
    return chain.at(-1) ?? null;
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

  async function awaitAnswer(callId: string, gestellt: Rueckfrage): Promise<Konsultergebnis> {
    const ausgang = await warteAufAntwort(callId, gestellt, stages);
    switch (ausgang.art) {
      case "beantwortet":
        return { kind: CONSULT_RESULT.ANSWERED, facts: ausgang.facts };
      case "beendet":
        return timedOut(ausgang.reason);
      case "drain":
        await bereiche.rueckfrageAbschluss.verwaisteSchliessen(callId);
        return timedOut("drain");
      case "frist": {
        const { consult, reason, stageMs, ageMs } = ausgang;
        await ablaufSchreiben(callId, { consultId: consult.id, reason, nowMs: jetztMs(), stageMs });
        return timedOut(reason, makeAbortTrace(consult, ageMs));
      }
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
    return awaitAnswer(callId, consult);
  };
}

export function makeOpeningWait({
  store,
  aenderungen,
  isDraining = () => false,
  stages = EL_CONSULT_STAGES,
  tickMs = CONSULT_POLL_TICK_MS,
}: WarteEingabe) {
  const bereiche: Bereiche = speicherBereiche(store);
  const warteAufAntwort = makeWarten({ bereiche, aenderungen, isDraining, tickMs });
  const nurAntwortfrist = { ...stages, deliveryDeadlineMs: Infinity, ackDeadlineMs: Infinity };

  return async function awaitOpening({ callId, consultId }: { callId: string; consultId: string }): Promise<Konsultergebnis> {
    const gestellt = { id: consultId, status: CONSULT_STATUS.OPEN, answeredFacts: 0 };
    const ausgang = await warteAufAntwort(callId, gestellt, nurAntwortfrist);
    if (ausgang.art === "drain") return timedOut("drain");
    if (ausgang.art !== "beantwortet") return timedOut(ausgang.reason);
    const { facts } = await bereiche.rueckfrage.takeLateOpeningAnswer(callId);
    return facts.length ? { kind: CONSULT_RESULT.ANSWERED, facts } : timedOut("bereits_zugestellt");
  };
}
