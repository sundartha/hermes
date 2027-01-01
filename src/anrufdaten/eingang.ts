import { leseVerbindung, nachLaufendenSchreibern, schreibreihe, schreibVerbindung, schreibvorgaenge, wache } from "../store/eingang.js";
import { type Abhaengigkeiten, type Anrufwege, type Ende, type Endeoptionen, type Gespeichert, macheAnrufwege } from "./anruf-wege.ts";
import { macheRueckfrage, type RueckfrageAblage } from "./rueckfrage.ts";
import type { WacheRegister } from "./typen.ts";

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
  endCallRecord: (callId: string, status?: string, optionen?: Endeoptionen) => Gespeichert;
  beendeAnrufEinmal: (callId: string, status: string | Ende, grund?: string | null) => Gespeichert;
  setCallEndedAt: (callId: string, status: string, endedAt: string) => Gespeichert;
  beendeAnrufMitGrund: (callId: string, status: string, angaben: Endeoptionen) => Gespeichert;
  anrufeFuerAnsicht: Anrufwege["ansichten"]["fuerAnsicht"];
  anrufFuerAnsicht: Anrufwege["ansichten"]["einzeln"];
  zaehleAnrufeSeit: Anrufwege["ansichten"]["zaehleSeit"];
  exportTenantDataGelesen: Anrufwege["ansichten"]["export"];
  takeInboxEntries: Anrufwege["ansichten"]["posteingangAbrufen"];
  transkripteAufraeumen: Anrufwege["verwaltung"]["transkripteAufraeumen"];
  pruneOldData: Anrufwege["verwaltung"]["aufbewahren"];
  anrufeDesKundenLoeschen: Anrufwege["verwaltung"]["kundenLoeschen"];
  offeneSprachminuten: Anrufwege["verwaltung"]["offeneSprachminuten"];
}

type Anrufdaten = RueckfrageAblage &
  Anrufzugriffe &
  Anrufwege["anlegen"] &
  Anrufwege["marken"] &
  Anrufwege["felder"] &
  Anrufwege["rueckfragen"] &
  Omit<Anrufwege["verlauf"], "transkriptAnhaengen" | "transkriptSchliessen">;

export function macheAnrufdaten(abhaengigkeiten: Abhaengigkeiten): Anrufdaten {
  const { lesend, schreibend, wache } = abhaengigkeiten;
  const rueckfrage = macheRueckfrage({ lesend, schreibend });
  const { anlegen, uebernehmen, zaehleAusgehende, lesen, ende, marken, felder, rueckfragen, verlauf, ansichten, verwaltung, suchen } =
    macheAnrufwege(abhaengigkeiten);
  const { aktive, nummern, konversationen } = suchen;
  return {
    createCall: anlegen.createCall,
    persistCall: anlegen.persistCall,
    beanspruecheAnruf: anlegen.beanspruecheAnruf,
    beanspruecheEingehend: anlegen.beanspruecheEingehend,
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
    zusammenfassungAbschliessen: verlauf.zusammenfassungAbschliessen,
    ergebnisBeanspruchen: verlauf.ergebnisBeanspruchen,
    ergebnisFuerMeldungBeanspruchen: verlauf.ergebnisFuerMeldungBeanspruchen,
    ergebnisVerschieben: verlauf.ergebnisVerschieben,
    ergebnisSchliessen: verlauf.ergebnisSchliessen,

    markAnswered: marken.markAnswered,
    recordAnsweredUnclearReason: marken.recordAnsweredUnclearReason,
    recordElDetectorCounts: marken.recordElDetectorCounts,
    recordBridgedAt: marken.recordBridgedAt,
    markBilled: marken.markBilled,
    recordWebhookAnchors: marken.recordWebhookAnchors,
    markInboxEntry: marken.markInboxEntry,
    noteConsultPoll: marken.noteConsultPoll,
    fortschreibeFehlerserie: marken.fortschreibeFehlerserie,

    endCallRecord: (callId: string, status = "completed", optionen: Endeoptionen = {}) => ende.beende(callId, { ...optionen, status }),
    beendeAnrufEinmal: (callId: string, status: string | Ende, grund?: string | null) =>
      ende.beendeEinmal(callId, typeof status === "object" ? status : { status, grund: grund ?? null }),
    setCallEndedAt: (callId: string, status: string, endedAt: string) => ende.beende(callId, { status, endedAt }),
    beendeAnrufMitGrund: (callId: string, status: string, angaben: Endeoptionen) => ende.beende(callId, { ...angaben, status }),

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

    rueckfrageGelesen: rueckfrage.rueckfrageGelesen,
    zustellungSchreiben: rueckfrage.zustellungSchreiben,
    emitConsult: rueckfragen.emitConsult,
    answerConsult: rueckfragen.answerConsult,
    markConsultAskDelivered: rueckfragen.markConsultAskDelivered,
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
    takeInboxEntries: ansichten.posteingangAbrufen,
    pruneOldData: verwaltung.aufbewahren,
    anrufeDesKundenLoeschen: verwaltung.kundenLoeschen,
    offeneSprachminuten: verwaltung.offeneSprachminuten,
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
