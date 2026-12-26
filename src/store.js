import { macheSpeicherSperre } from "./store/sperre.js";
import { rueckfrageLeser } from "./store/rueckfrage-sql.js";
import { starteLauf } from "./store/kennzahlen.js";
import { besitzLage as besitzLageVon, makeInstanzTakt, uebernimmAnruf as uebernimmAnrufVon } from "./store/instanz-besitz.js";
import { macheFristenSql } from "./store/fristen-sql.js";
import { macheNachlaufAnspruch } from "./store/nachlauf-anspruch.js";
import { macheWacheRegister } from "./store/wache-register.ts";
import { macheSchreibvorgaenge } from "./store/schreibvorgaenge.ts";
import { makeAnrufstartMarker, makePostgresAnrufstartMarker } from "./store/anrufstart-marker.js";
import { makePostgresLeitungsplaetze } from "./store/leitungsplaetze-pg.js";
import { macheZusammenfassungFassade, makePostgresZusammenfassungUebersetzt } from "./store/zusammenfassung-uebersetzt.ts";
import { macheAnrufkostenFassade, makePostgresAnrufkosten } from "./store/anrufkosten-sql.ts";
import { macheTexteFassade, makePostgresTexteErzeugt } from "./store/texte-erzeugt.ts";
import { fristenEintraege, macheVorspannFristenSql } from "./store/vorspann-fristen-sql.js";
import { makePostgresVorspannZustand } from "./store/vorspann-zustand.js";
import { macheLeitungAuflegenSql } from "./store/leitung-auflegen-sql.ts";
import { macheLeitungNachfrageSql } from "./store/leitung-nachfrage-sql.ts";
export { makeAuditStore } from "./store/audit-store.js";
export { makeDurableAudit } from "./store/durable-audit.js";

async function oeffnePgSpeicher(makePgStore, runner, schreibvorgaenge) {
  const wache = macheWacheRegister();
  const store = makePgStore(runner, { wache, schreibvorgaenge });
  await store.init();
  const anspruch = macheNachlaufAnspruch({ runner: schreibvorgaenge.laeufer(runner), store, wache });
  return { store, beanspruecheInboundElNachlauf: (callId, nowIso) => schreibvorgaenge.merke(anspruch(callId, nowIso), callId) };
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

async function createPgBackend() {
  const [{ config }, { EIGENE_KENNUNG: kennung }] = await Promise.all([import("./config.ts"), import("./store/eigene-kennung.ts")]);
  const { createPgPoolRunner } = await import("./store/pg-runner.js");
  const {
    makePgStore,
    macheRueckfrageSql,
  } = await import("./store/pg.js");
  const { leiteSchluesselAb, makeWebhookZustellung, planeLoeschtakt } = await import("./store/webhook-zustellung.js");
  const startSperre = await import("./store/start-sperre.js");
  const { rolleVorhanden: rolleImKatalog } = await import("./db/migrate.js");
  const { makeStripeEreignisRegister } = await import("./store/stripe-ereignis-register.js");
  const { makePostgresTtsAblage } = await import("./store/tts-ablage.js");
  const { makePostgresKonsultPlaetze } = await import("./store/konsult-plaetze-pg.js");
  const { runner, poolZustand } = await createPgPoolRunner(config.store.databaseUrl);
  const schreibvorgaenge = macheSchreibvorgaenge();
  const schreiber = schreibvorgaenge.laeufer(runner);
  const { store, beanspruecheInboundElNachlauf } = await oeffnePgSpeicher(makePgStore, runner, schreibvorgaenge);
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
  const mitStartSperre = (routine, arbeit) => startSperre.mitStartSperre(runner, routine, arbeit);
  const nummernVorhanden = () => startSperre.nummernVorhanden(runner);
  const startBestand = () => startSperre.startBestand(runner);
  const uebernimmAnruf = (anfrage) => uebernimmAnrufVon(schreiber, { ...anfrage, kennung });
  const starteInstanzTakt = async (optionen) => {
    const takt = makeInstanzTakt(runner, { ...optionen, kennung });
    await takt.starten();
    return { stoppen: takt.stoppen, abmelden: takt.abmelden };
  };
  const rolleVorhanden = (rolle) => runner.withClient((client) => rolleImKatalog(client, rolle));
  return {
    ...store,
    poolZustand,
    pruefeVerbindung: () => runner.withClient((client) => client.query("SELECT 1")),
    webhookZustellung,
    beanspruecheInboundElNachlauf,
    stripeEreignisRegister: makeStripeEreignisRegister(schreiber),
    leitungsplaetze: makePostgresLeitungsplaetze(schreiber),
    anrufstartMarker: makePostgresAnrufstartMarker(schreiber),
    texteErzeugt: makePostgresTexteErzeugt(runner),
    zusammenfassungUebersetzt: makePostgresZusammenfassungUebersetzt(runner), anrufkosten: makePostgresAnrufkosten(runner, schreiber),
    ttsAblage: makePostgresTtsAblage(runner, { ttlMs: config.voice.elevenLabsPlayTts.tokenTtlMs }),
    konsultPlaetze: makePostgresKonsultPlaetze(schreiber),
    vorspannZustand: makePostgresVorspannZustand(schreiber),
    ...macheLeitungAuflegenSql(schreiber),
    ...macheLeitungNachfrageSql(schreiber),
    ...fristenEintraege({ vorspann: macheVorspannFristenSql({ runner, schreiber }), uebrige: makePostgresFristen(runner).faellige }),
    ...fristenSchreiber({ runner, store }),
    starteZustellungsLoeschtakt,
    mitStartSperre,
    nummernVorhanden,
    startBestand,
    besitzLage: () => besitzLageVon(runner, kennung),
    uebernimmAnruf,
    starteInstanzTakt,
    rolleVorhanden,
    ...rueckfrageLeser(macheRueckfrageSql({ runner, schreiber })),
  };
}

let offenesBackend = null;
let oeffnung = null;

const aktiveLeitungsplaetze = () => geoeffnetesBackend().leitungsplaetze;

export const leitungsplaetze = {
  pruefenAusgehend: (anfrage) => aktiveLeitungsplaetze().pruefenAusgehend(anfrage),
  belegenAusgehend: (anfrage) => aktiveLeitungsplaetze().belegenAusgehend(anfrage),
  belegenEingehend: (anfrage) => aktiveLeitungsplaetze().belegenEingehend(anfrage),
  freigeben: (callId) => aktiveLeitungsplaetze().freigeben(callId),
  belegung: () => aktiveLeitungsplaetze().belegung(),
  belegteAnrufe: (callIds) => aktiveLeitungsplaetze().belegteAnrufe(callIds),
};

const aktiverAnrufstartMarker = () => geoeffnetesBackend().anrufstartMarker;

export const anrufstartMarker = {
  setze: (anfrage) => aktiverAnrufstartMarker().setze(anfrage),
  lies: (callId) => aktiverAnrufstartMarker().lies(callId),
};

export const texteErzeugt = macheTexteFassade(() => offenesBackend?.texteErzeugt);
export const zusammenfassungUebersetzt = macheZusammenfassungFassade(() => offenesBackend?.zusammenfassungUebersetzt);
export const anrufkosten = macheAnrufkostenFassade(() => offenesBackend?.anrufkosten);

export { makeAnrufstartMarker, makePostgresAnrufstartMarker, makePostgresLeitungsplaetze };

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

const aktiveKonsultPlaetze = () => geoeffnetesBackend().konsultPlaetze;

export const konsultPlaetze = {
  belegen: (anfrage) => aktiveKonsultPlaetze().belegen(anfrage),
  freigeben: (platzId) => aktiveKonsultPlaetze().freigeben(platzId),
  offenJeAnruf: (callId) => aktiveKonsultPlaetze().offenJeAnruf(callId),
};

export const makePostgresFristen = (runner) => macheFristenSql({ runner, besitzLage: async () => besitzLageVon(runner, (await import("./store/eigene-kennung.ts")).EIGENE_KENNUNG) });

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
  beanspruecheInboundElNachlauf,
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
  rolleVorhanden,
  anrufpauseGelesen,
  mandantSperreGelesen,
  identitaetSetzenFallsLeer,
  rueckfrageGelesen,
  zustellzeitGelesen,
  ausfallSql,
  nummernSql,
  nummernkaufSql,
  plattformBindungenLesen,
  plattformBindungenAbgleichen,
  eigenePlattformBindungenSchliessen,
  plattformBindungenWiederOeffnen,
  schreibvorgaengeAbwarten,
  newId,
  createCall,
  persistCall,
  beanspruecheAnruf,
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
  markInboundElNachlaufStarted,
  recordCallCostEvidence,
  callCostEvidence,
  recordActualSender,
  recordElDetectorCounts,
  recordBridgedAt,
  recordProviderCallResult,
  recordCallAssessment,
  recordProviderCollectedFields,
  recordCalleeConfirmedTimezone,
  countCallerTurn,
  emitConsult,
  answerConsult,
  markConsultAnswerDelivered,
  markConsultAskDelivered,
  takeLateOpeningAnswer,
  claimOpeningWait,
  ackConsult,
  timeOutStagedConsult,
  expireOpenConsults,
  pendingConsult,
  advanceInCallConsult,
  noteConsultPoll,
  recordCallLookup,
  finishCallLookup,
  countNoSpeechTurn,
  clearNoSpeechStreak,
  countOutboundCallsSince,
  counterpartyMemoryGelesen,
  numberRecordByE164,
  aktiveNummerVon,
  nummernbildVon,
  alleNummern,
  aktiveNummerVorhanden,
  addActionItem,
  callActionItems,
  toggleActionItem,
  getCalendar,
  addCalendarEvent,
  findConflict,
  trackUsage,
  activeCallsFor,
  activeCallsForSql,
  aktiveAnrufeAlle,
  laufendeAnrufBeginne,
  aktiveAnrufeMitSchluessel,
  anderesAnrufMitKonversation,
  anrufeDesMandanten,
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
  zaehleAnrufeSeit,
  updateSettings,
  resolveProfile,
  setProfile,
  deleteProfile,
  tenantContext,
  kunde,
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
  mandantenSperren,
  stripeKundeSetzenFallsLeer,
  setContractEndCleanupPending,
  contractEndCleanupPending,
  tenantsPendingContractEndCleanup,
  setPrivateNumber,
  tenantPrivateNumber,
  setTenantGeo,
  tenantTimezone,
  seedBootstrapNumber,
  bootstrapTenant,
  anrufpauseSetzen,
  ersatzAnfordern,
} = backend;

export function starteKennzahlenLauf() {
  return starteLauf(rolleVorhanden);
}

export { kennzahlenTakt, kennzahlenMomentaufnahme } from "./store/kennzahlen.js";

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

export function ergebnisVerschieben(call, faelligAt) {
  return backend.ergebnisVerschieben(call, faelligAt);
}

export function ergebnisSchliessen(call, auswertung) {
  return backend.ergebnisSchliessen(call, auswertung);
}

export function setzeZusammenfassung(callId, summary) {
  return backend.setzeZusammenfassung(callId, summary);
}

export {
  classifyCallTime,
  SUBSCRIPTION_PATCH_FIELDS,
  aiCostCents,
  classifyQueuedProvisioningJobs,
  consultAnswerAwaitingDelivery,
  convertProviderMicroToBucketCents,
  kaufAufgegebenFuer,
  findNumber,
  hasPrunedSomething,
  inputTokensOf,
  isConsultEventId,
  klingelRueckfrageWartbar,
  normalizePrivateNumber,
  numberBusyReason,
  numbersDueForMonthMeter,
  openPlatformBindingByPurpose,
  registerTenant,
  requestNumber,
  kaufNummer,
  tenantMayRequestNumber,
  tenantHasLiveNumber,
  tenantNumbersForErase,
  tokenCostMicroCents,
  zustellbareKlingelAntwort,
  newId as newIdImZustand,
  pendingConsult as pendingConsultImZustand,
  tenantActiveSubscriber as tenantActiveSubscriberImZustand,
  tenantInactive as tenantInactiveImZustand,
  tenantSubscription as tenantSubscriptionImZustand,
} from "./store/state-ops.js";
export { ANBIETER, AUSGEHEND_JE_KUNDE, LEITUNGSPLATZ_ENTSCHEIDUNG, WARTENDE_GESAMT, WARTENDE_JE_KUNDE, makeLeitungsplaetze } from "./store/leitungsplaetze.js";
export { makeKonsultPlaetze } from "./utils/konsult-plaetze.ts";
export { arbeitGehoertLebenderFremder, auftragHaltGrund } from "./store/zustand/besitz.js";
export { makeKundenmailAblage } from "./store/kundenmail-sql.ts";
export { kaufBestaetigen } from "./store/mandant-sql.js";
export { speicherBereiche } from "./store/bereiche.js";
export { ELEVENLABS_HOECHSTDAUER_S } from "./begriffe/anrufe.ts";
export { assertKaufbareRufnummer, assertKaufbaresLand, kauflandFuer } from "./begriffe/rufnummern.ts";
export { TAUSCH_ERGEBNIS } from "./begriffe/nummern-vergabe.ts";
export { NUMBER_STATUS, NUMBER_DISPLAY_STATUS } from "./begriffe/nummern.ts";
export { publicCall, findActiveNumber, hasActiveNumber, activeNumberFor, numberStatusFor, upcomingCalendar } from "./store/views.ts";
export { makePortalStore, makeLoginBremse } from "./store/portal.js";
export { DEFAULT_GREETING, defaultSettings, defaultSettingsMap, demoCalendar, emptyUsage } from "./store/leerzustaende.js";

export const withStoreLock = macheSpeicherSperre();
export { buchungVerloren } from "./store/nutzung-pg.js";
