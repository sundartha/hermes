import "./process-guards.js";
import { config, fristenEinstellungen } from "./config.ts";
import { beendeAnruf, ergebnisSchreiben, erzeugeTexte } from "./anrufe/eingang.ts";
import * as store from "./store.js";
import { macheFruehwarnung } from "./routes/intern-anrufe-laufend.js";
import { qualifiesAsInboxEntry } from "./inbox-entry.ts";
import { makeNachholliste } from "./billing/abrechnung-nachholen.ts";
import { makeVorspannAblauf } from "./anrufe/vorspann-ablauf.ts";
import { makeLeitungAuflegen } from "./anrufe/leitung-auflegen.ts";
import { makeLeitungNachfrage } from "./anrufe/leitung-nachfrage.ts";
import { audit } from "./util.ts";
import { voiceControl, messaging, numberProvisioning } from "./telephony/registry.ts";
import { makeVoiceRender } from "./telephony/voice-render.ts";
import { erzeugeAbrechnungsverfolgung, hangUpAction, hangUpForCall, billThunk } from "./anrufe/call-termination.ts";
import { makeCallFinish } from "./anrufe/call-finish.ts";
import { metrics } from "./metrics.ts";
import { makeOutageWatch } from "./anrufe/outage-report.ts";
import { meldeBetreiberNotiz, meldeVollBefund } from "./anrufe/eingang.ts";
import { makePriceDriftWatch } from "./billing/price-drift-watch.ts";
import { makeNachbuchlauf } from "./billing/sprachminute-nachbuchen.ts";
import { macheAnrufkostenLauf } from "./billing/anrufkosten-lauf.ts";
import { makeElConfigRead } from "./anrufe/outbound-config-soll.ts";
import { umleitenOderAuflegen } from "./anrufe/inbound-bridges.ts";
import { makeInboundBridges } from "./anrufe/inbound-fristen.ts";
import { selectMailer } from "./wiring/web-login.js";
import { makeOutboundGates, ausgehendGesperrt } from "./anrufe/outbound-gates.ts";
import { reattachActiveCall as reattachActiveCallCore } from "./anrufe/reattach.ts";
import { makeCallLifecycle } from "./anrufe/call-lifecycle.ts";
import { classifyQueuedProvisioningJobs, makeDurableAudit } from "./store.js";
import { classifyCallTime, cappedEndedAtMs } from "./begriffe/anrufdauer.ts";
import {
  createQueue,
  elevenlabsNummern,
  handleProvisionJob,
  makeProvisioningOrchestrator,
  makeTrunkSweep,
  resolveProvisionRetry,
} from "./nummern/eingang.ts";
import { stripeBilling } from "./billing/stripe.ts";
import { makeMetering } from "./billing/metering.ts";
import {
  elevenLabsLookupAvailableFor,
  elevenlabsConvai,
  elevenlabsOutbound,
  ladeSprachdienste,
} from "./elevenlabs/registry.ts";
import {
  makeRequestTenant,
  internalIdentity,
  OWNER_ID,
  TENANT_REJECT,
} from "./kundenkonto/request-tenant.js";
import { makeConsultDelivery } from "./consult/delivery.ts";
import { consultAllowedForCall } from "./consult/gate.ts";
import { buildApp } from "./app.js";
import { makeAbschaltweiche } from "./abschaltweiche.js";
import { bootServer } from "./boot.js";
import { zaehleAbschluesse } from "./abschalten.js";
import { anfrage } from "./utils/anfrage.ts";
import { fehlerText } from "./utils/fehler-text.ts";
import { setzeKennungInLogzeilen } from "./utils/anfrage-kennung.ts";
import { starteTelemetrie } from "./utils/telemetrie.ts";
import { jetztDatum, jetztMs } from "./utils/zeitquelle.ts";

await store.oeffneSpeicher();

const { makeDirectiveSynth, createTtsStore, makeAblageBisFreigabe, summarizeCall } = await ladeSprachdienste();

const provisioningQueue = createQueue();

const { requestTenant, requireTenant, mandantAufloesen } = makeRequestTenant(store);

const { gates: outboundGates, callQuotaDenial } = makeOutboundGates({
  store,
  config,
  requestTenant,
  internalIdentity,
  OWNER_ID,
  TENANT_REJECT,
});

const metering = makeMetering({ store });

const mailer = selectMailer(config);

const auditStoreRef = { current: null };

const durableAudit = makeDurableAudit({ audit, auditStoreRef });

const durableAuditFor = (tenantId) => makeDurableAudit({ audit, auditStoreRef, tenantId });

const leseGespraech = (conversationId) =>
  elevenlabsConvai().fetchConversation({ fetchImpl: anfrage, account: config.voice.elevenLabsOutbound, conversationId });

const ANRUFKOSTEN_ABRUF_FRIST_MS = 10_000;

const anrufkostenLauf = macheAnrufkostenLauf({
  speicher: store.anrufkosten,
  leseGespraech: (conversationId) =>
    elevenlabsConvai().fetchConversation({
      fetchImpl: anfrage,
      account: config.voice.elevenLabsOutbound,
      conversationId,
      timeoutMs: ANRUFKOSTEN_ABRUF_FRIST_MS,
    }),
  loescheGespraech: (conversationId) =>
    elevenlabsConvai().endConversation({
      fetchImpl: anfrage,
      account: config.voice.elevenLabsOutbound,
      conversationId,
      timeoutMs: ANRUFKOSTEN_ABRUF_FRIST_MS,
    }),
  jetzt: jetztMs,
});

const outageWatch = makeOutageWatch({ store, config, audit, messaging, mailer });

const elRead = makeElConfigRead(config);
const inboundTrunkSweep = makeTrunkSweep({
  store: store.speicherBereiche(store).nummern,
  config,
  elRead,
  reparatur: elevenlabsNummern().inboundTrunkSchreiberWennErlaubt(config),
  mitStartSperre: store.mitStartSperre,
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

const gebeFrei = async (call) => {
  store.leitungsplaetze?.freigeben(call.id);
};

const beendeOhneAufErgebnisZuWarten = (call, ende) =>
  new Promise((gespeichert, gescheitert) => {
    let abschluss = abschlussKern.settleBilling;
    beendeAnruf(
      call,
      {
        ende: {
          ...ende,
          nurEinmal: true,
          beiGewonnen: () => {
            abschluss = callFinish.finishCall;
          },
          meldeErledigt: (erledigt) => {
            if (erledigt) gespeichert();
          },
        },
        auflegen: hangUpForCall({ call, hangUp: null, awaitAndPersistInboundElResult: elevenLabsOutbound.awaitAndPersistInboundElResult }),
        beiAuflegefehler: (fehler) => console.error(`[nachholen] Ergebnis nicht gesichert call=${call.id}: ${fehlerText(fehler)}`),
      },
      { store, finishCall: (beendet) => abschluss(beendet), terminateAndBillCall, billThunk },
    ).catch(gescheitert);
  });

const nachholliste = makeNachholliste({ store, abrechnen: (call) => abschlussKern.settleBilling(call), beende: beendeOhneAufErgebnisZuWarten, nachAbschluss: gebeFrei });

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
  leitungsplaetze: store.leitungsplaetze,
  nachholliste,
});

const abschluesse = zaehleAbschluesse();
export const abrechnungsverfolgung = erzeugeAbrechnungsverfolgung();
const { terminateAndBillCall } = abrechnungsverfolgung;
const callFinish = { ...abschlussKern, finishCall: abschluesse.umhuelle(abschlussKern.finishCall) };

const nachbuchlauf = makeNachbuchlauf({ store, abrechnen: callFinish.settleBilling, now: jetztMs });

const auflegen = makeLeitungAuflegen({ store, voiceControl, taktMs: fristenEinstellungen.fristenTaktMs, erneutMs: fristenEinstellungen.auflegenErneutMs });
const leitungNachfrage = makeLeitungNachfrage({ store, voiceControl, auflegen });

const endCarrierCall = async (callId, gelesen) => {
  const call = (await store.leseCall(callId)) ?? gelesen;
  const auflegenWeg = call ? hangUpAction(auflegen, call, call.twilioSid) : null;
  return auflegenWeg?.();
};
const texte = erzeugeTexte();
const elevenLabsOutbound = elevenlabsOutbound().makeElevenLabsOutbound({
  store,
  texte,
  config,
  beendeAnruf,
  ergebnisSchreiben,
  terminateAndBillCall,
  billThunk,
  finishCall: callFinish.finishCall,
  consultAllowedForCall,
  lookupAvailableFor: elevenLabsLookupAvailableFor,
  endCarrierCall,
});

const lifecycle = makeCallLifecycle({
  store,
  config,
  finishCall: callFinish.finishCall,
  auflegen,
  terminateAndBillCall,
  hangUpAction,
  billThunk, endActiveCall: elevenLabsOutbound.endActiveCall,
  awaitAndPersistInboundElResult: elevenLabsOutbound.awaitAndPersistInboundElResult,
  reattachActiveCallCore,
  cappedEndedAtMs,
  classifyCallTime,
});

const inboundBridges = makeInboundBridges({
  store,
  now: jetztMs,
  umleiten: ({ call, rueckfallUrl }) =>
    umleitenOderAuflegen({ voiceControl, endCarrierCall, call, url: `${config.server.publicUrl}${rueckfallUrl}` }),
});

let anrufstartHandler = null;
const anrufstartVerdrahtung = {
  setzeHandler: (handler) => {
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
  classifyQueuedProvisioningJobs,
  anrufstartHandler: (auftrag) => anrufstartHandler(auftrag),
});

const ttsStore = createTtsStore({
  ttlMs: config.voice.elevenLabsPlayTts.tokenTtlMs,
  ablage: store.ttsAblage,
  bisFreigabeAblage: makeAblageBisFreigabe(store.ttsAblage),
});

const directiveSynth = makeDirectiveSynth({ config, ttsStore, store });

const vorspannErzeuger = elevenlabsOutbound().makeVorspannErzeuger({ config, store, texte, synthese: directiveSynth.synthesizeVorspann });

const vorspannAblauf = makeVorspannAblauf({
  voiceControl,
  auflegen,
  store,
  config,
  ttsStore,
  vorspannZustand: store.vorspannZustand,
  inboundBridges,
  terminateAndBillCall,
  awaitAndPersistInboundElResult: elevenLabsOutbound.awaitAndPersistInboundElResult,
  billThunk,
  finishCall: callFinish.finishCall,
  beiEndefehler: nachholliste.merkeEnde,
  ausgehendGesperrt: () => ausgehendGesperrt(config, store),
  now: jetztMs,
});

const consultDelivery = makeConsultDelivery({ store, webhookHoldMs: config.tenancy.elConsultAnswerMs });

const voiceRender = makeVoiceRender();

setzeKennungInLogzeilen(config.metrics.logRequestId);

const telemetrie = await starteTelemetrie({
  url: config.telemetry.telemetryOtlpUrl,
  benutzer: config.telemetry.telemetryOtlpUser,
  token: config.telemetry.telemetryOtlpToken,
  instanzKennung: config.telemetry.telemetryInstanceId,
  version: config.server.deployedCommit,
  intervallMs: config.telemetry.telemetryIntervalMs,
  poolZustand: store.poolZustand,
  warteschlangeZustand: provisioningQueue.warteschlangeZustand,
  leitungsplaetzeBelegung: store.leitungsplaetze.belegung,
});

const deps = {
  config,
  texte,
  abrechnungsverfolgung,
  abschluesse,
  store,
  audit,
  callFinish,
  leseGespraech,
  lifecycle,
  provisioning,
  outboundGates,
  callQuotaDenial,
  requestTenant,
  requireTenant,
  mandantAufloesen,
  ttsStore,
  directiveSynth,
  voiceRender,
  durableAudit,
  durableAuditFor,
  outageWatch,
  priceDriftWatch,
  nachbuchlauf,
  anrufkostenLauf,
  nachholliste,
  messaging,
  consultDelivery,
  elevenLabsOutbound,
  anrufstartVerdrahtung,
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
