import type { GespeicherterAnruf } from "../begriffe/eingang.ts";
import { anrufRueckfragen as regeln } from "../store/eingang.js";
import type { AnrufZeileAendern, Spaltenpaar } from "./anruf-zeile-aendern-sql.ts";
import type { Anrufbestand, Feldaenderung } from "./typen.ts";

const alsJson = (wert: unknown) => (wert ? JSON.stringify(wert) : null);
const RUECKFRAGEN: readonly Spaltenpaar[] = [["consults", "consults", alsJson]];
const RUECKFRAGEN_UND_ANGABEN: readonly Spaltenpaar[] = [...RUECKFRAGEN, ["context", "context", alsJson]];
const SUCHPROTOKOLL: readonly Spaltenpaar[] = [["lookup_log", "lookupLog", alsJson]];

type Regel<Werte extends unknown[], Ergebnis> = (bestand: Anrufbestand, callId: string, ...werte: Werte) => Ergebnis;
type AufZeile<R> = R extends Regel<infer Werte, infer Ergebnis> ? (callId: string, ...werte: Werte) => Promise<Ergebnis> : never;

interface Suchausgang {
  ok: boolean;
  factCount: number;
  dauerMs: number;
}

interface Rueckfragen {
  emitConsult: (callId: string, fragen: unknown) => Promise<GespeicherterAnruf | null>;
  answerConsult: AufZeile<typeof regeln.answerConsult>;
  ackConsult: AufZeile<typeof regeln.ackConsult>;
  markConsultAskDelivered: AufZeile<typeof regeln.markConsultAskDelivered>;
  timeOutStagedConsult: AufZeile<typeof regeln.timeOutStagedConsult>;
  expireOpenConsults: (callId: string) => Promise<GespeicherterAnruf | null>;
  takeLateOpeningAnswer: AufZeile<typeof regeln.takeLateOpeningAnswer>;
  takeOpeningAnswerOrWait: AufZeile<typeof regeln.takeOpeningAnswerOrWait>;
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
  const stellen = aufZeile(RUECKFRAGEN, regeln.emitConsult);
  const verfallen = aufZeile(RUECKFRAGEN, regeln.expireOpenConsults);
  const suchen = aufZeile(SUCHPROTOKOLL, regeln.recordCallLookup);
  const sucheAbschliessen = aufZeile(SUCHPROTOKOLL, regeln.finishCallLookup);
  return {
    emitConsult: async (callId, fragen) => (await stellen(callId, fragen)).call,
    answerConsult: aufZeile(RUECKFRAGEN_UND_ANGABEN, regeln.answerConsult),
    ackConsult: aufZeile(RUECKFRAGEN, regeln.ackConsult),
    markConsultAskDelivered: aufZeile(RUECKFRAGEN, regeln.markConsultAskDelivered),
    timeOutStagedConsult: aufZeile(RUECKFRAGEN, regeln.timeOutStagedConsult),
    expireOpenConsults: async (callId) => (await verfallen(callId)).call,
    takeLateOpeningAnswer: aufZeile(RUECKFRAGEN, regeln.takeLateOpeningAnswer),
    takeOpeningAnswerOrWait: aufZeile(RUECKFRAGEN, regeln.takeOpeningAnswerOrWait),
    recordCallLookup: async (callId, query) => (await suchen(callId, query)).seq,
    finishCallLookup: async (callId, seq, ausgang) => (await sucheAbschliessen(callId, { seq, ...ausgang })).changed,
  };
}
