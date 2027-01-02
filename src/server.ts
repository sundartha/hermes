import "./process-guards.ts";
import { config, fristenEinstellungen } from "./config.ts";
import { anrufedaten, beendeAnruf, erzeugeTexte, macheAnrufAnspruch, macheAnrufende } from "./anrufe/eingang.ts";
import * as speicher from "./store/eingang.ts";
import { kundendaten } from "./kundendaten/eingang.ts";
import { anrufdaten, macheAnrufAnlegen } from "./anrufdaten/eingang.ts";
import { macheBetriebsdaten } from "./betrieb/eingang.ts";
import { macheFruehwarnung } from "./betrieb/routen/intern-anrufe-laufend.ts";
import { posteingangsdaten, qualifiesAsInboxEntry } from "./posteingang/eingang.ts";
import { makeNachholliste } from "./billing/abrechnung-nachholen.ts";
import { makeVorspannAblauf } from "./anrufe/vorspann-ablauf.ts";
import { makeLeitungAuflegen } from "./anrufe/leitung-auflegen.ts";
import { makeLeitungNachfrage } from "./anrufe/leitung-nachfrage.ts";
import { audit, anfrage, setzeKennungInLogzeilen, starteTelemetrie, jetztDatum, jetztMs } from "./utils/eingang.ts";
import { voiceControl, messaging, numberProvisioning, preisliste } from "./telephony/registry.ts";
import { makeVoiceRender } from "./telephony/voice-render.ts";
import { erzeugeAbrechnungsverfolgung, hangUpAction, billThunk } from "./anrufe/call-termination.ts";
import { makeCallFinish } from "./anrufe/call-finish.ts";
import { makeOutageWatch } from "./anrufe/outage-report.ts";
import { entwarne, meldeEinmal, meldeBetreiberNotiz, meldeVollBefund } from "./anrufe/eingang.ts";
import { makePriceDriftWatch } from "./billing/price-drift-watch.ts";
import { makeNachbuchlauf } from "./billing/sprachminute-nachbuchen.ts";
import { macheAnrufkostenLauf } from "./billing/anrufkosten-lauf.ts";
import { machePreislisteLauf } from "./billing/preisliste-lauf.ts";
import { makeElConfigRead } from "./anrufe/outbound-config-soll.ts";
import { umleitenOderAuflegen } from "./anrufe/inbound-bridges.ts";
import { makeInboundBridges } from "./anrufe/inbound-fristen.ts";
import { selectMailer } from "./wiring/web-login.ts";
import { makeOutboundGates, ausgehendGesperrt } from "./anrufe/outbound-gates.ts";
import { reattachActiveCall as reattachActiveCallCore } from "./anrufe/reattach.ts";
import { makeCallLifecycle } from "./anrufe/call-lifecycle.ts";
import { makeStartGescheitert } from "./anrufe/start-gescheitert.ts";
import { makeGespraechGemeldet } from "./anrufe/gespraech-gemeldet.ts";
import { classifyCallTime, cappedEndedAtMs } from "./begriffe/eingang.ts";
import {
  createQueue,
  elevenlabsNummern,
  handleProvisionJob,
  hatUnserenAusgang,
  makeProvisioningOrchestrator,
  makeTrunkSweep,
  nummerndaten,
  resolveProvisionRetry,
} from "./nummern/eingang.ts";
import { abrechnungsdaten, anrufZaehlen, gemeldeteKostenUebernehmen, macheMinutenverbrauch } from "./billing/eingang.ts";
import { stripeBilling } from "./billing/stripe.ts";
import { makeMetering } from "./billing/metering.ts";
import {
  elevenLabsLookupAvailableFor,
  elevenlabsConvai,
  elevenlabsOutbound,
  ladeSprachdienste,
  metrics,
} from "./elevenlabs/registry.ts";
import {
  internalIdentity,
  makeDurableAudit,
  makeMandantZuAnmeldung,
  makeRequestTenant,
  OWNER_ID,
  TENANT_REJECT,
} from "./kundenkonto/eingang.ts";
import {
  CONSULT_POLL_TICK_MS,
  consultAllowedForCall,
  makeAnrufAenderungen,
  makeConsultDelivery,
  rueckfragedaten,
} from "./consult/eingang.ts";
import { buildApp } from "./app.ts";
import { makeAbschaltweiche } from "./abschaltweiche.ts";
import { bootServer } from "./boot.ts";
import { zaehleAbschluesse } from "./abschalten.ts";

await speicher.oeffneSpeicher();
const betriebsdaten = macheBetriebsdaten({
  lesend: speicher.leseVerbindung,
  schreibend: speicher.schreibVerbindung,
  eigeneKennung: speicher.eigeneKennung,
});
const anrufAnlegen = macheAnrufAnlegen({
  runner: speicher.leseVerbindung,
  schreiber: speicher.schreibVerbindung,
  schreibvorgaenge: speicher.schreibvorgaenge,
  schreibreihe: speicher.schreibreihe,
  wache: speicher.wache,
  anrufZaehlen,
});
const anrufAnspruch = macheAnrufAnspruch({
  schreibvorgaenge: speicher.schreibvorgaenge,
  schreibreihe: speicher.schreibreihe,
  anrufBeanspruchen: anrufAnlegen.anrufBeanspruchen,
});
const anrufende = macheAnrufende({
  runner: speicher.leseVerbindung,
  schreibreihe: speicher.schreibreihe,
  wache: speicher.wache,
});
const store = { ...speicher, ...kundendaten, ...anrufdaten, ...anrufAnlegen, ...anrufAnspruch, ...anrufende, ...anrufedaten, ...nummerndaten, ...rueckfragedaten, ...posteingangsdaten, ...betriebsdaten, ...abrechnungsdaten };

const { makeDirectiveSynth, createTtsStore, makeAblageBisFreigabe, summarizeCall, ttsAblage, zeichenzaehler } = await ladeSprachdienste();

const provisioningQueue = createQueue();

const mandantZuAnmeldung = makeMandantZuAnmeldung({ lesend: store.leseVerbindung, schreibend: store.schreibVerbindung });
const { requestTenant, requireTenant, mandantAufloesen } = makeRequestTenant({ mandantZuAnmeldung });

const { gates: outboundGates, callQuotaDenial } = makeOutboundGates({
  store,
  config,
  requestTenant,
  internalIdentity,
  OWNER_ID,
  TENANT_REJECT,
  meldePreislisteAusfall: (fehler) => {
    preislisteLauf.meldeAusfallBeimAnruf(fehler);
  },
});

const metering = makeMetering({ store });

const mailer = selectMailer(config);

const auditStoreRef: Parameters<typeof makeDurableAudit>[0]["auditStoreRef"] = { current: null };

const durableAudit = makeDurableAudit({ audit, auditStoreRef });

const durableAuditFor = (tenantId: string) => makeDurableAudit({ audit, auditStoreRef, tenantId });

const GESPRAECH_LOESCHEN_FRIST_MS = 10_000;

const anrufkostenLauf = macheAnrufkostenLauf({
  speicher: store.anrufkosten,
  loescheGespraech: (conversationId) =>
    elevenlabsConvai().endConversation({
      fetchImpl: anfrage,
      account: config.voice.elevenLabsOutbound,
      conversationId,
      timeoutMs: GESPRAECH_LOESCHEN_FRIST_MS,
    }),
  jetzt: jetztMs,
});

const preislisteLauf = machePreislisteLauf({
  speicher: store.preisliste,
  anbieter: preisliste(),
  melde: (vorfall) => meldeVollBefund({ store, config, audit: durableAudit, messaging, mailer, ...vorfall }),
  meldeEinmal: (vorfall) => meldeEinmal({ store, config, audit: durableAudit, messaging, mailer, ...vorfall }),
  entwarne: (vorfall) => entwarne({ store, config, audit: durableAudit, ...vorfall }),
  schluesselVorhanden: Boolean(config.telephony.telnyxApiKey),
  jetzt: jetztMs,
});

const minutenverbrauch = macheMinutenverbrauch(store.preisliste);

const outageWatch = makeOutageWatch({ store, config, audit, messaging, mailer });

const elRead = makeElConfigRead(config);
const inboundTrunkSweep = makeTrunkSweep({
  store,
  config,
  elRead,
  reparatur: elevenlabsNummern().inboundTrunkSchreiberWennErlaubt(config),
  jetzt: jetztDatum,
});

const priceDriftWatch = makePriceDriftWatch({
  store,
  config,
  audit: durableAudit,
  messaging,
  mailer,
  lesePreis: (priceId) => stripeBilling.retrievePriceAmount(priceId),
  meldeBetreiberNotiz,
  meldeVollBefund,
});

const beendeNachgeholt: Parameters<typeof makeNachholliste>[0]["beende"] = (call, ende) =>
  beendeAnruf(call, { ende }, { store, finishCall: callFinish.finishCall, terminateAndBillCall, billThunk });

const nachholliste = makeNachholliste({ store, abrechnen: (call) => abschlussKern.settleBilling(call), beende: beendeNachgeholt });

const abschlussKern = makeCallFinish({
  store,
  config,
  metering,
  messaging,
  summarizeCall,
  audit,
  mailer,
  qualifiesAsInboxEntry,
  metrics,
  nachholliste,
});

const abschluesse = zaehleAbschluesse();
const abrechnungsverfolgung = erzeugeAbrechnungsverfolgung();
const { terminateAndBillCall } = abrechnungsverfolgung;
const callFinish = { ...abschlussKern, finishCall: abschluesse.umhuelle(abschlussKern.finishCall) };

const nachbuchlauf = makeNachbuchlauf({ store, abrechnen: callFinish.settleBilling, now: jetztMs });

const auflegen = makeLeitungAuflegen({ store, voiceControl, taktMs: fristenEinstellungen.fristenTaktMs, erneutMs: fristenEinstellungen.auflegenErneutMs });
const leitungNachfrage = makeLeitungNachfrage({ store, voiceControl, auflegen });

const endCarrierCall = async (callId: string, gelesen?: Parameters<typeof umleitenOderAuflegen>[0]["call"]) => {
  const call = (await store.leseCall(callId)) ?? gelesen;
  const auflegenWeg = call ? hangUpAction(auflegen, call, call.twilioSid) : null;
  return auflegenWeg?.();
};
const texte = erzeugeTexte(store.texteErzeugt);
const elevenLabsOutbound = elevenlabsOutbound().makeElevenLabsOutbound({
  store,
  texte,
  config,
  beendeAnruf,
  ergebnisSchreiben: abschlussKern.ergebnisErstellen,
  umhuelleAbschluss: abschluesse.umhuelle,
  terminateAndBillCall,
  billThunk,
  finishCall: callFinish.finishCall,
  consultAllowedForCall,
  lookupAvailableFor: elevenLabsLookupAvailableFor,
  endCarrierCall,
  wendeStartfehlerAn: (conversationId) => startGescheitert.wendeAn(conversationId),
  hatAusgang: (registrierung) => hatUnserenAusgang(registrierung, config.voice.elevenLabsOutbound),
});

const lifecycle = makeCallLifecycle({
  store,
  config,
  finishCall: callFinish.finishCall,
  auflegen,
  terminateAndBillCall,
  hangUpAction,
  billThunk, endActiveCall: elevenLabsOutbound.endActiveCall,
  holeGespraech: elevenLabsOutbound.holeGespraech,
  reattachActiveCallCore,
  cappedEndedAtMs,
  classifyCallTime,
});

const startGescheitert = makeStartGescheitert({ store, beendeGescheitertenStart: lifecycle.beendeGescheitertenStart });
const gespraechGemeldet = makeGespraechGemeldet({
  store,
  uebernimmGespraech: elevenLabsOutbound.uebernimmGespraech,
  uebernimmKosten: gemeldeteKostenUebernehmen,
});

const inboundBridges = makeInboundBridges({
  store,
  now: jetztMs,
  umleiten: ({ call, rueckfallUrl }) =>
    umleitenOderAuflegen({ voiceControl, endCarrierCall, call, url: `${config.server.publicUrl}${rueckfallUrl}` }),
});

type AnrufstartHandler = ReturnType<typeof elevenLabsOutbound.macheAnrufstartAuftrag>;
let anrufstartHandler: AnrufstartHandler = () => {
  throw new Error("Anrufstart ist noch nicht verdrahtet: Der App-Aufbau hat keinen Handler gesetzt.");
};
const anrufstartVerdrahtung = {
  setzeHandler: (handler: AnrufstartHandler) => {
    anrufstartHandler = handler;
  },
};

const provisioning = makeProvisioningOrchestrator({
  store,
  config,
  queue: provisioningQueue,
  metering,
  numberProvisioning,
  handleProvisionJob,
  resolveProvisionRetry,
  audit,
  anrufstartHandler: (auftrag) => anrufstartHandler(auftrag),
});

const ttsStore = createTtsStore({
  ttlMs: config.voice.elevenLabsPlayTts.tokenTtlMs,
  ablage: ttsAblage,
  bisFreigabeAblage: makeAblageBisFreigabe(ttsAblage),
});

const directiveSynth = makeDirectiveSynth({ config, ttsStore, store: { recordTtsCharacters: zeichenzaehler.buchen } });

const vorspannErzeuger = elevenlabsOutbound().makeVorspannErzeuger({ store, texte, synthese: directiveSynth.synthesizeVorspann });

const vorspannAblauf = makeVorspannAblauf({
  voiceControl,
  auflegen,
  store,
  config,
  ttsStore,
  vorspannZustand: store.vorspannZustand,
  inboundBridges,
  terminateAndBillCall,
  billThunk,
  finishCall: callFinish.finishCall,
  beiEndefehler: nachholliste.merkeEnde,
  ausgehendGesperrt: () => ausgehendGesperrt(config, store),
  now: jetztMs,
});

const anrufAenderungen = makeAnrufAenderungen({ liesStaende: store.anrufStaende, tickMs: CONSULT_POLL_TICK_MS });
const consultDelivery = makeConsultDelivery({ store, aenderungen: anrufAenderungen });

const voiceRender = makeVoiceRender();

setzeKennungInLogzeilen(config.metrics.logRequestId);

const telemetrie = await starteTelemetrie({
  url: config.telemetry.telemetryOtlpUrl,
  benutzer: config.telemetry.telemetryOtlpUser,
  token: config.telemetry.telemetryOtlpToken,
  instanzKennung: await store.eigeneKennung(),
  version: config.server.deployedCommit,
  intervallMs: config.telemetry.telemetryIntervalMs,
  poolZustand: store.poolZustand,
  warteschlangeZustand: provisioningQueue.warteschlangeZustand,
  leitungsplaetzeBelegung: store.leitungsplaetze.belegung,
  tagessummen: store.tagessummen,
  kundenkennzahlen: store.kundenkennzahlen,
  datenbankzustand: store.datenbankzustand,
});

const deps = {
  config,
  texte,
  abrechnungsverfolgung,
  abschluesse,
  store,
  audit,
  callFinish,
  lifecycle,
  startGescheitert,
  gespraechGemeldet,
  provisioning,
  outboundGates,
  callQuotaDenial,
  requestTenant,
  requireTenant,
  mandantAufloesen,
  mandantZuAnmeldung,
  ttsStore,
  directiveSynth,
  voiceRender,
  durableAudit,
  durableAuditFor,
  outageWatch,
  priceDriftWatch,
  nachbuchlauf,
  anrufkostenLauf,
  preislisteLauf,
  minutenverbrauch,
  nachholliste,
  messaging,
  anrufAenderungen,
  consultDelivery,
  elevenLabsOutbound,
  anrufstartVerdrahtung,
  stripeKundeVerdrahtung: { setzeHandler: provisioning.setzeStripeKundeHandler },
  vorspannErzeuger,
  vorspannAblauf,
  auflegen,
  leitungNachfrage,
  inboundBridges,
  inboundTrunkSweep,
  telemetrie,
  abschaltweiche: makeAbschaltweiche(),
  healthzOptionen: {
    zeitplaene: provisioning.ueberfaelligeZeitplaene,
    fruehwarnung: macheFruehwarnung({ store }),
  },
};
const { app, auditStore, zeitplaeneAnmelden } = await buildApp(deps);
auditStoreRef.current = auditStore;
await bootServer({ app, auditStore, zeitplaeneAnmelden, ...deps });
