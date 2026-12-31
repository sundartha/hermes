import { abfragefristAnRolleSetzen } from "../db/abfragefrist.ts";
import { laufendeAdresse } from "../utils/eingang.ts";
import { macheSpeicherSperre } from "./sperre.js";
import { macheAnrufStaende } from "./anruf-stand-sql.ts";
import { macheTagessummen } from "./tagessummen-sql.ts";
import { macheKundenkennzahlen } from "./kundenkennzahlen-sql.ts";
import { macheDatenbankzustand } from "./datenbankzustand-sql.ts";
import { rueckfrageLeser } from "./rueckfrage-sql.js";
import { besitzLage as besitzLageVon, makeInstanzTakt, uebernimmAnruf as uebernimmAnrufVon } from "./instanz-besitz.js";
import { macheFristenSql } from "./fristen-sql.js";
import { macheWacheRegister } from "./wache-register.ts";
import { macheSchreibvorgaenge } from "./schreibvorgaenge.ts";
import { makePostgresAnrufstartFehler } from "./anrufstart-fehler-sql.ts";
import { makePostgresAnrufstartMarker } from "./anrufstart-marker.js";
import { makePostgresLeitungsplaetze } from "./leitungsplaetze-pg.js";
import { macheErgebnisUebersetztFassade, makePostgresErgebnisUebersetzt } from "./ergebnis-uebersetzt.ts";
import { macheAnrufkostenFassade, makePostgresAnrufkosten } from "./anrufkosten-sql.ts";
import { makePostgresPreisliste } from "./preisliste-sql.ts";
import { macheTexteFassade, makePostgresTexteErzeugt } from "./texte-erzeugt.ts";
import { fristenEintraege, macheVorspannFristenSql } from "./vorspann-fristen-sql.js";
import { makePostgresVorspannZustand } from "./vorspann-zustand.js";
import { macheLeitungAuflegenSql } from "./leitung-auflegen-sql.ts";
import { macheLeitungNachfrageSql } from "./leitung-nachfrage-sql.ts";
import { createPgPoolRunner, mitDirekterVerbindung } from "./pg-runner.js";
export { makeAuditStore } from "./audit-store.js";
export { makeDurableAudit } from "./durable-audit.js";

async function oeffnePgSpeicher(makePgStore, { runner, schreibvorgaenge, direkt }) {
  const wache = macheWacheRegister();
  const store = makePgStore(runner, { wache, schreibvorgaenge });
  await direkt(async (startRunner) => {
    await startRunner.withClient(abfragefristAnRolleSetzen);
    await store.init(startRunner);
  });
  return store;
}

function fristenSchreiber({ runner, store }) {
  const fristen = () => makePostgresFristen(runner);
  const jeAnruf = (art) => (anfrage) => store.schreibeJeAnruf(anfrage.callId, () => fristen()[art](anfrage));
  return {
    setzeHoechstdauerFrist: jeAnruf("setzeHoechstdauer"),
    setzeGeldFrist: jeAnruf("setzeGeld"),
    setzeAbfrageFrist: jeAnruf("setzeAbfrage"),
    fortschreibeFehlerserie: jeAnruf("fortschreibeFehlerserie"),
    setzeUebergabeFrist: jeAnruf("setzeUebergabe"),
  };
}

export const eigeneKennung = async () => (await import("./eigene-kennung.ts")).EIGENE_KENNUNG;

async function createPgBackend() {
  const [{ config }, kennung] = await Promise.all([import("../config.ts"), eigeneKennung()]);
  const {
    makePgStore,
    macheRueckfrageSql,
  } = await import("./pg.js");
  const { leiteSchluesselAb, makeWebhookZustellung, planeLoeschtakt } = await import("./webhook-zustellung.js");
  const startSperre = await import("./start-sperre.js");
  const { makeStripeEreignisRegister } = await import("./stripe-ereignis-register.js");
  const { makePostgresTtsAblage } = await import("./tts-ablage.js");
  const { runner, poolZustand } = await createPgPoolRunner(laufendeAdresse(config.store));
  const direkt = (arbeit) => mitDirekterVerbindung(config.store.databaseUrl, arbeit);
  const schreibvorgaenge = macheSchreibvorgaenge();
  const schreiber = schreibvorgaenge.laeufer(runner);
  const store = await oeffnePgSpeicher(makePgStore, { runner, schreibvorgaenge, direkt });
  const zustellungsSchluessel = leiteSchluesselAb(config.auth.webhookZustellungSecret);
  const webhookZustellung = zustellungsSchluessel
    ? makeWebhookZustellung({ runner: schreiber, schluessel: zustellungsSchluessel })
    : null;
  const starteZustellungsLoeschtakt = (zeitplan) =>
    planeLoeschtakt({
      zeitplan,
      runner,
      taktMs: config.store.webhookZustellungLoeschtaktMs,
      mitAblage: Boolean(webhookZustellung),
    });
  const mitStartSperre = (routine, arbeit) => direkt((startRunner) => startSperre.mitStartSperre(startRunner, routine, arbeit));
  const nummernVorhanden = () => startSperre.nummernVorhanden(runner);
  const startBestand = () => startSperre.startBestand(runner);
  const uebernimmAnruf = (anfrage) => uebernimmAnrufVon(schreiber, { ...anfrage, kennung });
  const starteInstanzTakt = async (optionen) => {
    const takt = makeInstanzTakt(runner, { ...optionen, kennung });
    await takt.starten();
    return { stoppen: takt.stoppen, abmelden: takt.abmelden };
  };
  return {
    ...store,
    poolZustand,
    pruefeVerbindung: () => runner.withClient((client) => client.query("SELECT 1")),
    webhookZustellung,
    stripeEreignisRegister: makeStripeEreignisRegister(schreiber),
    leitungsplaetze: makePostgresLeitungsplaetze(schreiber),
    anrufstartMarker: makePostgresAnrufstartMarker(schreiber),
    anrufstartFehler: makePostgresAnrufstartFehler(schreiber),
    texteErzeugt: makePostgresTexteErzeugt(runner),
    ergebnisUebersetzt: makePostgresErgebnisUebersetzt(runner, schreiber), anrufkosten: makePostgresAnrufkosten(runner, schreiber),
    preisliste: makePostgresPreisliste(runner),
    ttsAblage: makePostgresTtsAblage(runner, { ttlMs: config.voice.elevenLabsPlayTts.tokenTtlMs }),
    vorspannZustand: makePostgresVorspannZustand({ runner, schreiber }),
    ...macheLeitungAuflegenSql({ runner, schreiber }),
    ...macheLeitungNachfrageSql({ runner, schreiber }),
    ...fristenEintraege({ vorspann: macheVorspannFristenSql({ runner, schreiber }), uebrige: makePostgresFristen(runner).faellige }),
    ...fristenSchreiber({ runner, store }),
    starteZustellungsLoeschtakt,
    mitStartSperre,
    nummernVorhanden,
    startBestand,
    besitzLage: () => besitzLageVon(runner, kennung),
    uebernimmAnruf,
    starteInstanzTakt,
    anrufStaende: macheAnrufStaende(runner),
    tagessummen: macheTagessummen(runner),
    ...macheKundenkennzahlen(runner, { kennung, aufbewahrungTage: config.privacy.retentionDays }),
    datenbankzustand: macheDatenbankzustand(runner),
    ...rueckfrageLeser(macheRueckfrageSql({ runner, schreiber })),
  };
}

let offenesBackend = null;
let oeffnung = null;

const aktiveLeitungsplaetze = () => geoeffnetesBackend().leitungsplaetze;

export const leitungsplaetze = {
  pruefenAusgehend: (anfrage) => aktiveLeitungsplaetze().pruefenAusgehend(anfrage),
  belegenAusgehend: (anfrage) => aktiveLeitungsplaetze().belegenAusgehend(anfrage),
  belegung: () => aktiveLeitungsplaetze().belegung(),
  belegteAnrufe: (callIds) => aktiveLeitungsplaetze().belegteAnrufe(callIds),
};

const aktiverAnrufstartMarker = () => geoeffnetesBackend().anrufstartMarker;

export const anrufstartMarker = {
  setze: (anfrage) => aktiverAnrufstartMarker().setze(anfrage),
  lies: (callId) => aktiverAnrufstartMarker().lies(callId),
  vermerkeAuftrag: (auftrag) => aktiverAnrufstartMarker().vermerkeAuftrag(auftrag),
  nimmAusZuordnung: (callId) => aktiverAnrufstartMarker().nimmAusZuordnung(callId),
  ordneLeitungZu: (meldung) => aktiverAnrufstartMarker().ordneLeitungZu(meldung),
};

const aktiveAnrufstartFehler = () => geoeffnetesBackend().anrufstartFehler;

export const anrufstartFehler = {
  ablegen: (meldung) => aktiveAnrufstartFehler().ablegen(meldung),
  grundZu: (conversationId) => aktiveAnrufstartFehler().grundZu(conversationId),
};

const aktiverStripeAbgleich = () => geoeffnetesBackend().stripeAbgleich;

export const stripeAbgleich = {
  melde: (kunde) => aktiverStripeAbgleich().melde(kunde),
  uhr: () => aktiverStripeAbgleich().uhr(),
  ergebnisSeit: (kunde, zeit) => aktiverStripeAbgleich().ergebnisSeit(kunde, zeit),
  erledige: (kunde, gelesen) => aktiverStripeAbgleich().erledige(kunde, gelesen),
  lage: (kunde) => aktiverStripeAbgleich().lage(kunde),
  vermerkeFehlversuch: (kunde, versuch) => aktiverStripeAbgleich().vermerkeFehlversuch(kunde, versuch),
  faellige: (jetzt) => aktiverStripeAbgleich().faellige(jetzt),
  zuAlarmieren: (abVersuchen) => aktiverStripeAbgleich().zuAlarmieren(abVersuchen),
  vermerkeAlarm: (kunden, jetzt) => aktiverStripeAbgleich().vermerkeAlarm(kunden, jetzt),
  loescheErledigte: (vor) => aktiverStripeAbgleich().loescheErledigte(vor),
};

export const texteErzeugt = macheTexteFassade(() => offenesBackend?.texteErzeugt);
export const ergebnisUebersetzt = macheErgebnisUebersetztFassade(() => geoeffnetesBackend().ergebnisUebersetzt);
export const anrufkosten = macheAnrufkostenFassade(() => geoeffnetesBackend().anrufkosten);

const aktivePreisliste = () => geoeffnetesBackend().preisliste;

export const preisliste = {
  stand: () => aktivePreisliste().stand(),
  hatPreise: () => aktivePreisliste().hatPreise(),
  preisJeMinute: (nummern) => aktivePreisliste().preisJeMinute(nummern),
  mitVorwahlpreisen: (arbeit) => aktivePreisliste().mitVorwahlpreisen(arbeit),
  uebernimm: (fassung) => aktivePreisliste().uebernimm(fassung),
};

export { makePostgresAnrufstartMarker, makePostgresLeitungsplaetze, makePostgresPreisliste, macheTagessummen, macheDatenbankzustand };

export const ttsAblage = {
  ablegen: (token, audio, optionen) => offenesBackend.ttsAblage.ablegen(token, audio, optionen),
  holen: (token) => offenesBackend.ttsAblage.holen(token),
  lesen: (token) => offenesBackend.ttsAblage.lesen(token),
  freigeben: (token) => offenesBackend.ttsAblage.freigeben(token),
};

const aktiverVorspannZustand = () => geoeffnetesBackend().vorspannZustand;

export const vorspannZustand = {
  anlegen: (anfrage) => aktiverVorspannZustand().anlegen(anfrage),
  raeumeAbgelaufene: () => aktiverVorspannZustand().raeumeAbgelaufene(),
  leseText: (anfrage) => aktiverVorspannZustand().leseText(anfrage),
  loesche: (anfrage) => aktiverVorspannZustand().loesche(anfrage),
  lade: (anfrage) => aktiverVorspannZustand().lade(anfrage),
  setzeCallee: (anfrage) => aktiverVorspannZustand().setzeCallee(anfrage),
  beanspruecheAbgehoben: (anfrage) => aktiverVorspannZustand().beanspruecheAbgehoben(anfrage),
  beanspruecheMarke: (anfrage) => aktiverVorspannZustand().beanspruecheMarke(anfrage),
  entnimm: (anfrage) => aktiverVorspannZustand().entnimm(anfrage),
  speichere: (anfrage) => aktiverVorspannZustand().speichere(anfrage),
  legeAufgelegtAn: (anfrage) => aktiverVorspannZustand().legeAufgelegtAn(anfrage),
};

export const makePostgresFristen = (runner) => macheFristenSql({ runner, besitzLage: async () => besitzLageVon(runner, await eigeneKennung()) });

function setzeBackend(neu) {
  offenesBackend = neu;
  webhookZustellung = neu.webhookZustellung;
  stripeEreignisRegister = neu.stripeEreignisRegister;
  recordUsageEventBestaetigt = neu.recordUsageEventBestaetigt;
  recordUsageEventOhneVormerkung = neu.recordUsageEventOhneVormerkung;
}

async function pgOeffnen() {
  let ursache = null;
  try {
    setzeBackend(await createPgBackend());
  } catch (err) {
    ursache = err && err.message ? err.message : String(err);
  }
  if (ursache !== null) {
    console.error(
      "[store] FATAL: pg-Backend nicht initialisierbar. " +
        "DB unerreichbar oder Init fehlgeschlagen. Ursache: " +
        ursache,
    );
    process.exit(1);
  }
}

export function oeffneSpeicher() {
  if (!oeffnung) {
    oeffnung = pgOeffnen();
  }
  return oeffnung;
}

function geoeffnetesBackend() {
  if (offenesBackend) return offenesBackend;
  throw new Error("[store] Speicher nicht geoeffnet: oeffneSpeicher() muss vor dem ersten Zugriff laufen.");
}

const backend = new Proxy(
  {},
  { get: (_ziel, name) => (...argumente) => geoeffnetesBackend()[name](...argumente) },
);

export const zustellungSchreiben = async (...argumente) =>
  geoeffnetesBackend().zustellungSchreiben?.(...argumente);

export const getCall = (callId) => geoeffnetesBackend().getCall?.(callId);

export let webhookZustellung = null;
export let stripeEreignisRegister = null;
export let recordUsageEventBestaetigt = null;
export let recordUsageEventOhneVormerkung = null;

export const {
  poolZustand,
  pruefeVerbindung,
  starteZustellungsLoeschtakt,
  faelligeFristen,
  setzeHoechstdauerFrist,
  setzeGeldFrist,
  setzeAbfrageFrist,
  fortschreibeFehlerserie,
  setzeUebergabeFrist,
  vermerkeAuflegen,
  faelligeAuflegungen,
  verschiebeAuflegen,
  auflegenErledigt,
  kundeDerLeitung,
  faelligeNachfragen,
  vermerkeLeitungLebt,
  setzeVorspannFrist,
  leereVorspannFrist,
  mitStartSperre,
  nummernVorhanden,
  startBestand,
  besitzLage,
  uebernimmAnruf,
  starteInstanzTakt,
  anrufpauseGelesen,
  mandantSperreGelesen,
  identitaetSetzenFallsLeer,
  rueckfrageGelesen,
  anrufStaende,
  tagessummen,
  kundenkennzahlen,
  kundenkennzahlenFesthalten,
  datenbankzustand,
  ausfallSql,
  nummernSql,
  nummernkaufSql,
  plattformBindungenLesen,
  plattformBindungenAbgleichen,
  eigenePlattformBindungenSchliessen,
  plattformBindungenWiederOeffnen,
  schreibvorgaengeAbwarten,
  imArbeitsschritt,
  newId,
  createCall,
  persistCall,
  beanspruecheAnruf,
  beanspruecheEingehend,
  anrufHierBewacht,
  bewachteAnrufe,
  leseCall,
  leseCallUngebunden,
  leseCallAusDatenbank,
  attachActiveCall,
  addTranscript,
  purgeTranscript,
  markAnswered,
  recordAnsweredUnclearReason,
  endCallRecord,
  beendeAnrufEinmal,
  setCallEndedAt,
  beendeAnrufMitGrund,
  markBilled,
  recordWebhookAnchors,
  markInboxEntry,
  takeInboxEntries,
  recordFailureReason,
  recordElevenlabsConversationId,
  recordSipCallId,
  recordCostProfile,
  recordCallControlId,
  recordElCallControlId,
  bindInboundElConversation,
  markInboundElFallback,
  recordActualSender,
  recordElDetectorCounts,
  recordBridgedAt,
  recordProviderCallResult,
  recordProviderCollectedFields,
  recordCalleeConfirmedTimezone,
  emitConsult,
  answerConsult,
  markConsultAskDelivered,
  takeLateOpeningAnswer,
  takeOpeningAnswerOrWait,
  ackConsult,
  timeOutStagedConsult,
  expireOpenConsults,
  pendingConsult,
  noteConsultPoll,
  recordCallLookup,
  finishCallLookup,
  countNoSpeechTurn,
  clearNoSpeechStreak,
  countOutboundCallsSince,
  numberRecordByE164,
  aktiveNummerVon,
  nummernbildVon,
  alleNummern,
  aktiveNummerVorhanden,
  addActionItem,
  toggleActionItem,
  getCalendar,
  trackUsage,
  activeCallsForSql,
  aktiveAnrufeAlle,
  laufendeAnrufBeginne,
  aktiveAnrufeMitSchluessel,
  anrufZumGespraech,
  anderesAnrufMitKonversation,
  numberHasActiveCall,
  addResearchFeeCostCents,
  recordTtsCharacters,
  usageOf,
  addNotification,
  pruneOldData,
  transkripteAufraeumen,
  eraseTenantData,
  kontoLoeschKandidaten,
  kontoLoeschStand,
  kontoLoeschen,
  exportTenantDataGelesen,
  anrufeFuerAnsicht,
  anrufFuerAnsicht,
  zaehleAnrufeSeit,
  updateSettings,
  resolveProfile,
  setProfile,
  deleteProfile,
  tenantContext,
  kunde,
  kundeMitAbo,
  kundeOderRueckfall,
  mandantZuAnmeldung,
  ensureTenant,
  gebuchteSprachminuten,
  gebuchteNummernmonate,
  offeneSprachminuten,
  setKycLevel,
  kycReached,
  tenantActiveSubscriber,
  tenantInactive,
  setSuspendedAtIfAbsent,
  clearSuspendedAt,
  tenantSuspendedAt,
  setTenantStripe,
  setTenantSubscription,
  tenantSubscription,
  findTenantByCustomer,
  aboGelesen,
  kundenmailVormerken,
  kundenmailFreigeben,
  kundenmailVerwerfen,
  minutenpaketAnlegen,
  minutenpaketZumAuftrag,
  offeneMinutenpakete,
  kundenMitOffenemMinutenpaket,
  minutenpaketGutschreiben,
  minutenpaketStornieren,
  zusatzminuten,
  paketrestMitnehmen,
  mandantenSperren,
  stripeKundeSetzenFallsLeer,
  setContractEndCleanupPending,
  contractEndCleanupPending,
  tenantsPendingContractEndCleanup,
  handyFensterOeffnen,
  handyAnruferMerken,
  handyBestaetigen,
  privateNummerLoeschen,
  tenantPrivateNumber,
  setTenantGeo,
  tenantTimezone,
  seedBootstrapNumber,
  bootstrapTenant,
  anrufpauseSetzen,
  ersatzAnfordern,
} = backend;

export function setzeAnrufpause(an) {
  return anrufpauseSetzen(an);
}

export function transkriptGeschlossen(callId) {
  return backend.transkriptGeschlossen(callId);
}

export function zusammenfassungBelegen(callId) {
  return backend.zusammenfassungBelegen(callId);
}

export function zusammenfassungVerbraucht(callId) {
  return backend.zusammenfassungVerbraucht(callId);
}

export function zusammenfassungAbschliessen(callId, ergebnis) {
  return backend.zusammenfassungAbschliessen(callId, ergebnis);
}

export function ergebnisBeanspruchen(call, bis) {
  return backend.ergebnisBeanspruchen(call, bis);
}

export function ergebnisFuerMeldungBeanspruchen(call, bis) {
  return backend.ergebnisFuerMeldungBeanspruchen(call, bis);
}

export function ergebnisVerschieben(call, faelligAt) {
  return backend.ergebnisVerschieben(call, faelligAt);
}

export function ergebnisSchliessen(call, auswertung) {
  return backend.ergebnisSchliessen(call, auswertung);
}

export {
  classifyCallTime,
  SUBSCRIPTION_PATCH_FIELDS,
  aiCostCents,
  classifyQueuedProvisioningJobs,
  convertProviderMicroToBucketCents,
  kaufAufgegebenFuer,
  findNumber,
  hasOpenInCallConsult,
  hasPrunedSomething,
  inputTokensOf,
  isConsultEventId,
  numberBusyReason,
  numbersDueForMonthMeter,
  requestNumber,
  kaufNummer,
  tenantMayRequestNumber,
  tenantHasLiveNumber,
  tenantNumbersForErase,
  tokenCostMicroCents,
  newId as newIdImZustand,
  takeOpeningAnswerOrWait as takeOpeningAnswerOrWaitImZustand,
  tenantActiveSubscriber as tenantActiveSubscriberImZustand,
  tenantInactive as tenantInactiveImZustand,
  tenantSubscription as tenantSubscriptionImZustand,
} from "./state-ops.js";
export { ANBIETER, AUSGEHEND_JE_KUNDE, LEITUNGSPLATZ_ENTSCHEIDUNG, WARTENDE_GESAMT, WARTENDE_JE_KUNDE, makeLeitungsplaetze } from "./leitungsplaetze.js";
export { arbeitGehoertLebenderFremder, auftragHaltGrund } from "./zustand/besitz.js";
export { kundenmailEintragen, makeKundenmailAblage } from "./kundenmail-sql.ts";
export { bisZeitpunkt } from "../db/antwortfrist.ts";
export { mitSchritten } from "../db/arbeitsschritt.ts";
export { imMandantenArbeit, inEigenerTransaktion } from "../db/im-mandanten-arbeit.ts";
export { createPgPoolRunner };
export { kaufBestaetigen } from "./mandant-sql.js";
export { speicherBereiche } from "./bereiche.js";
export {
  ELEVENLABS_HOECHSTDAUER_S,
  assertKaufbareRufnummer,
  assertKaufbaresLand,
  kauflandFuer,
  TAUSCH_ERGEBNIS,
  NUMBER_STATUS,
  NUMBER_DISPLAY_STATUS,
} from "../begriffe/eingang.ts";
export { publicCall, findActiveNumber, activeNumberFor, numberStatusFor, upcomingCalendar } from "./views.ts";
export { makePortalStore, makeLoginBremse } from "./portal.js";
export { DEFAULT_GREETING, defaultSettings, defaultSettingsMap, demoCalendar, emptyUsage } from "./leerzustaende.js";

export const withStoreLock = macheSpeicherSperre();
export { buchungVerloren } from "./nutzung-pg.js";
