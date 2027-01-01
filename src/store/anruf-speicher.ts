import type { GespeicherterAnruf, UebersetzbarerAnruf } from "../begriffe/eingang.ts";
import { config } from "../config.ts";
import type { Verbindung } from "../db/arbeitsschritt.ts";
import type { Leser } from "../db/ueber-alle-kunden.ts";
import { jetztDatum } from "../utils/eingang.ts";
import { macheAktiveAnrufeSql } from "./aktive-anrufe-sql.ts";
import { macheAnrufAnlegen } from "./anruf-anlegen.ts";
import { macheAnrufExport } from "./anruf-export-sql.ts";
import { macheAnrufFelder, zeileFehlt } from "./anruf-felder-schreiben.ts";
import { findeAnrufZuKennung, macheAnrufFinden } from "./anruf-finden.ts";
import { ANSICHT_SPALTEN, anrufAusZeile, macheAnrufSuche, wacheNachLesen, zeilenZuAnrufen } from "./anruf-lesen.ts";
import { macheAnrufNummernSql } from "./anruf-nummern-sql.ts";
import { macheRueckfragen } from "./anruf-rueckfragen.ts";
import { macheAnrufMarken, macheAnrufSchreiben } from "./anruf-schreiben.ts";
import { macheAnrufSucheSql } from "./anruf-suche-sql.ts";
import { macheAnrufUebernehmen } from "./anruf-uebernehmen-sql.ts";
import { type AnrufZeileAendern, macheAnrufZeileAendern } from "./anruf-zeile-aendern-sql.ts";
import { abgelaufenesAufraeumen, anrufeDesKundenLoeschen } from "./anrufe-loeschen-sql.ts";
import { macheAnrufendeSql } from "./anrufe.js";
import { macheAusgehendeZaehlen } from "./ausgehende-zaehlen-sql.ts";
import { faelligeTranskripteLoeschen, macheGespraechsverlauf } from "./gespraechsverlauf-sql.ts";
import { wirfGesammelt } from "./kunde-mit-faelligem.ts";
import { mitLeseFristWarten } from "./lesefrist.ts";
import { macheNachLaufendenSchreibern } from "./nach-laufenden-schreibern.ts";
import { macheOffeneSprachminutenSql } from "./offene-sprachminuten-sql.ts";
import { macheAnrufePosteingangSql } from "./posteingang-anrufe-sql.ts";
import { macheAktionspunkteSql } from "./posteingang-sql.ts";
import type { Schreibreihe } from "./schreibreihe.ts";
import type { Schreibvorgaenge } from "./schreibvorgaenge.ts";
import type { WacheRegister } from "./wache-register.ts";

interface Laeufer {
  withClient: <Ergebnis, Zeile = unknown>(arbeit: (client: Leser<Zeile>) => Promise<Ergebnis>) => Promise<Ergebnis>;
}

interface Abhaengigkeiten {
  lesend: Laeufer;
  schreibend: Laeufer;
  schreibvorgaenge: Schreibvorgaenge;
  schreibreihe: Schreibreihe;
  wache: WacheRegister;
}

interface Endeoptionen {
  grund?: string | null;
  endedAt?: string;
  abgehobenUm?: string | null;
  auflegenAusser?: string[] | null;
}

interface Ende extends Endeoptionen {
  status: string;
}

type Gespeichert = Promise<GespeicherterAnruf | null>;
type Endeschritt = (kontext: { abgehoben: string | null }, callId: string, ende: Ende) => Gespeichert;

interface Anrufende {
  beende: Endeschritt;
  beendeEinmal: Endeschritt;
}

interface Posteingangsabruf {
  limit: number;
  includeSeen: boolean;
  uebersetzen?: (anrufe: UebersetzbarerAnruf[]) => Promise<UebersetzbarerAnruf[]>;
}

function macheBeenden(anrufende: Anrufende, wache: WacheRegister) {
  const mit =
    (schritt: Endeschritt) =>
    async (callId: string, ende: Ende): Gespeichert => {
      const abgehoben = wache.abgehobenVon(callId);
      const anruf = await schritt({ abgehoben }, callId, ende);
      wache.beenden(callId);
      if (abgehoben && anruf && !anruf.answeredAt) anruf.answeredAt = abgehoben;
      return anruf;
    };
  return { beende: mit(anrufende.beende), beendeEinmal: mit(anrufende.beendeEinmal) };
}

function macheNachgefuehrt(wache: WacheRegister) {
  return <Werte extends unknown[]>(schreiben: (callId: string, ...werte: Werte) => Gespeichert) =>
    async (callId: string, ...werte: Werte): Gespeichert => {
      const anruf = await schreiben(callId, ...werte);
      wache.nachfuehren(anruf);
      return anruf;
    };
}

function macheAbheben(wache: WacheRegister, schreiben: (callId: string, abgehobenUm?: string | null) => Gespeichert) {
  return async (callId: string, abgehobenUm?: string | null): Gespeichert => {
    const abgehoben = abgehobenUm ?? jetztDatum().toISOString();
    try {
      return await schreiben(callId, abgehobenUm);
    } catch (fehler) {
      wache.abhebenMerken(callId, abgehoben);
      throw fehler;
    }
  };
}

function macheZeileAendern({ lesend, schreibreihe }: Pick<Abhaengigkeiten, "lesend" | "schreibreihe">) {
  const schreibeMitVerbindung = <T>(callId: string, arbeit: (client: Verbindung) => Promise<T>): Promise<T> =>
    schreibreihe.schreibeJeAnruf(callId, () => lesend.withClient(arbeit));
  const aendern = macheAnrufZeileAendern({ schreibeMitVerbindung, findeAnrufZuKennung, anrufAusZeile });
  const anrufZeileAendern: AnrufZeileAendern = (aenderung) => {
    const lauf = aendern(aenderung);
    schreibreihe.merke(aenderung.callId, lauf);
    return lauf;
  };
  return { schreibeMitVerbindung, anrufZeileAendern };
}

function macheAufbewahrung({ lesend, schreibend, wache }: Abhaengigkeiten) {
  return async (retentionDays = config.privacy.retentionDays, evidenceRetentionDays = config.privacy.evidenceRetentionDays) => {
    const fristen = { retentionDays, evidenceRetentionDays };
    const { geloescht, kennungen, fehler } = await abgelaufenesAufraeumen({ runner: lesend, schreiber: schreibend }, fristen);
    for (const callId of kennungen) wache.austragen(callId);
    wirfGesammelt("Aufbewahrung", fehler);
    return geloescht;
  };
}

function macheAnsichten({ lesend, schreibend, wache }: Abhaengigkeiten) {
  const anrufExport = macheAnrufExport({ runner: lesend, zeilenZuAnrufen, ansichtSpalten: ANSICHT_SPALTEN });
  const posteingang = macheAktionspunkteSql({ runner: lesend, schreiber: schreibend, findeAnrufZuKennung });
  const posteingangAnrufe = macheAnrufePosteingangSql({ runner: lesend, schreiber: schreibend, zeilenZuAnrufen });
  return {
    fuerAnsicht: anrufExport.fuerAnsicht,
    zaehleSeit: anrufExport.zaehleSeit,
    einzeln: async (callId: string, { mandant }: { mandant: string }): Gespeichert => {
      const gelesen = await anrufExport.einzelnFuerAnsicht(mandant, callId);
      wacheNachLesen(wache, { callId, nurUnter: { mandant } }, gelesen);
      return gelesen;
    },
    export: async (tenantId: string) => {
      const { calls, actionItems } = await anrufExport.lies(tenantId);
      const notifications = await posteingang.meldungenLesen(tenantId);
      const callIds = new Set<unknown>(calls.map((call) => call.id));
      return {
        tenantId,
        exportedAt: jetztDatum().toISOString(),
        calls,
        actionItems: actionItems.filter((punkt) => callIds.has(punkt.callId)),
        notifications: notifications.filter((meldung) => callIds.has(meldung["callId"])),
      };
    },
    posteingangAbrufen: async (tenantId: string, optionen: Posteingangsabruf) => {
      const aufgaben = await posteingang.aufgabenLesen(tenantId);
      const offeneTexte = (callId: string): string[] =>
        aufgaben
          .filter((punkt) => punkt["callId"] === callId && !punkt["done"])
          .reverse()
          .map((punkt) => punkt.text);
      return posteingangAnrufe.abrufen(tenantId, { ...optionen, offeneTexte, uhr: () => jetztDatum() });
    },
  };
}

function macheVerwaltung(abhaengigkeiten: Abhaengigkeiten) {
  const { lesend, schreibend } = abhaengigkeiten;
  const nachLaufendenSchreibern = macheNachLaufendenSchreibern(abhaengigkeiten);
  return {
    aufbewahren: macheAufbewahrung(abhaengigkeiten),
    transkripteAufraeumen: () => faelligeTranskripteLoeschen({ runner: lesend, schreiber: schreibend }),
    kundenLoeschen: (tenantId: string) => nachLaufendenSchreibern(tenantId, () => anrufeDesKundenLoeschen(lesend, tenantId)),
    offeneSprachminuten: macheOffeneSprachminutenSql({ runner: lesend, zeileZuAnruf: (zeile) => zeilenZuAnrufen([zeile], [], [])[0] }),
  };
}

function macheSuchen({ lesend, schreibvorgaenge }: Abhaengigkeiten) {
  const anrufFinden = macheAnrufFinden(lesend);
  const geschrieben = (callId: string): Promise<void> =>
    mitLeseFristWarten(
      schreibvorgaenge.momentaufnahme((anderer) => anderer !== undefined && anderer !== callId),
      "anruf: Lesefrist beim Schreiben anderer Anrufe abgelaufen",
    );
  return {
    aktive: macheAktiveAnrufeSql({ runner: lesend, anrufFinden }),
    nummern: macheAnrufNummernSql({ anrufFinden }),
    konversationen: macheAnrufSucheSql({ anrufFinden, geschrieben }),
  };
}

function macheSchreibwege(abhaengigkeiten: Abhaengigkeiten) {
  const { lesend: runner, wache, schreibreihe } = abhaengigkeiten;
  const lesen = macheAnrufSuche({ runner, wache, schreibreihe });
  const lese = lesen.leseAnrufInReihe;
  const { schreibeMitVerbindung, anrufZeileAendern } = macheZeileAendern(abhaengigkeiten);
  const schreibeAnruf = macheAnrufSchreiben({
    runner,
    schreibreihe,
    lese,
    zeileFehlt: (callId) => { zeileFehlt({ wache, schreibreihe }, callId); },
  });
  return {
    lesen,
    ende: macheBeenden(macheAnrufendeSql(schreibeAnruf), wache),
    marken: macheAnrufMarken({ runner, schreibreihe, lese, schreibeAnruf }),
    felder: macheAnrufFelder({ wache, schreibreihe, anrufZeileAendern, schreibeMitVerbindung }),
    rueckfragen: macheRueckfragen(anrufZeileAendern),
    verlauf: macheGespraechsverlauf({
      runner,
      schreibeJeAnruf: schreibreihe.schreibeJeAnruf,
      schreibeMitVerbindung,
      lese,
      leseMitVerbindung: lesen.leseAnrufMitClient,
    }),
  };
}

type Verlauf = ReturnType<typeof macheGespraechsverlauf>;
type Lesen = ReturnType<typeof macheAnrufSuche>;
type Aktive = ReturnType<typeof macheAktiveAnrufeSql>;
type Ansichten = ReturnType<typeof macheAnsichten>;
type Verwaltung = ReturnType<typeof macheVerwaltung>;

interface Anrufzugriffe {
  uebernimmAnruf: ReturnType<typeof macheAnrufUebernehmen>;
  anrufHierBewacht: WacheRegister["hat"];
  bewachteAnrufe: WacheRegister["bewachte"];
  leseCall: Lesen["leseAnruf"];
  leseCallAusDatenbank: Lesen["leseAnrufAusDatenbank"];
  leseCallUngebunden: Lesen["leseAnrufUngebunden"];
  attachActiveCall: (callId: string, rahmen?: { mandant?: string }) => Gespeichert;
  activeCallsForSql: Aktive["fuer"];
  aktiveAnrufeAlle: Aktive["alle"];
  aktiveAnrufeMitSchluessel: Aktive["mitSchluessel"];
  anrufZumGespraech: Aktive["zumGespraech"];
  laufendeAnrufBeginne: Aktive["beginne"];
  numberHasActiveCall: ReturnType<typeof macheAnrufNummernSql>["aktivBelegt"];
  anderesAnrufMitKonversation: ReturnType<typeof macheAnrufSucheSql>["anderesMitKonversation"];
  countOutboundCallsSince: ReturnType<typeof macheAusgehendeZaehlen>;
  addTranscript: (callId: string, role: string, text: string | undefined) => ReturnType<Verlauf["transkriptAnhaengen"]>;
  purgeTranscript: Verlauf["transkriptSchliessen"];
  endCallRecord: (callId: string, status?: string, optionen?: Endeoptionen) => Gespeichert;
  beendeAnrufEinmal: (callId: string, status: string | Ende, grund?: string | null) => Gespeichert;
  setCallEndedAt: (callId: string, status: string, endedAt: string) => Gespeichert;
  beendeAnrufMitGrund: (callId: string, status: string, angaben: Endeoptionen) => Gespeichert;
  anrufeFuerAnsicht: Ansichten["fuerAnsicht"];
  anrufFuerAnsicht: Ansichten["einzeln"];
  zaehleAnrufeSeit: Ansichten["zaehleSeit"];
  exportTenantDataGelesen: Ansichten["export"];
  takeInboxEntries: Ansichten["posteingangAbrufen"];
  transkripteAufraeumen: Verwaltung["transkripteAufraeumen"];
  pruneOldData: Verwaltung["aufbewahren"];
  anrufeDesKundenLoeschen: Verwaltung["kundenLoeschen"];
  offeneSprachminuten: Verwaltung["offeneSprachminuten"];
}

type AnrufSpeicher = Anrufzugriffe &
  ReturnType<typeof macheAnrufAnlegen> &
  ReturnType<typeof macheAnrufMarken> &
  ReturnType<typeof macheAnrufFelder> &
  ReturnType<typeof macheRueckfragen> &
  Omit<Verlauf, "transkriptAnhaengen" | "transkriptSchliessen">;

export function macheAnrufSpeicher(abhaengigkeiten: Abhaengigkeiten): AnrufSpeicher {
  const { lesend, schreibend, schreibvorgaenge, schreibreihe, wache } = abhaengigkeiten;
  const anlegen = macheAnrufAnlegen({ runner: lesend, schreiber: schreibend, wache, schreibreihe, schreibvorgaenge });
  const { lesen, ende, marken, felder, rueckfragen, verlauf } = macheSchreibwege(abhaengigkeiten);
  const ansichten = macheAnsichten(abhaengigkeiten);
  const verwaltung = macheVerwaltung(abhaengigkeiten);
  const { aktive, nummern, konversationen } = macheSuchen(abhaengigkeiten);
  const nachgefuehrt = macheNachgefuehrt(wache);
  return {
    createCall: anlegen.createCall,
    persistCall: anlegen.persistCall,
    beanspruecheAnruf: anlegen.beanspruecheAnruf,
    beanspruecheEingehend: anlegen.beanspruecheEingehend,
    uebernimmAnruf: macheAnrufUebernehmen(schreibend),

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
    countOutboundCallsSince: macheAusgehendeZaehlen(lesend),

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

    markAnswered: macheAbheben(wache, nachgefuehrt(marken.markAnswered)),
    recordAnsweredUnclearReason: marken.recordAnsweredUnclearReason,
    recordElDetectorCounts: marken.recordElDetectorCounts,
    recordBridgedAt: nachgefuehrt(marken.recordBridgedAt),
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
