import { abfragefristAnRolleSetzen } from "../db/abfragefrist.ts";
import { laufendeAdresse } from "../utils/eingang.ts";
import { createPgPoolRunner, mitDirekterVerbindung } from "./pg-runner.js";
import { macheLaufendeVerbindung } from "./verbindung.ts";
import { macheSchreibvorgaenge } from "./schreibvorgaenge.ts";
import { macheSpeicherSperre } from "./sperre.js";
import {
  besitzLage as besitzLageVon,
  makeInstanzTakt,

  uebernimmAnruf as uebernimmAnrufVon,
} from "./instanz-besitz.js";
import { macheDatenbankzustand } from "./datenbankzustand-sql.ts";

import { macheWacheRegister } from "./wache-register.ts";

import { macheAnrufkostenFassade, makePostgresAnrufkosten } from "./anrufkosten-sql.ts";
import { makePostgresPreisliste } from "./preisliste-sql.ts";

import { makePostgresLeitungsplaetze } from "./leitungsplaetze-pg.js";
import { makePostgresAnrufstartMarker } from "./anrufstart-marker.js";
import { makePostgresAnrufstartFehler } from "./anrufstart-fehler-sql.ts";
import { makePostgresVorspannZustand } from "./vorspann-zustand.js";
import { fristenEintraege, macheVorspannFristenSql } from "./vorspann-fristen-sql.js";
import { macheFristenSql } from "./fristen-sql.js";
import { macheLeitungAuflegenSql } from "./leitung-auflegen-sql.ts";
import { macheLeitungNachfrageSql } from "./leitung-nachfrage-sql.ts";
import { macheTexteFassade, makePostgresTexteErzeugt } from "./texte-erzeugt.ts";

import { rueckfrageLeser } from "./rueckfrage-sql.js";

import { macheAnrufStaende } from "./anruf-stand-sql.ts";
import { macheTagessummen } from "./tagessummen-sql.ts";
import { macheKundenkennzahlen } from "./kundenkennzahlen-sql.ts";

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

    runner,
    schreiber,
    poolZustand,
    pruefeVerbindung: () => runner.withClient((client) => client.query("SELECT 1")),
    mitStartSperre,
    nummernVorhanden,
    startBestand,
    besitzLage: () => besitzLageVon(runner, kennung),
    starteInstanzTakt,
    datenbankzustand: macheDatenbankzustand(runner),

    uebernimmAnruf,

    stripeEreignisRegister: makeStripeEreignisRegister(schreiber),
    anrufkosten: makePostgresAnrufkosten(runner, schreiber),
    preisliste: makePostgresPreisliste(runner),

    ttsAblage: makePostgresTtsAblage(runner, { ttlMs: config.voice.elevenLabsPlayTts.tokenTtlMs }),

    leitungsplaetze: makePostgresLeitungsplaetze(schreiber),
    anrufstartMarker: makePostgresAnrufstartMarker(schreiber),
    anrufstartFehler: makePostgresAnrufstartFehler(schreiber),
    vorspannZustand: makePostgresVorspannZustand({ runner, schreiber }),
    ...macheLeitungAuflegenSql({ runner, schreiber }),
    ...macheLeitungNachfrageSql({ runner, schreiber }),
    ...fristenEintraege({ vorspann: macheVorspannFristenSql({ runner, schreiber }), uebrige: makePostgresFristen(runner).faellige }),
    ...fristenSchreiber({ runner, store }),
    texteErzeugt: makePostgresTexteErzeugt(runner),

    ...rueckfrageLeser(macheRueckfrageSql({ runner, schreiber })),

    webhookZustellung,
    starteZustellungsLoeschtakt,
    anrufStaende: macheAnrufStaende(runner),
    tagessummen: macheTagessummen(runner),
    ...macheKundenkennzahlen(runner, { kennung, aufbewahrungTage: config.privacy.retentionDays }),
  };
}

let offenesBackend = null;
let oeffnung = null;

function setzeBackend(neu) {
  offenesBackend = neu;

  stripeEreignisRegister = neu.stripeEreignisRegister;
  recordUsageEventBestaetigt = neu.recordUsageEventBestaetigt;
  recordUsageEventOhneVormerkung = neu.recordUsageEventOhneVormerkung;

  webhookZustellung = neu.webhookZustellung;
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

export const leseVerbindung = macheLaufendeVerbindung(() => geoeffnetesBackend().runner);
export const schreibVerbindung = macheLaufendeVerbindung(() => geoeffnetesBackend().schreiber);

export const withStoreLock = macheSpeicherSperre();

export const getCall = (callId) => geoeffnetesBackend().getCall?.(callId);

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

export const anrufkosten = macheAnrufkostenFassade(() => geoeffnetesBackend().anrufkosten);

const aktivePreisliste = () => geoeffnetesBackend().preisliste;

export const preisliste = {
  stand: () => aktivePreisliste().stand(),
  hatPreise: () => aktivePreisliste().hatPreise(),
  preisJeMinute: (nummern) => aktivePreisliste().preisJeMinute(nummern),
  mitVorwahlpreisen: (arbeit) => aktivePreisliste().mitVorwahlpreisen(arbeit),
  uebernimm: (fassung) => aktivePreisliste().uebernimm(fassung),
};

export let stripeEreignisRegister = null;
export let recordUsageEventBestaetigt = null;
export let recordUsageEventOhneVormerkung = null;

export const ttsAblage = {
  ablegen: (token, audio, optionen) => offenesBackend.ttsAblage.ablegen(token, audio, optionen),
  holen: (token) => offenesBackend.ttsAblage.holen(token),
  lesen: (token) => offenesBackend.ttsAblage.lesen(token),
  freigeben: (token) => offenesBackend.ttsAblage.freigeben(token),
};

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

export const texteErzeugt = macheTexteFassade(() => offenesBackend?.texteErzeugt);

export const zustellungSchreiben = async (...argumente) =>
  geoeffnetesBackend().zustellungSchreiben?.(...argumente);

export let webhookZustellung = null;

export const {
  poolZustand,
  pruefeVerbindung,
  mitStartSperre,
  nummernVorhanden,
  startBestand,
  besitzLage,
  starteInstanzTakt,
  datenbankzustand,
  schreibvorgaengeAbwarten,
  imArbeitsschritt,

  ensureTenant,
  kunde,
  kundeMitAbo,
  kundeOderRueckfall,
  tenantContext,
  tenantTimezone,
  setTenantGeo,
  tenantPrivateNumber,
  updateSettings,
  resolveProfile,
  setProfile,
  deleteProfile,
  identitaetSetzenFallsLeer,
  mandantZuAnmeldung,
  mandantSperreGelesen,
  mandantenSperren,
  setKycLevel,
  kycReached,
  tenantActiveSubscriber,
  tenantInactive,
  setSuspendedAtIfAbsent,
  clearSuspendedAt,
  tenantSuspendedAt,
  aboGelesen,
  tenantSubscription,
  setTenantSubscription,
  setTenantStripe,
  stripeKundeSetzenFallsLeer,
  findTenantByCustomer,
  setContractEndCleanupPending,
  contractEndCleanupPending,
  tenantsPendingContractEndCleanup,

  newId,
  createCall,
  persistCall,
  beanspruecheAnruf,
  beanspruecheEingehend,
  uebernimmAnruf,
  anrufHierBewacht,
  bewachteAnrufe,
  leseCall,
  leseCallUngebunden,
  leseCallAusDatenbank,
  attachActiveCall,
  activeCallsForSql,
  aktiveAnrufeAlle,
  anrufeFuerAnsicht,
  addTranscript,
  purgeTranscript,
  transkripteAufraeumen,
  markAnswered,
  recordAnsweredUnclearReason,
  endCallRecord,
  beendeAnrufEinmal,
  setCallEndedAt,
  beendeAnrufMitGrund,
  markBilled,
  recordWebhookAnchors,
  markInboxEntry,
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
  recordCallLookup,
  finishCallLookup,
  countNoSpeechTurn,
  clearNoSpeechStreak,
  pruneOldData,

  nummernSql,
  nummernkaufSql,
  aktiveNummerVon,
  aktiveNummerVorhanden,
  alleNummern,
  nummernbildVon,
  numberRecordByE164,
  numberHasActiveCall,
  ersatzAnfordern,
  seedBootstrapNumber,
  bootstrapTenant,
  plattformBindungenLesen,
  plattformBindungenAbgleichen,
  eigenePlattformBindungenSchliessen,
  plattformBindungenWiederOeffnen,

  trackUsage,
  usageOf,
  addResearchFeeCostCents,
  recordTtsCharacters,
  gebuchteSprachminuten,
  gebuchteNummernmonate,
  offeneSprachminuten,
  minutenpaketAnlegen,
  minutenpaketZumAuftrag,
  offeneMinutenpakete,
  kundenMitOffenemMinutenpaket,
  minutenpaketGutschreiben,
  minutenpaketStornieren,
  zusatzminuten,
  paketrestMitnehmen,
  kundenmailVormerken,
  kundenmailFreigeben,
  kundenmailVerwerfen,

  anderesAnrufMitKonversation,

  faelligeFristen,
  setzeHoechstdauerFrist,
  setzeGeldFrist,
  setzeAbfrageFrist,
  fortschreibeFehlerserie,
  setzeUebergabeFrist,
  setzeVorspannFrist,
  leereVorspannFrist,
  vermerkeAuflegen,
  faelligeAuflegungen,
  verschiebeAuflegen,
  auflegenErledigt,
  kundeDerLeitung,
  faelligeNachfragen,
  vermerkeLeitungLebt,
  countOutboundCallsSince,
  aktiveAnrufeMitSchluessel,
  anrufZumGespraech,
  anrufFuerAnsicht,
  zaehleAnrufeSeit,
  exportTenantDataGelesen,
  getCalendar,

  rueckfrageGelesen,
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

  addActionItem,
  toggleActionItem,
  addNotification,
  takeInboxEntries,

  starteZustellungsLoeschtakt,
  anrufpauseGelesen,
  anrufpauseSetzen,
  ausfallSql,
  laufendeAnrufBeginne,
  anrufStaende,
  tagessummen,
  kundenkennzahlen,
  kundenkennzahlenFesthalten,
} = backend;

export function nachLaufendenSchreibern(tenantId, loeschen) {
  return backend.nachLaufendenSchreibern(tenantId, loeschen);
}

export function anrufeDesKundenLoeschen(tenantId) {
  return backend.anrufeDesKundenLoeschen(tenantId);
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

export function setzeAnrufpause(an) {
  return anrufpauseSetzen(an);
}

export {
  SUBSCRIPTION_PATCH_FIELDS,
  tenantActiveSubscriber as tenantActiveSubscriberImZustand,
  tenantInactive as tenantInactiveImZustand,
  tenantSubscription as tenantSubscriptionImZustand,

  newId as newIdImZustand,
  classifyCallTime,
  hasPrunedSomething,

  requestNumber,
  kaufNummer,
  findNumber,
  numberBusyReason,
  kaufAufgegebenFuer,
  classifyQueuedProvisioningJobs,
  tenantMayRequestNumber,
  tenantHasLiveNumber,
  tenantNumbersForErase,

  aiCostCents,
  convertProviderMicroToBucketCents,
  inputTokensOf,
  tokenCostMicroCents,
  numbersDueForMonthMeter,

  takeOpeningAnswerOrWait as takeOpeningAnswerOrWaitImZustand,
  hasOpenInCallConsult,
  isConsultEventId,
} from "./state-ops.js";

export {
  NUMBER_STATUS,
  NUMBER_DISPLAY_STATUS,
  TAUSCH_ERGEBNIS,
  assertKaufbareRufnummer,
  assertKaufbaresLand,
  kauflandFuer,

  ELEVENLABS_HOECHSTDAUER_S,
} from "../begriffe/eingang.ts";

export {
  publicCall,

  findActiveNumber,
  activeNumberFor,
  numberStatusFor,

  upcomingCalendar,
} from "./views.ts";

export {
  DEFAULT_GREETING,
  defaultSettings,
  defaultSettingsMap,

  emptyUsage,

  demoCalendar,
} from "./leerzustaende.js";

export {
  arbeitGehoertLebenderFremder,

  auftragHaltGrund,
} from "./zustand/besitz.js";

export { bisZeitpunkt } from "../db/antwortfrist.ts";
export { mitSchritten } from "../db/arbeitsschritt.ts";
export { imMandantenArbeit, inEigenerTransaktion } from "../db/im-mandanten-arbeit.ts";
export { createPgPoolRunner };
export { macheDatenbankzustand };
export { speicherBereiche } from "./bereiche.js";

export { kaufBestaetigen } from "./mandant-sql.js";

export { kundenmailEintragen, makeKundenmailAblage } from "./kundenmail-sql.ts";
export { buchungVerloren } from "./nutzung-pg.js";
export { makePostgresPreisliste };

export { makePortalStore, makeLoginBremse } from "./portal.js";
export { makeAuditStore } from "./audit-store.js";
export { makeDurableAudit } from "./durable-audit.js";

export { ANBIETER, AUSGEHEND_JE_KUNDE, LEITUNGSPLATZ_ENTSCHEIDUNG, WARTENDE_GESAMT, WARTENDE_JE_KUNDE, makeLeitungsplaetze } from "./leitungsplaetze.js";
export { makePostgresLeitungsplaetze, makePostgresAnrufstartMarker };

export { macheTagessummen };
