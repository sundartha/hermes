import type { AnrufBeendetZustand } from "../begriffe/eingang.ts";
import { leseVerbindung, nachLaufendenSchreibern, schreibreihe, schreibVerbindung, schreibvorgaenge, wache } from "../store/eingang.js";
import { type Abhaengigkeiten, type Anrufwege, type Ende, type Endeoptionen, type Gespeichert, macheAnrufwege } from "./anruf-wege.ts";
import { macheRueckfrage, type RueckfrageAblage } from "./rueckfrage.ts";
import type { WacheRegister } from "./typen.ts";

export { macheAnrufAnlegen } from "./anruf-anlegen.ts";
export { inhaltStehtAmAnruf, leitungAmAnruf } from "./anrufstart-sql.ts";
export { zeilenZuAnrufen } from "./anruf-lesen.ts";
export { hoechstdauerAmAnruf } from "./hoechstdauer-sql.ts";
export { elevenlabsKostenFehlenVermerken, telnyxKostenFehlenVermerken } from "./kosten-fehlen-sql.ts";

interface Anrufzugriffe {
  uebernimmAnruf: Anrufwege["uebernehmen"];
  anrufHierBewacht: WacheRegister["hat"];
  bewachteAnrufe: WacheRegister["bewachte"];
  leseCall: Anrufwege["lesen"]["leseAnruf"];
  leseCallAusDatenbank: Anrufwege["lesen"]["leseAnrufAusDatenbank"];
  leseCallUngebunden: Anrufwege["lesen"]["leseAnrufUngebunden"];
  attachActiveCall: (callId: string, rahmen?: { mandant?: string }) => Gespeichert;
  activeCallsForSql: Anrufwege["suchen"]["aktive"]["fuer"];
  aktiveAnrufeAlle: Anrufwege["suchen"]["aktive"]["alle"];
  aktiveAnrufeMitSchluessel: Anrufwege["suchen"]["aktive"]["mitSchluessel"];
  anrufZumGespraech: Anrufwege["suchen"]["aktive"]["zumGespraech"];
  laufendeAnrufBeginne: Anrufwege["suchen"]["aktive"]["beginne"];
  numberHasActiveCall: Anrufwege["suchen"]["nummern"]["aktivBelegt"];
  anderesAnrufMitKonversation: Anrufwege["suchen"]["konversationen"]["anderesMitKonversation"];
  countOutboundCallsSince: Anrufwege["zaehleAusgehende"];
  addTranscript: (callId: string, role: string, text: string | undefined) => ReturnType<Anrufwege["verlauf"]["transkriptAnhaengen"]>;
  purgeTranscript: Anrufwege["verlauf"]["transkriptSchliessen"];
  endCallRecord: (callId: string, status?: AnrufBeendetZustand, optionen?: Endeoptionen) => Gespeichert;
  beendeAnrufEinmal: (callId: string, status: AnrufBeendetZustand | Ende, grund?: string | null) => Gespeichert;
  setCallEndedAt: (callId: string, status: AnrufBeendetZustand, endedAt: string) => Gespeichert;
  beendeAnrufMitGrund: (callId: string, status: AnrufBeendetZustand, angaben: Endeoptionen) => Gespeichert;
  anrufeFuerAnsicht: Anrufwege["ansichten"]["fuerAnsicht"];
  anrufFuerAnsicht: Anrufwege["ansichten"]["einzeln"];
  zaehleAnrufeSeit: Anrufwege["ansichten"]["zaehleSeit"];
  exportTenantDataGelesen: Anrufwege["ansichten"]["export"];
  posteingangGesehen: Anrufwege["ansichten"]["posteingangGesehen"];
  transkripteAufraeumen: Anrufwege["verwaltung"]["transkripteAufraeumen"];
  pruneOldData: Anrufwege["verwaltung"]["aufbewahren"];
  anrufeDesKundenLoeschen: Anrufwege["verwaltung"]["kundenLoeschen"];
}

type Anrufdaten = RueckfrageAblage &
  Anrufzugriffe &
  Anrufwege["marken"] &
  Anrufwege["felder"] &
  Anrufwege["rueckfragen"] &
  Omit<Anrufwege["verlauf"], "transkriptAnhaengen" | "transkriptSchliessen">;

export function macheAnrufdaten(abhaengigkeiten: Abhaengigkeiten): Anrufdaten {
  const { schreibend, wache } = abhaengigkeiten;
  const rueckfrage = macheRueckfrage(schreibend);
  const { uebernehmen, zaehleAusgehende, lesen, ende, marken, felder, rueckfragen, verlauf, ansichten, verwaltung, suchen } =
    macheAnrufwege(abhaengigkeiten);
  const { aktive, nummern, konversationen } = suchen;
  return {
    uebernimmAnruf: uebernehmen,

    anrufHierBewacht: wache.hat,
    bewachteAnrufe: wache.bewachte,
    leseCall: lesen.leseAnruf,
    leseCallAusDatenbank: lesen.leseAnrufAusDatenbank,
    leseCallUngebunden: lesen.leseAnrufUngebunden,
    attachActiveCall: (callId: string, { mandant }: { mandant?: string } = {}) =>
      mandant ? lesen.attachActiveCallImMandanten(callId, mandant) : lesen.attachActiveCallRow(callId),
    activeCallsForSql: aktive.fuer,
    aktiveAnrufeAlle: aktive.alle,
    aktiveAnrufeMitSchluessel: aktive.mitSchluessel,
    anrufZumGespraech: aktive.zumGespraech,
    laufendeAnrufBeginne: aktive.beginne,
    numberHasActiveCall: nummern.aktivBelegt,
    anderesAnrufMitKonversation: konversationen.anderesMitKonversation,
    countOutboundCallsSince: zaehleAusgehende,

    addTranscript: (callId: string, role: string, text: string | undefined) => verlauf.transkriptAnhaengen(callId, { role, text }),
    purgeTranscript: verlauf.transkriptSchliessen,
    transkriptGeschlossen: verlauf.transkriptGeschlossen,
    transkripteAufraeumen: verwaltung.transkripteAufraeumen,
    zusammenfassungBelegen: verlauf.zusammenfassungBelegen,
    zusammenfassungVerbraucht: verlauf.zusammenfassungVerbraucht,
    zusammenfassungSchreiben: verlauf.zusammenfassungSchreiben,
    ergebnisBeanspruchen: verlauf.ergebnisBeanspruchen,
    ergebnisFuerMeldungBeanspruchen: verlauf.ergebnisFuerMeldungBeanspruchen,
    ergebnisVerschieben: verlauf.ergebnisVerschieben,
    ergebnisSchliessen: verlauf.ergebnisSchliessen,

    markAnswered: marken.markAnswered,
    recordAnsweredUnclearReason: marken.recordAnsweredUnclearReason,
    recordElDetectorCounts: marken.recordElDetectorCounts,
    recordBridgedAt: marken.recordBridgedAt,
    markBilled: marken.markBilled,
    markInboxEntry: marken.markInboxEntry,
    noteConsultPoll: marken.noteConsultPoll,
    fortschreibeFehlerserie: marken.fortschreibeFehlerserie,

    endCallRecord: (callId: string, status: AnrufBeendetZustand = "completed", optionen: Endeoptionen = {}) => ende.beende(callId, { ...optionen, status }),
    beendeAnrufEinmal: (callId: string, status: AnrufBeendetZustand | Ende, grund?: string | null) =>
      ende.beendeEinmal(callId, typeof status === "object" ? status : { status, grund: grund ?? null }),
    setCallEndedAt: (callId: string, status: AnrufBeendetZustand, endedAt: string) => ende.beende(callId, { status, endedAt }),
    beendeAnrufMitGrund: (callId: string, status: AnrufBeendetZustand, angaben: Endeoptionen) => ende.beende(callId, { ...angaben, status }),

    recordFailureReason: felder.recordFailureReason,
    recordElevenlabsConversationId: felder.recordElevenlabsConversationId,
    recordSipCallId: felder.recordSipCallId,
    recordCostProfile: felder.recordCostProfile,
    recordCallControlId: felder.recordCallControlId,
    recordElCallControlId: felder.recordElCallControlId,
    recordActualSender: felder.recordActualSender,
    bindInboundElConversation: felder.bindInboundElConversation,
    markInboundElFallback: felder.markInboundElFallback,
    recordProviderCollectedFields: felder.recordProviderCollectedFields,
    merkeBestaetigteZeitzone: felder.merkeBestaetigteZeitzone,

    zustellungSchreiben: rueckfrage.zustellungSchreiben,
    emitConsult: rueckfragen.emitConsult,
    answerConsult: rueckfragen.answerConsult,
    takeLateOpeningAnswer: rueckfragen.takeLateOpeningAnswer,
    takeOpeningAnswerOrWait: rueckfragen.takeOpeningAnswerOrWait,
    ackConsult: rueckfragen.ackConsult,
    timeOutStagedConsult: rueckfragen.timeOutStagedConsult,
    expireOpenConsults: rueckfragen.expireOpenConsults,
    recordCallLookup: rueckfragen.recordCallLookup,
    finishCallLookup: rueckfragen.finishCallLookup,

    anrufeFuerAnsicht: ansichten.fuerAnsicht,
    anrufFuerAnsicht: ansichten.einzeln,
    zaehleAnrufeSeit: ansichten.zaehleSeit,
    exportTenantDataGelesen: ansichten.export,
    posteingangGesehen: ansichten.posteingangGesehen,
    pruneOldData: verwaltung.aufbewahren,
    anrufeDesKundenLoeschen: verwaltung.kundenLoeschen,
  };
}

export const anrufdaten = macheAnrufdaten({
  lesend: leseVerbindung,
  schreibend: schreibVerbindung,
  schreibvorgaenge,
  schreibreihe,
  wache,
  nachLaufendenSchreibern,
});
