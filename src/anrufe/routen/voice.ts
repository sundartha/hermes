import { Router } from "express";
import type { NextFunction, Request, Response } from "express";
import { z } from "zod";
import { RUECKFALL_SPRACHE } from "../../i18n/sprache.ts";
import { normNum } from "../../begriffe/rufnummern.ts";
import { ANRUF_AKTIV } from "../../begriffe/anruf-zustand.ts";
import { DEFAULT_PROVIDER } from "../../begriffe/nummern-vergabe.ts";
import { ELEVENLABS_HOECHSTDAUER_S, MINUTEN_LESEN_FRIST_MS } from "../../begriffe/anrufe.ts";
import { say as sayD, hangup as hangupD, type VoiceProfile } from "../../begriffe/directives.ts";
import { SPEAK_OUTCOME } from "../../telephony/registry.ts";
import { kundentext } from "../../i18n/kundentext.ts";
import { callFailureReason } from "../../begriffe/failure-reason.ts";
import { zaehleAnrufAbgelehnt, zaehleAnrufGestartet } from "../../utils/betriebsmessung.ts";
import { logInboundPath } from "../inbound-path.ts";
import { INBOUND_PATH } from "../../begriffe/anrufe.ts";
import { beendeAnruf } from "../anruf-abschluss.ts";
import type { Endespeicher } from "../anruf-abschluss.ts";
import { hangUpForCall } from "../call-termination.ts";
import type { BeendeUndRechneAb, billThunk } from "../call-termination.ts";
import type { Leitungsende, LeitungAuflegen } from "../leitung-auflegen.ts";
import { KOSTENPROFIL } from "../../begriffe/kostenarten.ts";
import { makeWebhookIdempotenz } from "../webhook-idempotenz.ts";
import { BRIDGE_STATE, bridgeStateOf, inboundAbgewiesen, istOutboundElProfil } from "../../begriffe/inbound-bridge-state.ts";
import { e164Endung, inboundPfadEntscheidung } from "../../begriffe/inbound-path-decision.ts";
import { elevenlabsOutbound } from "../../elevenlabs/registry.ts";
import { EL_RUECKFALL_PFAD } from "../inbound-bridges.ts";
import {
  AUSGEHENDE_RUECKFALL_ENTSCHEIDUNG,
  EL_BEIN_PFAD,
  RUECKFALL_ENTSCHEIDUNG,
  elBegruessungslautUrl,
  elFehlersatzDirektiven,
  elUebergabeDirektiven,
  ausgehendeRueckfallEntscheidungFuer,
  msSeitBindung,
  rueckfallEntscheidungFuer,
  rueckfallQuelleFuerLog,
} from "../inbound-rueckfall.ts";
import { CALL_CONTROL_EREIGNIS } from "../../telephony/registry.ts";
import { VORSPANN_PFAD } from "../vorspann-ablauf.ts";
import { INBOUND_EL_GRUND, vermerkeUebergabeGescheitert } from "../inbound-uebergabe-gescheitert.ts";
import { callerIsOwnerGranted } from "../callee-is-owner.ts";
import { HTTP_FORBIDDEN, HTTP_NOT_FOUND, HTTP_OK, HTTP_SERVICE_UNAVAILABLE } from "../../utils/http.ts";
import { ergebnisOderNull } from "../../utils/ergebnis-oder-null.ts";
import { NUTZUNG_AUFFRISCHEN_FRIST_MS } from "../../begriffe/speicher.ts";
import { pruefeAbfrage, pruefeKoerper } from "../../utils/eingabe-pruefen.ts";
import { zaehleAbgewiesenenWebhook } from "../../utils/webhook-abweisungen.ts";
import { fehlerText } from "../../utils/fehler-text.ts";
import { ANBIETER, speicherBereiche } from "../../store.js";
import { BOOTSTRAP_TENANT_ID } from "../../begriffe/mandant.ts";
import { cappedEndedAtMs, carrierEndMsOf } from "../../begriffe/anrufdauer.ts";
import { MS_PER_MINUTE } from "../../utils/timer.ts";
import { KUNDENZUSTAND } from "../../begriffe/abrechnung.ts";
import { abgehobenAtVon, liesRestminuten as liesRestminutenAusSpeicher } from "../../billing/eingang.ts";
import type { MinutenJeTarif } from "../../konfiguration/minuten-je-tarif.ts";
import { jetztDatum, jetztMs, schlafe } from "../../utils/zeitquelle.ts";

type Gesetzt<T> = { [Schluessel in keyof T]-?: NonNullable<T[Schluessel]> };
type InboundKonfiguration = Parameters<typeof inboundPfadEntscheidung>[0]["config"]["voice"]["elevenLabsInbound"];
type Diagnose = NonNullable<Parameters<typeof callFailureReason>[0]>["diagnostics"];

interface Anruf {
  id: string;
  tenantId: string;
  to: string;
  provider: string;
  status?: string;
  language?: string;
  answeredAt?: string | undefined;
  elBoundAt?: string;
  maxDurationS?: number;
  costProfile?: unknown;
  elFallbackAt?: unknown;
  elevenlabsConversationId?: string | null;
  elNachlaufStartedAt?: string | null;
  streamToken?: string;
}

type AnrufOderLeer = Anruf | null | undefined;
type AnrufTeil = Partial<Anruf>;

interface Wiederanbindung {
  call?: AnrufOderLeer;
  fehlgeschlagen?: boolean;
}

interface Lebenszyklus {
  reattachActiveCall: (callId: string) => Promise<Wiederanbindung>;
  armMaxDurationTimer: (call: Anruf, sid: string | undefined) => unknown;
}

interface Konfiguration {
  billing: { minutenJeTarif: MinutenJeTarif };
  safety: { skipTwilioSignatureCheck: boolean };
  server: { publicUrl: string };
  voice: {
    inboundOwnerGreetingEnabled: unknown;
    inboundOwnerGreetingTenantIds: unknown;
    elevenLabsInbound: InboundKonfiguration & Gesetzt<InboundKonfiguration> & { begruessungslautEnabled: boolean };
  };
}

type NummernBeleg = NonNullable<Parameters<typeof inboundPfadEntscheidung>[0]["numberRecord"]> & { tenantId: string };

interface Speicher extends Endespeicher {
  getCall: (callId: unknown) => AnrufOderLeer;
  leseCall?: (callId: string) => Promise<AnrufOderLeer>;
  leseCallUngebunden?: (callId: string) => Promise<AnrufOderLeer>;
  anrufHierBewacht: (callId: string) => boolean;
  tenantContext: (tenantId: string | undefined) => { ownerName: unknown } | Promise<{ ownerName: unknown }>;
  tenantPrivateNumber: (tenantId: string) => unknown;
  mandantSperreGelesen: (tenantId: string) => Promise<{ aboZustand: () => string | null }>;
  tenantSubscription: (tenantId: string) => Promise<{ planSlug?: string | null; currentPeriodStart?: number | null; currentPeriodEnd?: number | null }>;
  activeCallsForSql: (tenantId: string) => Promise<Anruf[]>;
  gebuchteSprachminuten: (tenantId: string, abIso: string) => Promise<number>;
  createCall: (felder: object) => Anruf;
  persistCall: (callId: string) => Promise<unknown>;
  markAnswered: (callId: string) => unknown;
  markInboundElFallback: (callId: string, zeitpunkt: string) => unknown;
  recordWebhookAnchors: (callId: unknown, anchors: string[]) => unknown;
  leitungsplaetze: {
    belegenEingehend: (anfrage: { callId: string; tenantId: string; weg: string; maxDauerS: number }) => unknown;
  };
}

interface Bereiche {
  anrufe: {
    numberRecordByE164: (e164: string) => Promise<NummernBeleg | null | undefined>;
  };
  mandant: { tenantContext: (tenantId: string) => Promise<{ ownerName: unknown }> };
  einstellungen: { recordCostProfile: (callId: string, profil: string) => Promise<unknown> };
}

interface Ereignisse {
  parseLifecycleEvent: (body: unknown) => { status: string; diagnostics: Diagnose };
  parseSpeakOutcome: (body: unknown) => { outcome: string; reason: unknown };
  parseCallControlEvent: (body: unknown) => { ereignis?: string };
  parseWiedergabeStatus: (body: unknown) => unknown;
}

interface Bruecken {
  armDeadlines: (callId: string) => unknown;
  armBindingDeadline: (callId: string) => unknown;
  clearDeadlines: (callId: string) => unknown;
}

interface Synthese {
  synthesizeDirectiveAudio: (call: Anruf, directives: unknown[], eingangMs: unknown) => Promise<unknown[]>;
}

interface VorspannAblauf {
  behandle: (anfrage: { call: Anruf; ereignis: object; zugang: Zugang; nachLesen?: () => void; endeUm?: string }) => Promise<unknown>;
}

interface Zugang {
  username: string;
  password: string;
}

type Render = (directives: unknown[], provider: string | undefined) => string;
type SendeXml = (res: Antwort, call: Anruf, directives: unknown[]) => Promise<void>;
interface Aufruf {
  query: { callId?: unknown; quelle?: unknown };
  body: unknown;
  headers: Request["headers"];
}

type Protokoll = (aktion: string, req: Aufruf, detail: string) => unknown;

interface VoiceDeps {
  store: Speicher;
  bereiche: Bereiche;
  config: Konfiguration;
  lifecycle: Lebenszyklus;
  webhookEvents: (provider: string | undefined) => Ereignisse;
  inboundBridges: Bruecken;
  directiveSynth: Synthese;
  render: Render;
  sendVoiceXml: SendeXml;
  vorspannAblauf: VorspannAblauf;
}

interface Anfrage extends Request {
  rawBody?: Buffer;
}

type Antwort = Response & { locals: { eingangMs?: number } };

interface Sprachtexte {
  budgetExhaustedHangup: string;
  turnErrorSpeech: string;
  voiceProfile: VoiceProfile;
  inboundFehlersatz: (ownerName: unknown) => string;
}

const SEKUNDEN_JE_MINUTE = 60;

interface Vermerkfall {
  call: Anruf;
  nowMs: number;
}

interface Antwortfall extends Vermerkfall {
  res: Antwort;
}

interface InboundLeg {
  direction: string;
  from: string;
  to: string;
  twilioSid: string | undefined;
  tenantId: string;
  provider: string;
  language: string;
  costProfile: string;
}

interface InboundPfad {
  kostenprofil: string;
  weg: string;
  antworte: (fall: { res: Antwort; call: Anruf; locale: Sprachtexte }, deps: VoiceDeps) => Promise<void>;
}

interface RueckfallWeg {
  entscheide: (anfrage: { call: AnrufOderLeer; nowMs: number }) => string;
  antworten: Readonly<Record<string, (fall: Antwortfall, deps: VoiceDeps) => unknown>>;
  vermerkNachFehler: Readonly<Record<string, ((fall: Vermerkfall, deps: VoiceDeps) => unknown) | undefined>>;
  antworteNachFehler: (fall: { res: Antwort; call: AnrufOderLeer }, deps: VoiceDeps) => void | Promise<void>;
}

const RUNNING_DOCUMENT_UNTOUCHED: unknown[] = [];

function repeatDeliveryXml(call: AnrufTeil, deps: VoiceDeps): string | Promise<string> {
  if (inboundAbgewiesen(call)) return fehlersatzOhneAufloesungXml({ call }, deps);
  return deps.render(RUNNING_DOCUMENT_UNTOUCHED, call.provider);
}

const queryText = (wert: unknown): string => z.string().catch("").parse(wert);

const TTS_TOKEN_MAX = 128;
const TTS_TOKEN = z.string().max(TTS_TOKEN_MAX).regex(/^[A-Za-z0-9_-]+$/);
const TEXT_FELD = z.string().optional();
const VOICE_ABFRAGE = z.object({ callId: TEXT_FELD });
const ZAHL_ODER_TEXT = z.union([z.string(), z.number()]).optional();
const STATUS_FELDER = {
  CallSid: TEXT_FELD,
  CallStatus: TEXT_FELD,
  CallDuration: ZAHL_ODER_TEXT,
  HangupCause: TEXT_FELD,
  HangupSource: TEXT_FELD,
  SipHangupCause: TEXT_FELD,
};
const STATUS_KOERPER = z.object(STATUS_FELDER);
const VORSPANN_NUTZLAST = z.object({ call_control_id: TEXT_FELD, status: TEXT_FELD });
const VORSPANN_DATEN = z.object({ event_type: TEXT_FELD, payload: VORSPANN_NUTZLAST.optional() });
const VORSPANN_KOERPER = z.object({ data: VORSPANN_DATEN.optional() });

function anfrageGeprueft(req: { query: unknown; body: unknown }, res: Response, koerper?: z.ZodType): boolean {
  if (pruefeAbfrage(res, { schema: VOICE_ABFRAGE }, req.query) === undefined) return false;
  return koerper === undefined || pruefeKoerper(res, { schema: koerper }, req.body) !== undefined;
}

const VOICE_KOERPER = z.object({
  To: z.string().optional().catch(undefined),
  From: z.string().min(1).catch("unbekannt"),
  CallSid: z.string().optional().catch(undefined),
});

const STATUS_LOG_PREFIX = "[voice/status]";
const STATUS_WIEDERANBINDUNG_VERSUCHE = 3;
const STATUS_WIEDERANBINDUNG_ABSTAND_MS = 500;

async function wiederanbindenMitWiederholung(callId: string, lifecycle: Lebenszyklus): Promise<Wiederanbindung> {
  let reattached = await lifecycle.reattachActiveCall(callId);
  for (let versuch = 1; versuch <= STATUS_WIEDERANBINDUNG_VERSUCHE; versuch += 1) {
    if (!reattached.fehlgeschlagen) return reattached;
    console.error(
      `${STATUS_LOG_PREFIX} Wiederanbindung fehlgeschlagen (callId=${callId}, versuch=${String(versuch)}/${String(STATUS_WIEDERANBINDUNG_VERSUCHE)})`,
    );
    await schlafe(STATUS_WIEDERANBINDUNG_ABSTAND_MS);
    if (versuch < STATUS_WIEDERANBINDUNG_VERSUCHE) reattached = await lifecycle.reattachActiveCall(callId);
  }
  console.error(`${STATUS_LOG_PREFIX} Statusereignis verworfen (callId=${callId})`);
  return reattached;
}

function statusLifecycleFuer(call: AnrufOderLeer, lifecycle: Lebenszyklus): Pick<Lebenszyklus, "reattachActiveCall"> {
  if (!call) return { reattachActiveCall: (id: string) => wiederanbindenMitWiederholung(id, lifecycle) };
  return {
    reattachActiveCall: (id: string) =>
      Promise.resolve(lifecycle.reattachActiveCall(id)).catch((err: unknown) => {
        console.error(`${STATUS_LOG_PREFIX} Wiederanbindung abgelehnt (callId=${id}): ${fehlerText(err)}`);
        throw err;
      }),
  };
}

const ANGENOMMEN_STATUS = Object.freeze(["in-progress", "answered"]);
const EL_RUECKFALL_LOG_PREFIX = "[el-rueckfall]";
const EL_BEIN_LOG_PREFIX = "[el-bein]";
const VORSPANN_LOG_PREFIX = "[vorspann]";
const INBOUND_LOG_PREFIX = "[inbound]";
const ABHEBEN_LOG_PREFIX = "[voice] abheben schreiben fehlgeschlagen";

const elZugangVon = (config: Konfiguration): Zugang => ({
  username: config.voice.elevenLabsInbound.sipUser,
  password: config.voice.elevenLabsInbound.sipPassword,
});

async function sendElDial(
  { res, call, did, wartetonUrl }: { res: Antwort; call: Anruf; did: string; wartetonUrl: string | undefined },
  { config, inboundBridges, sendVoiceXml }: VoiceDeps,
): Promise<void> {
  inboundBridges.armDeadlines(call.id);
  await sendVoiceXml(
    res,
    call,
    elUebergabeDirektiven({
      call,
      did,
      zugang: elZugangVon(config),
      publicUrl: config.server.publicUrl,
      begruessungslautUrl: wartetonUrl,
    }),
  );
}

function eingehenderWartetonUrl(config: Konfiguration): string | undefined {
  return config.voice.elevenLabsInbound.begruessungslautEnabled ? elBegruessungslautUrl(config.server.publicUrl) : undefined;
}

async function sendElUebergabe({ res, call }: { res: Antwort; call: Anruf }, deps: VoiceDeps): Promise<void> {
  logInboundPath({ callId: call.id, path: INBOUND_PATH.ELEVENLABS });
  await sendElDial({ res, call, did: call.to, wartetonUrl: eingehenderWartetonUrl(deps.config) }, deps);
}

const INBOUND_PFAD: Readonly<Record<string, InboundPfad>> = Object.freeze({
  [INBOUND_PATH.ELEVENLABS]: Object.freeze({ kostenprofil: KOSTENPROFIL.TELNYX_INBOUND_EL_CONVAI, weg: ANBIETER.ELEVENLABS, antworte: sendElUebergabe }),
  [INBOUND_PATH.ABGEWIESEN]: Object.freeze({ kostenprofil: KOSTENPROFIL.TELNYX_INBOUND_BUDGET, weg: ANBIETER.TELNYX, antworte: sendAbweisung }),
});
function inboundPfadFuer({ config, tenantId, numberRecord }: { config: Konfiguration; tenantId: string; numberRecord: NummernBeleg }): InboundPfad {
  const pfad = INBOUND_PFAD[inboundPfadEntscheidung({ config, tenantId, numberRecord })];
  if (!pfad) throw new Error("unbekannter Eingangspfad");
  return pfad;
}

const ABWEISUNG_GRUND = "minutes";

function sendKostendeckeAbweisung(
  { res, provider, locale, to }: { res: Antwort; provider: string; locale: Sprachtexte; to: string },
  { render }: VoiceDeps,
): void {
  console.log(`${INBOUND_LOG_PREFIX} kostendecke to=${e164Endung(to)}`);
  zaehleAnrufAbgelehnt(ABWEISUNG_GRUND);
  const ansage = sayD(locale.budgetExhaustedHangup, locale.voiceProfile);
  res.type("text/xml").send(render([ansage, hangupD()], provider));
}

async function liesRestminuten(tenantId: string, { store, config }: VoiceDeps): Promise<number> {
  const sperre = await store.mandantSperreGelesen(tenantId);
  if (sperre.aboZustand() !== KUNDENZUSTAND.AKTIV) return 0;
  return liesRestminutenAusSpeicher({ store, minutenJeTarif: config.billing.minutenJeTarif, tenantId, jetztMs: jetztMs() });
}

async function eingehendeHoechstdauerS(tenantId: string, deps: VoiceDeps): Promise<number> {
  if (tenantId === BOOTSTRAP_TENANT_ID) return ELEVENLABS_HOECHSTDAUER_S;
  try {
    const rest = await ergebnisOderNull(liesRestminuten(tenantId, deps), MINUTEN_LESEN_FRIST_MS);
    return (rest ?? 0) * SEKUNDEN_JE_MINUTE;
  } catch (fehler) {
    console.error(`${INBOUND_LOG_PREFIX} restminuten nicht lesbar tenant=${tenantId}: ${fehlerText(fehler)}`);
    return 0;
  }
}

async function sendTechnischesEnde(
  { res, call, provider }: { res: Antwort; call: AnrufOderLeer; provider: string },
  { directiveSynth, render }: VoiceDeps,
): Promise<void> {
  const locale = kundentext(call?.language, (paket) => paket);
  const errorDirectives = [sayD(locale.turnErrorSpeech, locale.voiceProfile), hangupD()];
  const outDirectives = call
    ? await directiveSynth.synthesizeDirectiveAudio(call, errorDirectives, res.locals.eingangMs)
    : errorDirectives;
  res.type("text/xml").send(render(outDirectives, provider));
}

const hierBewacht = (store: Speicher, call: AnrufOderLeer): boolean => call?.status === ANRUF_AKTIV && store.anrufHierBewacht(call.id);

const brauchtWiederanbindung = (store: Speicher, call: Anruf): boolean => call.status === ANRUF_AKTIV && !hierBewacht(store, call);

const wiederanbindungsKennung = (req: Aufruf, call: AnrufOderLeer): string | undefined => queryText(req.query.callId) || call?.id;

async function wiederanbinden(
  { store, lifecycle }: { store: Speicher; lifecycle: Pick<Lebenszyklus, "reattachActiveCall"> },
  call: AnrufOderLeer,
  callId: string,
): Promise<Wiederanbindung> {
  if (hierBewacht(store, call)) return { call };
  if (call?.status === ANRUF_AKTIV) {
    Promise.resolve(lifecycle.reattachActiveCall(callId)).catch(() => undefined);
    return { call };
  }
  return lifecycle.reattachActiveCall(callId);
}

async function aktiverCallFuer(callId: string, deps: VoiceDeps): Promise<AnrufOderLeer> {
  const call = await leseCall(deps.store, callId);
  return (await wiederanbinden(deps, call, callId)).call;
}

function sendAuflegen({ res, call }: { res: Antwort; call: AnrufOderLeer }, { render }: VoiceDeps): void {
  res.type("text/xml").send(render([hangupD()], call?.provider));
}

async function fehlersatzFuer({ call }: { call: Anruf }, { bereiche }: VoiceDeps) {
  const aufloesung = elevenlabsOutbound().inboundElLocaleOf({ call });
  const bundle = kundentext(aufloesung.language, (paket) => paket);
  return {
    text: bundle.inboundFehlersatz((await bereiche.mandant.tenantContext(call.tenantId)).ownerName),
    voiceProfile: bundle.voiceProfile,
    voiceId: aufloesung.voiceId,
  };
}

function vermerkeElGescheitert({ call, nowMs }: Vermerkfall, deps: VoiceDeps): Promise<void> {
  return vermerkeUebergabeGescheitert({ callId: call.id, grund: INBOUND_EL_GRUND.EL_UEBERGABE_GESCHEITERT, nowMs }, deps);
}

async function beendeElGescheitert({ call, nowMs }: Vermerkfall, deps: VoiceDeps): Promise<void> {
  await beendeAnruf(call, { ende: { endstatus: "failed" } }, deps);
  await vermerkeElGescheitert({ call, nowMs }, deps);
}

async function legeGescheitertAuf({ res, call, nowMs }: Antwortfall, deps: VoiceDeps): Promise<void> {
  await beendeAnruf(call, { ende: { endstatus: "failed" } }, deps);
  const geschrieben = vermerkeElGescheitert({ call, nowMs }, deps);
  sendAuflegen({ res, call }, deps);
  await geschrieben;
}

async function sprecheFehlersatz({ res, call, nowMs }: Antwortfall, deps: VoiceDeps): Promise<void> {
  const geschrieben = vermerkeElGescheitert({ call, nowMs }, deps);
  await deps.sendVoiceXml(res, call, elFehlersatzDirektiven(await fehlersatzFuer({ call }, deps)));
  await geschrieben;
}

async function sendAbweisung({ res, call }: { res: Antwort; call: Anruf }, deps: VoiceDeps): Promise<void> {
  logInboundPath({ callId: call.id, path: INBOUND_PATH.ABGEWIESEN });
  const grund = INBOUND_EL_GRUND.EL_OHNE_REGISTRIERUNG;
  const geschrieben = vermerkeUebergabeGescheitert({ callId: call.id, grund, nowMs: jetztMs() }, deps);
  console.log(`${INBOUND_LOG_PREFIX} ${INBOUND_PATH.ABGEWIESEN} grund=${grund} call=${call.id}`);
  await deps.sendVoiceXml(res, call, elFehlersatzDirektiven(await fehlersatzFuer({ call }, deps)));
  await geschrieben;
}

async function vermerkeNachFehlerBestEffort(
  { call, nowMs, weg }: { call: AnrufOderLeer; nowMs: number; weg: RueckfallWeg },
  deps: VoiceDeps,
): Promise<void> {
  const vermerke = weg.vermerkNachFehler[weg.entscheide({ call, nowMs })];
  if (!call || !vermerke) return;
  try {
    await vermerke({ call, nowMs }, deps);
  } catch (err) {
    console.error(EL_RUECKFALL_LOG_PREFIX, "vermerk:", fehlerText(err));
  }
}

async function ownerNameBestEffort({ call }: { call: AnrufTeil | null | undefined }, { store }: VoiceDeps): Promise<unknown> {
  if (!call) return "";
  try {
    return (await store.tenantContext(call.tenantId)).ownerName;
  } catch {
    return "";
  }
}

async function fehlersatzOhneAufloesungXml({ call }: { call: AnrufTeil | null | undefined }, deps: VoiceDeps): Promise<string> {
  const bundle = kundentext(call?.language, (paket) => paket);
  const satz = sayD(bundle.inboundFehlersatz(await ownerNameBestEffort({ call }, deps)), bundle.voiceProfile);
  return deps.render([satz, hangupD()], call?.provider ?? DEFAULT_PROVIDER);
}

async function sendFehlersatzOhneAufloesung({ res, call }: { res: Antwort; call: AnrufOderLeer }, deps: VoiceDeps): Promise<void> {
  res.type("text/xml").send(await fehlersatzOhneAufloesungXml({ call }, deps));
}

const EINGEHENDER_RUECKFALL: RueckfallWeg = Object.freeze({
  entscheide: rueckfallEntscheidungFuer,
  antworten: Object.freeze({
    [RUECKFALL_ENTSCHEIDUNG.AUFLEGEN]: sendAuflegen,
    [RUECKFALL_ENTSCHEIDUNG.FEHLERSATZ]: sprecheFehlersatz,
  }),
  vermerkNachFehler: Object.freeze({ [RUECKFALL_ENTSCHEIDUNG.FEHLERSATZ]: vermerkeElGescheitert }),
  antworteNachFehler: sendFehlersatzOhneAufloesung,
});

const AUSGEHENDER_RUECKFALL: RueckfallWeg = Object.freeze({
  entscheide: ausgehendeRueckfallEntscheidungFuer,
  antworten: Object.freeze({
    [AUSGEHENDE_RUECKFALL_ENTSCHEIDUNG.AUFLEGEN]: sendAuflegen,
    [AUSGEHENDE_RUECKFALL_ENTSCHEIDUNG.AUFLEGEN_GESCHEITERT]: legeGescheitertAuf,
  }),
  vermerkNachFehler: Object.freeze({ [AUSGEHENDE_RUECKFALL_ENTSCHEIDUNG.AUFLEGEN_GESCHEITERT]: beendeElGescheitert }),
  antworteNachFehler: sendAuflegen,
});

const rueckfallWegFuer = (call: AnrufOderLeer): RueckfallWeg => (istOutboundElProfil(call) ? AUSGEHENDER_RUECKFALL : EINGEHENDER_RUECKFALL);

async function antworteAufElRueckfall(req: Aufruf, res: Antwort, deps: VoiceDeps): Promise<void> {
  if (!anfrageGeprueft(req, res)) return;
  let call: AnrufOderLeer = null;
  try {
    call = await aktiverCallFuer(queryText(req.query.callId), deps);
    const nowMs = jetztMs();
    const weg = rueckfallWegFuer(call);
    const entscheidung = weg.entscheide({ call, nowMs });
    console.log(
      EL_RUECKFALL_LOG_PREFIX,
      JSON.stringify({
        callId: call?.id ?? null,
        quelle: rueckfallQuelleFuerLog(queryText(req.query.quelle)),
        entscheidung,
        ms_seit_bindung: msSeitBindung(call, nowMs),
      }),
    );
    if (!call) {
      sendAuflegen({ res, call }, deps);
      return;
    }
    const antworte = weg.antworten[entscheidung];
    if (!antworte) throw new Error("unbekannte Rueckfallentscheidung");
    await antworte({ res, call, nowMs }, deps);
  } catch (err) {
    console.error(EL_RUECKFALL_LOG_PREFIX, fehlerText(err));
    const weg = rueckfallWegFuer(call);
    const vermerkt = vermerkeNachFehlerBestEffort({ call, nowMs: jetztMs(), weg }, deps);
    await weg.antworteNachFehler({ res, call }, deps);
    await vermerkt;
  }
}

function beinAngenommen({ call, status }: { call: Anruf; status: string }): boolean {
  return ANGENOMMEN_STATUS.includes(status) && call.status === ANRUF_AKTIV && bridgeStateOf(call) === BRIDGE_STATE.WARTET;
}

const leseCall = (store: Speicher, callId: string): AnrufOderLeer | Promise<AnrufOderLeer> => (store.leseCall ? store.leseCall(callId) : store.getCall(callId));
const leseCallUngebunden = (store: Speicher, callId: string): AnrufOderLeer | Promise<AnrufOderLeer> =>
  store.leseCallUngebunden ? store.leseCallUngebunden(callId) : store.getCall(callId);

async function lesenMitFehler(
  lesen: (callId: string) => AnrufOderLeer | Promise<AnrufOderLeer>,
  callId: string,
  logPrefix: string,
): Promise<{ call?: AnrufOderLeer; fehler?: true }> {
  try {
    return { call: await lesen(callId) };
  } catch (err) {
    console.error(logPrefix, `Anruf lesen fehlgeschlagen (callId=${callId || "-"}):`, fehlerText(err));
    return { fehler: true };
  }
}

const leseCallMitFehler = (store: Speicher, callId: string, logPrefix: string) => lesenMitFehler((id: string) => leseCall(store, id), callId, logPrefix);

const leseCallBestEffort = async (store: Speicher, callId: string, logPrefix: string): Promise<AnrufOderLeer> => (await leseCallMitFehler(store, callId, logPrefix)).call;

const leseCallUngebundenBestEffort = async (store: Speicher, callId: string, logPrefix: string): Promise<AnrufOderLeer> =>
  (await lesenMitFehler((id: string) => leseCallUngebunden(store, id), callId, logPrefix)).call;

const statusCallFinden = (req: Aufruf, store: Speicher): Promise<{ call?: AnrufOderLeer; fehler?: true }> | { call: Anruf } => {
  const callId = queryText(req.query.callId);
  const callSid = VOICE_KOERPER.parse(req.body).CallSid;
  const gespiegelt = (!store.leseCall || callId === "") && typeof store.getCall === "function" ? store.getCall(callSid) : null;
  if (gespiegelt) return { call: gespiegelt };
  if (callId === "") return lesenMitFehler(() => leseCall(store, callSid ?? ""), callId, STATUS_LOG_PREFIX);
  return leseCallMitFehler(store, callId, STATUS_LOG_PREFIX);
};

async function vermerkeElBein(req: Aufruf, res: Antwort, { store, inboundBridges, webhookEvents }: VoiceDeps): Promise<void> {
  if (!anfrageGeprueft(req, res, STATUS_KOERPER)) return;
  res.sendStatus(HTTP_OK);
  const callId = queryText(req.query.callId);
  const call = store.leseCallUngebunden ? await leseCallUngebundenBestEffort(store, callId, EL_BEIN_LOG_PREFIX) : store.getCall(callId);
  if (!call) return;
  const { status } = webhookEvents(call.provider).parseLifecycleEvent(req.body);
  const angenommen = beinAngenommen({ call, status });
  console.log(EL_BEIN_LOG_PREFIX, JSON.stringify({ callId: call.id, status, angenommen }));
  if (angenommen) inboundBridges.armBindingDeadline(call.id);
}

function bestaetigeFallsOffen(res: Antwort): void {
  if (!res.headersSent) res.sendStatus(HTTP_OK);
}

async function leseCallVorAntwort(store: Speicher, callId: string, res: Antwort): Promise<AnrufOderLeer> {
  const lesen = leseCallBestEffort(store, callId, VORSPANN_LOG_PREFIX);
  const rechtzeitig = await ergebnisOderNull(lesen.then((call) => ({ call })), NUTZUNG_AUFFRISCHEN_FRIST_MS);
  if (rechtzeitig) return rechtzeitig.call;
  res.sendStatus(HTTP_OK);
  return lesen;
}

const AUFLEGEN_WIEDERHOLUNGEN = 3;
const AUFLEGEN_WIEDERHOLUNG_ABSTAND_MS = 1000;

async function wiederholeAufgelegt(vorspannAblauf: VoiceDeps["vorspannAblauf"], args: Parameters<VoiceDeps["vorspannAblauf"]["behandle"]>[0]): Promise<void> {
  for (let versuch = 0; versuch < AUFLEGEN_WIEDERHOLUNGEN; versuch += 1) {
    await schlafe(AUFLEGEN_WIEDERHOLUNG_ABSTAND_MS);
    try {
      await vorspannAblauf.behandle(args);
      return;
    } catch (fehler) {
      console.error(VORSPANN_LOG_PREFIX, fehlerText(fehler));
    }
  }
}

async function antworteAufVorspannEreignis(
  req: Aufruf,
  res: Antwort,
  { store, config, webhookEvents, vorspannAblauf }: VoiceDeps,
): Promise<void> {
  if (!anfrageGeprueft(req, res, VORSPANN_KOERPER)) return;
  const empfangen = jetztDatum().toISOString();
  const call = await leseCallVorAntwort(store, queryText(req.query.callId), res);
  if (!call) {
    bestaetigeFallsOffen(res);
    return;
  }
  const ereignisse = webhookEvents(call.provider);
  const ereignis = { ...ereignisse.parseCallControlEvent(req.body), wiedergabeStatus: ereignisse.parseWiedergabeStatus(req.body) };
  const auftrag = {
    call,
    ereignis,
    zugang: elZugangVon(config),
    nachLesen: () => {
      bestaetigeFallsOffen(res);
    },
  };
  const verarbeitung = vorspannAblauf.behandle(auftrag);
  if (ereignis.ereignis !== CALL_CONTROL_EREIGNIS.AUFGELEGT) bestaetigeFallsOffen(res);
  try {
    await verarbeitung;
  } catch (fehler) {
    const fruehBestaetigt = res.headersSent;
    if (!fruehBestaetigt) res.status(HTTP_SERVICE_UNAVAILABLE).end();
    console.error(VORSPANN_LOG_PREFIX, fehlerText(fehler));
    if (fruehBestaetigt && ereignis.ereignis === CALL_CONTROL_EREIGNIS.AUFGELEGT) await wiederholeAufgelegt(vorspannAblauf, { ...auftrag, endeUm: empfangen });
    return;
  }
  console.log(VORSPANN_LOG_PREFIX, "verarbeitet", JSON.stringify({ callId: call.id, ereignis: ereignis.ereignis }));
}

async function ownerTonFuer({ from, tenantId }: { from: string; tenantId: string }, { store, config }: VoiceDeps): Promise<boolean> {
  return callerIsOwnerGranted({
    from: normNum(from),
    ownNumber: await store.tenantPrivateNumber(tenantId),
    tenantId,
    enabled: config.voice.inboundOwnerGreetingEnabled,
    allowedTenantIds: config.voice.inboundOwnerGreetingTenantIds,
  });
}

async function erzeugeInboundCall({ leg, maxDurationS }: { leg: InboundLeg; maxDurationS: number }, deps: VoiceDeps): Promise<Anruf> {
  const call = deps.store.createCall({
    ...leg,
    maxDurationS,
    callerIsOwner: await ownerTonFuer({ from: leg.from, tenantId: leg.tenantId }, deps),
  });
  zaehleAnrufGestartet("inbound");
  return call;
}

interface VoiceRoutenParameter {
  store: Speicher;
  config: Konfiguration;
  audit: Protokoll;
  voiceRender: { render: Render };
  directiveSynth: Synthese;
  ttsStore: { takeOnce: (token: string | undefined) => Promise<{ contentType: string; bytes: Buffer } | null | undefined> };
  lifecycle: Lebenszyklus;
  finishCall: Parameters<typeof billThunk>[0];
  webhookEvents: VoiceDeps["webhookEvents"];
  providerFromHeaders: (headers: Request["headers"]) => string | null | undefined;
  inboundSignatureVerifier: () => {
    verifyInboundSignature: (anfrage: {
      headers: Request["headers"];
      rawBody: Buffer | undefined;
      url: string;
      params: unknown;
    }) => boolean;
  };
  terminateAndBillCall: BeendeUndRechneAb;
  auflegen?: LeitungAuflegen | undefined;
  billThunk: typeof billThunk;
  startInboundNachlauf: (callId: string, beginnUm?: string) => unknown;
  awaitAndPersistInboundElResult: (callId: string) => Promise<unknown>;
  inboundBridges: Bruecken;
  vorspannAblauf: VorspannAblauf;
}

interface StatusDeps extends VoiceDeps {
  auflegen?: LeitungAuflegen | undefined;
  finishCall: VoiceRoutenParameter["finishCall"];
  terminateAndBillCall: BeendeUndRechneAb;
  billThunk: typeof billThunk;
  startInboundNachlauf: VoiceRoutenParameter["startInboundNachlauf"];
  awaitAndPersistInboundElResult: VoiceRoutenParameter["awaitAndPersistInboundElResult"];
}

type EingangDeps = VoiceDeps & Pick<VoiceRoutenParameter, "audit" | "providerFromHeaders">;

async function liefereTts(ttsStore: VoiceRoutenParameter["ttsStore"], req: Request<{ token: string }>, res: Antwort): Promise<void> {
  if (!TTS_TOKEN.safeParse(req.params.token).success) {
    res.status(HTTP_NOT_FOUND).end();
    return;
  }
  try {
    const audio = await ttsStore.takeOnce(req.params.token);
    if (!audio) {
      res.status(HTTP_NOT_FOUND).end();
      return;
    }
    res.type(audio.contentType).send(audio.bytes);
  } catch (err) {
    console.error("[voice/tts]", fehlerText(err));
    res.status(HTTP_NOT_FOUND).end();
  }
}

type Signaturzugang = Pick<VoiceRoutenParameter, "config" | "providerFromHeaders" | "inboundSignatureVerifier">;

function makeSignaturPruefung({ config, providerFromHeaders, inboundSignatureVerifier }: Signaturzugang) {
  const { safety, server } = config;
  return (req: Anfrage, res: Antwort, next: NextFunction): void => {
    if (safety.skipTwilioSignatureCheck) {
      next();
      return;
    }
    const ok = inboundSignatureVerifier().verifyInboundSignature({
      headers: req.headers,
      rawBody: req.rawBody,
      url: server.publicUrl + req.originalUrl,
      params: req.body ?? {},
    });
    if (!ok) {
      zaehleAbgewiesenenWebhook();
      console.warn(
        `[voice-signature] ungueltige Inbound-Signatur -> 403 (path=${req.baseUrl}${req.path} provider=${providerFromHeaders(req.headers) ?? "unknown"})`,
      );
      res.status(HTTP_FORBIDDEN).send("invalid inbound signature");
      return;
    }
    next();
  };
}

function armiereAbAbheben({ call, sid }: { call: Anruf; sid: string | undefined }, { store, lifecycle }: VoiceDeps): void {
  const jetztIso = (): string => new Date(jetztMs()).toISOString();
  const frist = (abgehobenAt: string): void => {
    lifecycle.armMaxDurationTimer({ ...call, answeredAt: abgehobenAt }, sid);
  };
  Promise.resolve(store.markAnswered(call.id)).then(
    (abgehoben) => {
      frist(abgehobenAtVon(abgehoben) ?? jetztIso());
    },
    (fehler: unknown) => {
      console.error(ABHEBEN_LOG_PREFIX, call.id, fehlerText(fehler));
      frist(jetztIso());
    },
  );
}

async function nimmEingehendAn(req: Aufruf, res: Antwort, deps: EingangDeps): Promise<void> {
  const { store, bereiche, config, audit, render, providerFromHeaders } = deps;
  const provider = providerFromHeaders(req.headers) ?? DEFAULT_PROVIDER;
  let call: Anruf | undefined;
  try {
    const body = VOICE_KOERPER.parse(req.body);
    const to = normNum(body.To);
    const numberRecord = await bereiche.anrufe.numberRecordByE164(to);
    if (!numberRecord) {
      audit("inbound_unrouted", req, `to=${to || "-"}`);
      const unbekannt = kundentext(RUECKFALL_SPRACHE, (paket) => paket);
      res.type("text/xml").send(render([sayD(unbekannt.nummerNichtErreichbar, unbekannt.voiceProfile), hangupD()], provider));
      return;
    }
    const tenantId = numberRecord.tenantId;
    const language = RUECKFALL_SPRACHE;
    const locale = kundentext(language, (paket) => paket);

    const maxDurationS = await eingehendeHoechstdauerS(tenantId, deps);
    if (maxDurationS <= 0) {
      sendKostendeckeAbweisung({ res, provider, locale, to }, deps);
      return;
    }

    const pfad = inboundPfadFuer({ config, tenantId, numberRecord });
    const inboundLeg = {
      direction: "inbound",
      from: body.From,
      to,
      twilioSid: body.CallSid,
      tenantId,
      provider,
      language,
      costProfile: pfad.kostenprofil,
    };
    const angelegt = await erzeugeInboundCall({ leg: inboundLeg, maxDurationS }, deps);
    call = angelegt;
    try {
      await bereiche.einstellungen.recordCostProfile(angelegt.id, pfad.kostenprofil);
    } finally {
      await store.persistCall(angelegt.id);
    }
    store.leitungsplaetze.belegenEingehend({ callId: angelegt.id, tenantId, weg: pfad.weg, maxDauerS: maxDurationS });
    armiereAbAbheben({ call: angelegt, sid: body.CallSid }, deps);
    await pfad.antworte({ res, call: angelegt, locale }, deps);
  } catch (err) {
    console.error("[incoming]", fehlerText(err));
    await sendTechnischesEnde({ res, call, provider }, deps);
  }
}

async function statusAnruf(req: Aufruf, gefunden: AnrufOderLeer, { store, lifecycle }: VoiceDeps): Promise<AnrufOderLeer> {
  const callId = wiederanbindungsKennung(req, gefunden);
  if (gefunden && !brauchtWiederanbindung(store, gefunden)) return gefunden;
  if (!callId) return null;
  return (await wiederanbinden({ store, lifecycle: statusLifecycleFuer(gefunden, lifecycle) }, gefunden, callId)).call;
}

const ENDSTATUS = Object.freeze(["completed", "busy", "no-answer", "failed", "canceled"]);

async function bestaetigeEnde(req: Aufruf, gefunden: AnrufOderLeer, { webhookEvents, auflegen }: StatusDeps): Promise<void> {
  const callSid = VOICE_KOERPER.parse(req.body).CallSid;
  if (!callSid) return;
  const { status } = webhookEvents(gefunden?.provider ?? DEFAULT_PROVIDER).parseLifecycleEvent(req.body);
  if (ENDSTATUS.includes(status)) await auflegen?.bestaetige(callSid);
}

async function verarbeiteStatus(req: Aufruf, res: Antwort, deps: StatusDeps): Promise<void> {
  const { store, webhookEvents } = deps;
  if (!anfrageGeprueft(req, res, STATUS_KOERPER)) return;
  res.sendStatus(HTTP_OK);
  const gefunden = (await statusCallFinden(req, store)).call;
  await bestaetigeEnde(req, gefunden, deps);
  const call = await statusAnruf(req, gefunden, deps);
  if (!call) return;
  const provider = call.provider || DEFAULT_PROVIDER;

  const speak = webhookEvents(provider).parseSpeakOutcome(req.body);
  if (speak.outcome !== SPEAK_OUTCOME.NONE) {
    if (speak.outcome === SPEAK_OUTCOME.FAILED)
      console.error(
        "[voice/speak]",
        JSON.stringify({ callId: call.id, provider, outcome: speak.outcome, reason: speak.reason }),
      );
    return;
  }

  const { status: callStatus, diagnostics } = webhookEvents(provider).parseLifecycleEvent(req.body);
  console.log(
    "[voice/status]",
    JSON.stringify({ callId: call.id, status: callStatus, provider, diagnostics }),
  );
  if (ANGENOMMEN_STATUS.includes(callStatus)) return;
  if (!ENDSTATUS.includes(callStatus)) return;
  await beendeNachStatus({ call, callStatus, diagnostics, deps });
}

function endeAusStatus(callStatus: string, diagnostics?: Diagnose) {
  return {
    endstatus: callStatus === "completed" ? ("completed" as const) : ("failed" as const),
    fehlergrund: callFailureReason({ status: callStatus, diagnostics }),
  };
}

async function beendeNachStatus({ call, callStatus, diagnostics, deps }: { call: Anruf; callStatus: string; diagnostics: Diagnose; deps: StatusDeps }): Promise<void> {
  if (bridgeStateOf(call) === BRIDGE_STATE.GEBUNDEN) {
    await deps.startInboundNachlauf(call.id);
    return;
  }
  await beendeAnruf(call, { ende: { ...endeAusStatus(callStatus, diagnostics), nurWennNochAktiv: true }, auflegen: null }, deps);
}

const istEbenErst = (zeitpunkt: string): boolean => jetztMs() - Date.parse(zeitpunkt) < MS_PER_MINUTE;

async function beendeNachLeitungsende(call: Anruf, { endeUm, status = "completed" }: Leitungsende, deps: StatusDeps): Promise<void> {
  const { elNachlaufStartedAt: nachlaufBeginn } = call;
  if (nachlaufBeginn && istEbenErst(nachlaufBeginn)) return;
  const gebunden = bridgeStateOf(call) === BRIDGE_STATE.GEBUNDEN;
  const zeitpunkt = new Date(cappedEndedAtMs(call, carrierEndMsOf(call, Date.parse(endeUm)), ELEVENLABS_HOECHSTDAUER_S)).toISOString();
  if (gebunden && !nachlaufBeginn && istEbenErst(zeitpunkt)) {
    await deps.startInboundNachlauf(call.id, zeitpunkt);
    return;
  }
  const auflegen = hangUpForCall({ call, hangUp: null, awaitAndPersistInboundElResult: deps.awaitAndPersistInboundElResult });
  const beiAuflegefehler = (fehler: unknown): void => {
    console.error(`[voice/leitungsende] Ergebnis nicht gesichert call=${call.id}: ${fehlerText(fehler)}`);
  };
  await beendeAnruf(call, { ende: { ...endeAusStatus(gebunden ? "completed" : status), zeitpunkt, nurEinmal: true }, auflegen, beiAuflegefehler }, deps);
}

function baueVoiceDeps({ store, config, voiceRender, directiveSynth, lifecycle, webhookEvents, inboundBridges, vorspannAblauf }: VoiceRoutenParameter): VoiceDeps {
  const { render } = voiceRender;
  const sendVoiceXml: SendeXml = async (res, call, directives) => {
    const audio = await directiveSynth.synthesizeDirectiveAudio(call, directives, res.locals.eingangMs);
    res.type("text/xml").send(render(audio, call.provider));
  };
  return {
    store, bereiche: speicherBereiche(store), config, lifecycle, webhookEvents, inboundBridges, directiveSynth,
    render, sendVoiceXml, vorspannAblauf,
  };
}

export function makeVoiceRoutes(parameter: VoiceRoutenParameter): Router {
  const { store, config, audit, ttsStore, providerFromHeaders } = parameter;
  const { finishCall, terminateAndBillCall, billThunk, startInboundNachlauf, awaitAndPersistInboundElResult, auflegen } = parameter;
  const voiceDeps = baueVoiceDeps(parameter);
  const eingangDeps: EingangDeps = { ...voiceDeps, audit, providerFromHeaders };
  const statusDeps: StatusDeps = { ...voiceDeps, auflegen, finishCall, terminateAndBillCall, billThunk, startInboundNachlauf, awaitAndPersistInboundElResult };

  auflegen?.beiLeitungsende(async (leitungsende) => {
    const { leitung, weg, callId, endeUm } = leitungsende;
    const call = await store.leseCall?.(callId);
    if (call?.status !== ANRUF_AKTIV) return;
    if (weg === "texml") return beendeNachLeitungsende(call, leitungsende, statusDeps);
    await voiceDeps.vorspannAblauf.behandle({ call, ereignis: { ereignis: CALL_CONTROL_EREIGNIS.AUFGELEGT, callControlId: leitung }, zugang: elZugangVon(config), endeUm });
  });

  const router = Router();

  const idempotenz = makeWebhookIdempotenz({
    store,
    keepAliveXml: (call) => repeatDeliveryXml(call, voiceDeps),
    elPasswort: () => elZugangVon(config).password,
    jetzt: () => jetztMs(),
    pause: (ms) => schlafe(ms),
  });

  router.get("/voice/tts/:token", (req: Request<{ token: string }>, res: Antwort, next: NextFunction): void => {
    liefereTts(ttsStore, req, res).catch(next);
  });

  router.use("/voice", makeSignaturPruefung(parameter));

  router.post("/voice/incoming", idempotenz.forIncoming, (req, res, next) => {
    nimmEingehendAn(req, res, eingangDeps).catch(next);
  });
  router.post(EL_RUECKFALL_PFAD, idempotenz.forElRueckfall, (req, res, next) => {
    antworteAufElRueckfall(req, res, voiceDeps).catch(next);
  });
  router.post(EL_BEIN_PFAD, idempotenz.forElBein, (req, res, next) => {
    vermerkeElBein(req, res, voiceDeps).catch(next);
  });
  router.post(VORSPANN_PFAD, idempotenz.forVorspann, (req, res, next) => {
    antworteAufVorspannEreignis(req, res, voiceDeps).catch(next);
  });
  router.post("/voice/status", idempotenz.forStatus, (req, res, next) => {
    verarbeiteStatus(req, res, statusDeps).catch(next);
  });

  return router;
}
