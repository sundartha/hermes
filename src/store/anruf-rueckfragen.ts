import {
  type GespeicherteRueckfrage,
  type GespeicherterAnruf,
  type Nachschlageeintrag,
  ANRUF_AKTIV,
  CONSULT_ANSWER,
  CONSULT_STATUS,
  CONSULT_WAIT,
  isInCallConsult,
  istWartbareKlingelRueckfrage,
  istZustellbareKlingelAntwort,
  rueckfrageInFrist,
  rueckfrageKennung,
  verfalleneRueckfrage,
} from "../begriffe/eingang.ts";
import { jetztDatum } from "../utils/eingang.ts";
import type { Anrufbestand, Feldaenderung } from "./anruf-felder.ts";
import type { AnrufZeileAendern, Spaltenpaar } from "./anruf-zeile-aendern-sql.ts";
import { getCall } from "./zustand/grundzugriffe.ts";

const alsJson = (wert: unknown) => (wert ? JSON.stringify(wert) : null);
const RUECKFRAGEN: readonly Spaltenpaar[] = [["consults", "consults", alsJson]];
const RUECKFRAGEN_UND_ANGABEN: readonly Spaltenpaar[] = [...RUECKFRAGEN, ["context", "context", alsJson]];
const SUCHPROTOKOLL: readonly Spaltenpaar[] = [["lookup_log", "lookupLog", alsJson]];

type Ausgang = (typeof CONSULT_ANSWER)[keyof typeof CONSULT_ANSWER];

interface Gestellt extends Feldaenderung {
  consult: GespeicherteRueckfrage | null;
}

interface Quittiert extends Feldaenderung {
  outcome: Ausgang;
}

interface Beantwortet extends Quittiert {
  mergedFacts: number;
}

interface Klingelantwort extends Feldaenderung {
  facts: string[];
  questions: string[];
}

interface KlingelantwortOderWarten extends Klingelantwort {
  waitFor: string | null;
}

interface Fristablauf extends Feldaenderung {
  wait: (typeof CONSULT_WAIT)[keyof typeof CONSULT_WAIT];
}

interface Nachgeschlagen extends Feldaenderung {
  seq: number | null;
}

interface Antwort {
  eventId: unknown;
  facts: string[];
  nowMs: number;
  openMs: number;
}

interface Stufe {
  consultId: string;
  reason: string;
  nowMs: number;
  stageMs: number;
}

interface Suchausgang {
  ok: boolean;
  factCount: number;
  dauerMs: number;
}

type OffeneRueckfrage =
  | { call: GespeicherterAnruf; consult: GespeicherteRueckfrage; outcome: null }
  | { call: GespeicherterAnruf | null; outcome: Ausgang };

const jetztIso = () => jetztDatum().toISOString();

function rueckfrageMit(call: GespeicherterAnruf | null, kennung: unknown): GespeicherteRueckfrage | undefined {
  return Array.isArray(call?.consults) ? call.consults.find(({ id }) => id === kennung) : undefined;
}

function rueckfragenMit(call: GespeicherterAnruf, betroffen: GespeicherteRueckfrage[], werte: Partial<GespeicherteRueckfrage>): GespeicherteRueckfrage[] {
  return (call.consults ?? []).map((eintrag) => (betroffen.includes(eintrag) ? { ...eintrag, ...werte } : eintrag));
}

function offeneRueckfrageZu(bestand: Anrufbestand, callId: string, eventId: unknown): OffeneRueckfrage {
  const call = getCall(bestand, callId);
  if (call?.status !== ANRUF_AKTIV) return { call, outcome: CONSULT_ANSWER.CALL_ENDED };
  const consult = rueckfrageMit(call, eventId);
  if (!consult) return { call, outcome: CONSULT_ANSWER.UNKNOWN_EVENT };
  if (consult.status !== CONSULT_STATUS.OPEN) return { call, outcome: CONSULT_ANSWER.ALREADY_ANSWERED };
  return { call, consult, outcome: null };
}

export function emitConsult(bestand: Anrufbestand, callId: string, fragen: unknown): Gestellt {
  const call = getCall(bestand, callId);
  const questions = Array.isArray(fragen) ? fragen.flatMap((frage: unknown) => (typeof frage === "string" && frage ? [frage] : [])) : [];
  if (!call || questions.length === 0) return { call, changed: false, consult: null };
  const bisher = call.consults ?? [];
  const consult: GespeicherteRueckfrage = {
    id: rueckfrageKennung(bisher.length),
    seq: bisher.length,
    questions,
    status: CONSULT_STATUS.OPEN,
    askedAt: jetztIso(),
    answeredAt: null,
    answeredFacts: 0,
    answeredFactsFrom: 0,
  };
  call.consults = [...bisher, consult];
  return { call, changed: true, consult };
}

export function answerConsult(bestand: Anrufbestand, callId: string, { eventId, facts, nowMs, openMs }: Antwort): Beantwortet {
  const gefunden = offeneRueckfrageZu(bestand, callId, eventId);
  const { call } = gefunden;
  if (gefunden.outcome !== null) return { call, changed: false, outcome: gefunden.outcome, mergedFacts: 0 };
  const { consult } = gefunden;
  if (isInCallConsult(gefunden.call, consult) && !rueckfrageInFrist(consult, { nowMs, fristMs: openMs }))
    return { call, changed: false, outcome: CONSULT_ANSWER.DEADLINE_PASSED, mergedFacts: 0 };
  const bekannt = gefunden.call.context?.key_facts ?? [];
  if (facts.length > 0) gefunden.call.context = { ...gefunden.call.context, key_facts: [...bekannt, ...facts] };
  gefunden.call.consults = rueckfragenMit(gefunden.call, [consult], {
    status: CONSULT_STATUS.ANSWERED,
    answeredAt: jetztIso(),
    answeredFacts: facts.length,
    answeredFactsFrom: bekannt.length,
  });
  return { call, changed: true, outcome: CONSULT_ANSWER.ACCEPTED, mergedFacts: facts.length };
}

export function ackConsult(bestand: Anrufbestand, callId: string, { eventId }: { eventId: unknown }): Quittiert {
  const gefunden = offeneRueckfrageZu(bestand, callId, eventId);
  const { call } = gefunden;
  if (gefunden.outcome !== null) return { call, changed: false, outcome: gefunden.outcome };
  if (gefunden.consult.ackedAt) return { call, changed: false, outcome: CONSULT_ANSWER.ACCEPTED };
  gefunden.call.consults = rueckfragenMit(gefunden.call, [gefunden.consult], { ackedAt: jetztIso() });
  return { call, changed: true, outcome: CONSULT_ANSWER.ACCEPTED };
}

export function markConsultAskDelivered(bestand: Anrufbestand, callId: string, eventId: string): Feldaenderung {
  const call = getCall(bestand, callId);
  const consult = rueckfrageMit(call, eventId);
  if (!call || consult?.status !== CONSULT_STATUS.OPEN || consult.askDeliveredAt) return { call, changed: false };
  call.consults = rueckfragenMit(call, [consult], { askDeliveredAt: jetztIso() });
  return { call, changed: true };
}

export function timeOutStagedConsult(bestand: Anrufbestand, callId: string, { consultId, reason, nowMs, stageMs }: Stufe): Fristablauf {
  const call = getCall(bestand, callId);
  const consult = rueckfrageMit(call, consultId);
  if (!call || consult?.status !== CONSULT_STATUS.OPEN || rueckfrageInFrist(consult, { nowMs, fristMs: stageMs }))
    return { call, changed: false, wait: CONSULT_WAIT.NONE };
  call.consults = rueckfragenMit(call, [consult], { status: CONSULT_STATUS.TIMED_OUT, timeoutReason: reason });
  return { call, changed: true, wait: CONSULT_WAIT.TIMED_OUT };
}

export function expireOpenConsults(bestand: Anrufbestand, callId: string): Feldaenderung {
  const call = getCall(bestand, callId);
  if (!Array.isArray(call?.consults) || !call.consults.some(({ status }) => status === CONSULT_STATUS.OPEN)) return { call, changed: false };
  call.consults = call.consults.map(verfalleneRueckfrage);
  return { call, changed: true };
}

export function takeLateOpeningAnswer(bestand: Anrufbestand, callId: string): Klingelantwort {
  const call = getCall(bestand, callId);
  const grenzeMs = Date.parse(call?.elBoundAt ?? "");
  const zustellbar = (call?.consults ?? []).filter((consult) => istZustellbareKlingelAntwort(consult, grenzeMs));
  if (!call || zustellbar.length === 0) return { call, changed: false, facts: [], questions: [] };
  const angaben = call.context?.key_facts ?? [];
  call.consults = rueckfragenMit(call, zustellbar, { deliveredAt: jetztIso() });
  return {
    call,
    changed: true,
    facts: zustellbar.flatMap(({ answeredFactsFrom, answeredFacts }) => angaben.slice(answeredFactsFrom, answeredFactsFrom + answeredFacts)),
    questions: zustellbar.flatMap(({ questions }) => questions),
  };
}

export function takeOpeningAnswerOrWait(bestand: Anrufbestand, callId: string): KlingelantwortOderWarten {
  const antwort = takeLateOpeningAnswer(bestand, callId);
  const { call } = antwort;
  const grenzeMs = Date.parse(call?.elBoundAt ?? "");
  const offen = antwort.changed ? undefined : call?.consults?.find((consult) => istWartbareKlingelRueckfrage(consult, grenzeMs));
  if (!call || !offen) return { ...antwort, waitFor: null };
  call.consults = rueckfragenMit(call, [offen], { openingAwaitedAt: jetztIso() });
  return { ...antwort, changed: true, questions: offen.questions, waitFor: offen.id };
}

export function recordCallLookup(bestand: Anrufbestand, callId: string, query: string): Nachgeschlagen {
  const call = getCall(bestand, callId);
  if (!call || !query) return { call, changed: false, seq: null };
  const bisher = call.lookupLog ?? [];
  const eintrag: Nachschlageeintrag = { seq: bisher.length, query, askedAt: jetztIso(), dauerMs: null, ok: null, factCount: null };
  call.lookupLog = [...bisher, eintrag];
  return { call, changed: true, seq: eintrag.seq };
}

export function finishCallLookup(
  bestand: Anrufbestand,
  callId: string,
  { seq, ...ausgang }: Suchausgang & { seq: number | null },
): Feldaenderung {
  const call = getCall(bestand, callId);
  if (!Array.isArray(call?.lookupLog) || !call.lookupLog.some((eintrag) => eintrag.seq === seq)) return { call, changed: false };
  call.lookupLog = call.lookupLog.map((eintrag) => (eintrag.seq === seq ? { ...eintrag, ...ausgang } : eintrag));
  return { call, changed: true };
}

type Regel<Werte extends unknown[], Ergebnis> = (bestand: Anrufbestand, callId: string, ...werte: Werte) => Ergebnis;
type AufZeile<R> = R extends Regel<infer Werte, infer Ergebnis> ? (callId: string, ...werte: Werte) => Promise<Ergebnis> : never;

interface Rueckfragen {
  emitConsult: (callId: string, fragen: unknown) => Promise<GespeicherterAnruf | null>;
  answerConsult: AufZeile<typeof answerConsult>;
  ackConsult: AufZeile<typeof ackConsult>;
  markConsultAskDelivered: AufZeile<typeof markConsultAskDelivered>;
  timeOutStagedConsult: AufZeile<typeof timeOutStagedConsult>;
  expireOpenConsults: (callId: string) => Promise<GespeicherterAnruf | null>;
  takeLateOpeningAnswer: AufZeile<typeof takeLateOpeningAnswer>;
  takeOpeningAnswerOrWait: AufZeile<typeof takeOpeningAnswerOrWait>;
  recordCallLookup: (callId: string, query: string) => Promise<number | null>;
  finishCallLookup: (callId: string, seq: number | null, ausgang: Suchausgang) => Promise<boolean>;
}

export function macheRueckfragen(anrufZeileAendern: AnrufZeileAendern): Rueckfragen {
  const aufZeile =
    <Werte extends unknown[], Ergebnis extends Feldaenderung>(spalten: readonly Spaltenpaar[], regel: Regel<Werte, Ergebnis>) =>
    async (callId: string, ...werte: Werte): Promise<Ergebnis> => {
      let ergebnis = regel({ calls: [] }, callId, ...werte);
      await anrufZeileAendern({
        callId,
        spalten,
        anwenden: (bestand, id) => {
          ergebnis = regel(bestand, id, ...werte);
          return ergebnis.changed;
        },
      });
      return ergebnis;
    };
  const stellen = aufZeile(RUECKFRAGEN, emitConsult);
  const verfallen = aufZeile(RUECKFRAGEN, expireOpenConsults);
  const suchen = aufZeile(SUCHPROTOKOLL, recordCallLookup);
  const sucheAbschliessen = aufZeile(SUCHPROTOKOLL, finishCallLookup);
  return {
    emitConsult: async (callId, fragen) => (await stellen(callId, fragen)).call,
    answerConsult: aufZeile(RUECKFRAGEN_UND_ANGABEN, answerConsult),
    ackConsult: aufZeile(RUECKFRAGEN, ackConsult),
    markConsultAskDelivered: aufZeile(RUECKFRAGEN, markConsultAskDelivered),
    timeOutStagedConsult: aufZeile(RUECKFRAGEN, timeOutStagedConsult),
    expireOpenConsults: async (callId) => (await verfallen(callId)).call,
    takeLateOpeningAnswer: aufZeile(RUECKFRAGEN, takeLateOpeningAnswer),
    takeOpeningAnswerOrWait: aufZeile(RUECKFRAGEN, takeOpeningAnswerOrWait),
    recordCallLookup: async (callId, query) => (await suchen(callId, query)).seq,
    finishCallLookup: async (callId, seq, ausgang) => (await sucheAbschliessen(callId, { seq, ...ausgang })).changed,
  };
}
