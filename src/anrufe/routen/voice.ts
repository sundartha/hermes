import { Router } from "express";
import type { NextFunction, Request, Response } from "express";
import { z } from "zod";
import { RUECKFALL_SPRACHE, kundentext } from "../../i18n/eingang.ts";
import {
  normNum,
  ANRUF_AKTIV,
  DEFAULT_PROVIDER,
  ELEVENLABS_HOECHSTDAUER_S,
  say as sayD,
  hangup as hangupD,
  reject as rejectD,
  gemerkterAnrufer,
  type VoiceProfile,
  callFailureReason,
  INBOUND_PATH,
  KOSTENPROFIL,
  OUTBOUND_WEG,
  BRIDGE_STATE,
  bridgeStateOf,
  elevenLabsWaehlt,
  inboundAbgewiesen,
  istOutboundElProfil,
  e164Endung,
  inboundPfadEntscheidung,
  nachschlagenBisMs,
  type EingehendAnfrage,
  BOOTSTRAP_TENANT_ID,
  KUNDENZUSTAND,
} from "../../begriffe/eingang.ts";
import { SPEAK_OUTCOME } from "../../telephony/registry.ts";
import {
  zaehleAnrufAbgelehnt,
  zaehleAnrufGestartet,
  HTTP_FORBIDDEN,
  HTTP_NOT_FOUND,
  HTTP_OK,
  HTTP_SERVICE_UNAVAILABLE,
  imHintergrund,
  pruefeAbfrage,
  pruefeKoerper,
  zaehleAbgewiesenenWebhook,
  fehlerText,
  jetztMs,
  schlafe,
} from "../../utils/eingang.ts";
import { logInboundPath } from "../inbound-path.ts";
import { beendeAnruf, endeUmAus } from "../anruf-abschluss.ts";
import type { Endespeicher } from "../anruf-abschluss.ts";
import type { MeldeErledigt } from "../ende-anspruch.ts";
import type { BeendeUndRechneAb, billThunk } from "../call-termination.ts";
import type { Leitungsende, LeitungAuflegen } from "../leitung-auflegen.ts";
import { makeWebhookIdempotenz } from "../webhook-idempotenz.ts";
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
import { EL_BEIN_ABFRAGE, VORSPANN_PFAD } from "../vorspann-ablauf.ts";
import { INBOUND_EL_GRUND, vermerkeUebergabeGescheitert } from "../inbound-uebergabe-gescheitert.ts";
import { kommtVonEigenerVerbindung, kostenVonEigenerVerbindung } from "../elevenlabs-waehlt.ts";
import type { Leitungsmeldung } from "../elevenlabs-waehlt.ts";
import { beendeNachAuflegen, verarbeiteLeitungsmeldung } from "../leitungsmeldung.ts";
import type { Leitungsspeicher } from "../leitungsmeldung.ts";
import { calleeIsOwner } from "../callee-is-owner.ts";
import { ANBIETER, bisZeitpunkt, speicherBereiche } from "../../store/eingang.js";
import { abgehobenAtVon, liesRestminutenOderFehler, telnyxKostenErfassen } from "../../billing/eingang.ts";
import type { Kostenmeldung } from "../../billing/eingang.ts";
import type { MinutenJeTarif } from "../../config.ts";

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
  startedAt?: string | undefined;
  elBoundAt?: string;
  maxDurationS?: number;
  minutenfaktor: number;
  costProfile?: unknown;
  elFallbackAt?: unknown;
  elevenlabsConversationId?: string | null;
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
  telephony: { telnyxSipTrunkConnectionId?: string };
  voice: {
    elevenLabsInbound: InboundKonfiguration & Gesetzt<InboundKonfiguration> & { begruessungslautEnabled: boolean };
    elevenLabsOutbound?: { weg?: string };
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
  zusatzminuten: (tenantId: string, abIso: string) => Promise<number>;
  beanspruecheEingehend: (anfrage: EingehendAnfrage) => Promise<Anruf | null>;
  markAnswered: Leitungsspeicher["markAnswered"];
  anrufstartMarker: Leitungsspeicher["anrufstartMarker"];
  markInboundElFallback: (callId: string, zeitpunkt: string) => unknown;
  recordWebhookAnchors: (callId: unknown, anchors: string[]) => unknown;
}

interface Bereiche {
  anrufe: {
    numberRecordByE164: (e164: string) => Promise<NummernBeleg | null | undefined>;
  };
  mandant: { tenantContext: (tenantId: string) => Promise<{ ownerName: unknown }> };
  konto: { handyAnruferMerken: (tenantId: string, anrufer: string) => Promise<boolean> };
  einstellungen: { recordCostProfile: (callId: string, profil: string) => Promise<unknown> };
}

interface Ereignisse {
  parseLifecycleEvent: (body: unknown) => { status: string; diagnostics: Diagnose; gemeldetUm?: string };
  parseSpeakOutcome: (body: unknown) => { outcome: string; reason: unknown };
  parseCallControlEvent: (body: unknown) => Leitungsmeldung & { ereignis?: string; callControlId?: string };
  parseWiedergabeStatus: (body: unknown) => unknown;
  parseKostenmeldung: (body: unknown) => Kostenmeldung | null;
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
  behandle: (anfrage: { call: Anruf; ereignis: object; anElAdresse?: boolean; zugang: Zugang; meldeErledigt?: MeldeErledigt; endeUm?: string | undefined }) => Promise<unknown>;
}

interface Zugang {
  username: string;
  password: string;
}

type Render = (directives: unknown[], provider: string | undefined) => string;
type SendeXml = (res: Antwort, call: Anruf, directives: unknown[]) => Promise<void>;
interface Aufruf {
  query: { callId?: unknown; quelle?: unknown; bein?: unknown };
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
  auflegen?: LeitungAuflegen | undefined;
  finishCall: Parameters<typeof billThunk>[0];
  terminateAndBillCall: BeendeUndRechneAb;
  billThunk: typeof billThunk;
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
const VOICE_ABFRAGE = z.object({ callId: TEXT_FELD, bein: TEXT_FELD });
const ZAHL_ODER_TEXT = z.union([z.string(), z.number()]).optional();
const STATUS_FELDER = {
  CallSid: TEXT_FELD,
  CallStatus: TEXT_FELD,
  CallDuration: ZAHL_ODER_TEXT,
  Timestamp: TEXT_FELD,
  HangupCause: TEXT_FELD,
  HangupSource: TEXT_FELD,
  SipHangupCause: TEXT_FELD,
};
const STATUS_KOERPER = z.object(STATUS_FELDER);
const VORSPANN_NUTZLAST = z.object({ call_control_id: TEXT_FELD, status: TEXT_FELD });
const VORSPANN_DATEN = z.object({ event_type: TEXT_FELD, occurred_at: TEXT_FELD, payload: VORSPANN_NUTZLAST.optional() });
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

function statusLifecycleFuer(lifecycle: Lebenszyklus): Pick<Lebenszyklus, "reattachActiveCall"> {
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
const TELNYX_KOSTEN_LOG_PREFIX = "[telnyx-kosten]";
const VORSPANN_LOG_PREFIX = "[vorspann]";
const INBOUND_LOG_PREFIX = "[inbound]";
const TECHNISCHE_STOERUNG = "technische_stoerung";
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

interface Abweisungsgrund {
  kennzahl: string;
  log: string;
}

const ABWEISUNG_GRUND = Object.freeze({
  MINUTEN: { kennzahl: "minutes", log: "kostendecke" },
  GLEICHZEITIG: { kennzahl: "gleichzeitig_eingehend", log: "gleichzeitig_eingehend" },
});

function sendNichtErreichbarAnsage(
  { res, provider, locale, to, grund }: { res: Antwort; provider: string; locale: Sprachtexte; to: string; grund: Abweisungsgrund },
  { render }: VoiceDeps,
): void {
  console.log(`${INBOUND_LOG_PREFIX} ${grund.log} to=${e164Endung(to)}`);
  zaehleAnrufAbgelehnt(grund.kennzahl);
  const ansage = sayD(locale.budgetExhaustedHangup, locale.voiceProfile);
  res.type("text/xml").send(render([ansage, hangupD()], provider));
}

async function liesRestminuten(tenantId: string, { store, config }: VoiceDeps): Promise<number> {
  const sperre = await store.mandantSperreGelesen(tenantId);
  if (sperre.aboZustand() !== KUNDENZUSTAND.AKTIV) return 0;
  return liesRestminutenOderFehler({ store, minutenJeTarif: config.billing.minutenJeTarif, tenantId, jetztMs: jetztMs() });
}

async function eingehendeHoechstdauerS(tenantId: string, deps: VoiceDeps): Promise<number> {
  if (tenantId === BOOTSTRAP_TENANT_ID) return ELEVENLABS_HOECHSTDAUER_S;
  return (await liesRestminuten(tenantId, deps)) * SEKUNDEN_JE_MINUTE;
}

async function istBestaetigungsanruf({ tenantId, from }: { tenantId: string; from: unknown }, { bereiche }: VoiceDeps): Promise<boolean> {
  try {
    return await bereiche.konto.handyAnruferMerken(tenantId, gemerkterAnrufer(from));
  } catch (fehler) {
    console.error(`${INBOUND_LOG_PREFIX} bestaetigungsanruf nicht pruefbar tenant=${tenantId}: ${fehlerText(fehler)}`);
    return false;
  }
}

type Nachgeschlagen =
  | { art: "unbekannte Nummer" }
  | { art: "Bestaetigungsanruf" }
  | { art: "Gespraech"; numberRecord: NummernBeleg; maxDurationS: number };

async function schlageNach({ to, from }: { to: string; from: unknown }, deps: VoiceDeps): Promise<Nachgeschlagen> {
  const numberRecord = await deps.bereiche.anrufe.numberRecordByE164(to);
  if (!numberRecord) return { art: "unbekannte Nummer" };
  const { tenantId } = numberRecord;
  if (await istBestaetigungsanruf({ tenantId, from }, deps)) return { art: "Bestaetigungsanruf" };
  return { art: "Gespraech", numberRecord, maxDurationS: await eingehendeHoechstdauerS(tenantId, deps) };
}

async function technischeStoerung(
  { to, provider, call, eingangMs }: { to: string; provider: string; call?: Anruf | undefined; eingangMs?: number | undefined },
  { directiveSynth, render }: VoiceDeps,
) {
  console.log(`${INBOUND_LOG_PREFIX} ${TECHNISCHE_STOERUNG} to=${e164Endung(to)}`);
  zaehleAnrufAbgelehnt(TECHNISCHE_STOERUNG);
  const locale = kundentext(call?.language, (paket) => paket);
  const errorDirectives = [sayD(locale.turnErrorSpeech, locale.voiceProfile), hangupD()];
  const outDirectives = call
    ? await directiveSynth.synthesizeDirectiveAudio(call, errorDirectives, eingangMs)
    : errorDirectives;
  return { status: HTTP_OK, contentType: "text/xml", body: render(outDirectives, provider) };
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
    imHintergrund(
      () => lifecycle.reattachActiveCall(callId),
      () => undefined,
    );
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
  try {
    await vermerkeElGescheitert({ call, nowMs }, deps);
  } finally {
    await beendeAnruf(call, { ende: { endstatus: "failed", fehlergrund: INBOUND_EL_GRUND.EL_UEBERGABE_GESCHEITERT } }, deps);
  }
}

async function legeGescheitertAuf({ res, call, nowMs }: Antwortfall, deps: VoiceDeps): Promise<void> {
  await beendeElGescheitert({ call, nowMs }, deps);
  sendAuflegen({ res, call }, deps);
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

const leseCallUngebundenBestEffort = async (store: Speicher, callId: string, logPrefix: string): Promise<AnrufOderLeer> =>
  (await lesenMitFehler((id: string) => leseCallUngebunden(store, id), callId, logPrefix)).call;

const statusCallFinden = (req: Aufruf, store: Speicher): Promise<{ call?: AnrufOderLeer; fehler?: true }> | { call: Anruf; fehler?: true } => {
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

function einmalAntworten(res: Antwort): MeldeErledigt {
  return (erledigt) => {
    if (res.headersSent) return;
    if (erledigt) res.sendStatus(HTTP_OK);
    else res.status(HTTP_SERVICE_UNAVAILABLE).end();
  };
}

async function bestaetigeEnde(leitung: string | undefined, antworte: MeldeErledigt, auflegen: LeitungAuflegen | undefined): Promise<MeldeErledigt> {
  try {
    if (leitung) await auflegen?.bestaetige(leitung);
    return antworte;
  } catch (fehler) {
    console.error(`[auflegen] Bestaetigung fehlgeschlagen leitung=${String(leitung)}: ${fehlerText(fehler)}`);
    return () => {
      antworte(false);
    };
  }
}

type GelesenerAnruf = Awaited<ReturnType<typeof lesenMitFehler>>;

async function beantworteKostenmeldung(
  req: Aufruf,
  { meldung, gelesen: { call, fehler: unlesbar }, antworte }: { meldung: Kostenmeldung; gelesen: GelesenerAnruf; antworte: MeldeErledigt },
): Promise<void> {
  if (unlesbar) {
    antworte(false);
    return;
  }
  if (!call) {
    const gesucht = { callId: queryText(req.query.callId), CallSid: VOICE_KOERPER.parse(req.body).CallSid };
    console.warn(TELNYX_KOSTEN_LOG_PREFIX, "Anruf unbekannt", JSON.stringify(gesucht));
    antworte(true);
    return;
  }
  try {
    await telnyxKostenErfassen({ tenantId: call.tenantId, callId: call.id, meldung });
  } catch (fehler) {
    console.error(TELNYX_KOSTEN_LOG_PREFIX, `ablegen fehlgeschlagen call=${call.id}: ${fehlerText(fehler)}`);
    antworte(false);
    return;
  }
  antworte(true);
}

async function leseCallZurLeitung(store: Speicher, leitung: string): Promise<Anruf> {
  const { callId } = await store.anrufstartMarker.ordneLeitungZu({ leitung });
  const call = callId ? await leseCall(store, callId) : null;
  if (!call) throw new Error(`Noch kein Anruf zur Leitung ${leitung}`);
  return call;
}

async function beantworteLeitungsmeldung(deps: VoiceDeps, meldung: Leitungsmeldung, antworte: MeldeErledigt): Promise<void> {
  const { store, auflegen, config } = deps;
  try {
    if (!auflegen) throw new Error("Das Auflegen ist nicht verdrahtet (deps.auflegen fehlt)");
    const elevenLabsWaehltNeue = config.voice.elevenLabsOutbound?.weg === OUTBOUND_WEG.ELEVENLABS;
    const wege = { ...deps, auflegen, elevenLabsWaehlt: elevenLabsWaehltNeue, leseCall: (id: string) => leseCall(store, id) };
    const { callId, folge } = await verarbeiteLeitungsmeldung(wege, meldung);
    console.log(VORSPANN_LOG_PREFIX, "Leitung gemeldet", JSON.stringify({ callId, ereignis: meldung.ereignis, folge }));
  } catch (fehler) {
    console.error(VORSPANN_LOG_PREFIX, `Leitungsmeldung nicht verarbeitet leitung=${String(meldung.callControlId)}:`, fehlerText(fehler));
    antworte(false);
    return;
  }
  antworte(true);
}

async function antworteAufVorspannEreignis(
  req: Aufruf,
  res: Antwort,
  { store, config, webhookEvents, vorspannAblauf, auflegen }: VoiceDeps,
): Promise<void> {
  const antworte = einmalAntworten(res);
  const ereignisse = webhookEvents(DEFAULT_PROVIDER);
  const gelesen = await leseCallMitFehler(store, queryText(req.query.callId), VORSPANN_LOG_PREFIX);
  const meldung = ereignisse.parseKostenmeldung(req.body);
  if (meldung) {
    await beantworteKostenmeldung(req, { meldung, gelesen, antworte });
    return;
  }
  const ereignis = { ...ereignisse.parseCallControlEvent(req.body), wiedergabeStatus: ereignisse.parseWiedergabeStatus(req.body) };
  const beendeteLeitung = ereignis.ereignis === CALL_CONTROL_EREIGNIS.AUFGELEGT ? ereignis.callControlId : undefined;
  const { call, fehler: unlesbar } = gelesen;
  if (!call) {
    antworte(!unlesbar);
    return;
  }
  try {
    const meldeErledigt = await bestaetigeEnde(beendeteLeitung, antworte, auflegen);
    await vorspannAblauf.behandle({ call, ereignis, anElAdresse: req.query.bein === EL_BEIN_ABFRAGE.bein, zugang: elZugangVon(config), meldeErledigt, endeUm: endeUmAus(call, ereignis.gemeldetUm) });
    if (!res.headersSent) meldeErledigt(!beendeteLeitung || (await leseCall(store, call.id))?.status !== ANRUF_AKTIV);
  } catch (fehler) {
    antworte(false);
    console.error(VORSPANN_LOG_PREFIX, fehlerText(fehler));
    return;
  }
  console.log(VORSPANN_LOG_PREFIX, "verarbeitet", JSON.stringify({ callId: call.id, ereignis: ereignis.ereignis }));
}

async function antworteAufTelnyxMeldung(req: Aufruf, res: Antwort, deps: VoiceDeps): Promise<void> {
  if (!anfrageGeprueft(req, res, VORSPANN_KOERPER)) return;
  const { config, webhookEvents } = deps;
  const { parseCallControlEvent, parseKostenmeldung } = webhookEvents(DEFAULT_PROVIDER);
  const meldung = parseCallControlEvent(req.body);
  const kosten = parseKostenmeldung(req.body);
  const leitung = meldung.callControlId;
  const eigene = config.telephony.telnyxSipTrunkConnectionId;
  const ohneAnrufkennung = queryText(req.query.callId) === "";
  if (ohneAnrufkennung && kosten && leitung && kostenVonEigenerVerbindung(meldung, eigene)) {
    const gelesen = await lesenMitFehler(() => leseCallZurLeitung(deps.store, leitung), "", TELNYX_KOSTEN_LOG_PREFIX);
    await beantworteKostenmeldung(req, { meldung: kosten, gelesen, antworte: einmalAntworten(res) });
  } else if (ohneAnrufkennung && !kosten && kommtVonEigenerVerbindung(meldung, eigene)) await beantworteLeitungsmeldung(deps, meldung, einmalAntworten(res));
  else await antworteAufVorspannEreignis(req, res, deps);
}

async function erzeugeInboundCall({ leg, maxDurationS, weg }: { leg: InboundLeg; maxDurationS: number; weg: string }, deps: VoiceDeps): Promise<Anruf | null> {
  const callerIsOwner = calleeIsOwner({ to: normNum(leg.from), ownNumber: await deps.store.tenantPrivateNumber(leg.tenantId) });
  const call = await deps.store.beanspruecheEingehend({ felder: { ...leg, maxDurationS, callerIsOwner }, tenantId: leg.tenantId, weg });
  if (call) zaehleAnrufGestartet("inbound");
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
  inboundBridges: Bruecken;
  vorspannAblauf: VorspannAblauf;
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
  imHintergrund(
    async () => {
      const abgehoben = await store.markAnswered(call.id);
      frist(abgehobenAtVon(abgehoben) ?? jetztIso());
    },
    (fehler) => {
      console.error(ABHEBEN_LOG_PREFIX, call.id, fehlerText(fehler));
      frist(jetztIso());
    },
  );
}

async function nimmEingehendAn(req: Aufruf, res: Antwort, deps: EingangDeps): Promise<void> {
  const { bereiche, config, audit, render, providerFromHeaders } = deps;
  const provider = providerFromHeaders(req.headers) ?? DEFAULT_PROVIDER;
  const nachschlagenBis = nachschlagenBisMs(res.locals.eingangMs ?? jetztMs());
  let to = "";
  let call: Anruf | undefined;
  try {
    const body = VOICE_KOERPER.parse(req.body);
    to = normNum(body.To);
    const nachgeschlagen = await bisZeitpunkt(nachschlagenBis, () => schlageNach({ to, from: body.From }, deps));
    if (nachgeschlagen.art === "unbekannte Nummer") {
      audit("inbound_unrouted", req, `to=${to || "-"}`);
      const unbekannt = kundentext(RUECKFALL_SPRACHE, (paket) => paket);
      res.type("text/xml").send(render([sayD(unbekannt.nummerNichtErreichbar, unbekannt.voiceProfile), hangupD()], provider));
      return;
    }
    if (nachgeschlagen.art === "Bestaetigungsanruf") {
      res.type("text/xml").send(render([rejectD()], provider));
      return;
    }
    const { numberRecord, maxDurationS } = nachgeschlagen;
    const { tenantId } = numberRecord;
    const language = RUECKFALL_SPRACHE;
    const locale = kundentext(language, (paket) => paket);

    if (maxDurationS <= 0) {
      sendNichtErreichbarAnsage({ res, provider, locale, to, grund: ABWEISUNG_GRUND.MINUTEN }, deps);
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
    const angelegt = await erzeugeInboundCall({ leg: inboundLeg, maxDurationS, weg: pfad.weg }, deps);
    if (!angelegt) {
      sendNichtErreichbarAnsage({ res, provider, locale, to, grund: ABWEISUNG_GRUND.GLEICHZEITIG }, deps);
      return;
    }
    call = angelegt;
    await bereiche.einstellungen.recordCostProfile(angelegt.id, pfad.kostenprofil);
    armiereAbAbheben({ call: angelegt, sid: body.CallSid }, deps);
    await pfad.antworte({ res, call: angelegt, locale }, deps);
  } catch (err) {
    console.error("[incoming]", fehlerText(err));
    const { status, contentType, body } = await technischeStoerung({ to, provider, call, eingangMs: res.locals.eingangMs }, deps);
    res.status(status).type(contentType).send(body);
  }
}

async function statusAnruf(req: Aufruf, gefunden: AnrufOderLeer, { store, lifecycle }: VoiceDeps): Promise<Wiederanbindung> {
  const callId = wiederanbindungsKennung(req, gefunden);
  if (gefunden && !brauchtWiederanbindung(store, gefunden)) return { call: gefunden };
  if (!callId) return { call: null };
  return wiederanbinden({ store, lifecycle: statusLifecycleFuer(lifecycle) }, gefunden, callId);
}

const ENDSTATUS = Object.freeze(["completed", "busy", "no-answer", "failed", "canceled"]);

function meldetEnde(req: Aufruf, { parseSpeakOutcome, parseLifecycleEvent }: Ereignisse): boolean {
  const hatKennung = queryText(req.query.callId) !== "" || Boolean(VOICE_KOERPER.parse(req.body).CallSid);
  return hatKennung && parseSpeakOutcome(req.body).outcome === SPEAK_OUTCOME.NONE && ENDSTATUS.includes(parseLifecycleEvent(req.body).status);
}

async function beantworteStatus(req: Aufruf, res: Antwort, deps: VoiceDeps): Promise<void> {
  if (!anfrageGeprueft(req, res, STATUS_KOERPER)) return;
  const antworte = einmalAntworten(res);
  const ereignisse = deps.webhookEvents(DEFAULT_PROVIDER);
  const meldung = ereignisse.parseKostenmeldung(req.body);
  if (meldung) {
    await beantworteKostenmeldung(req, { meldung, gelesen: await statusCallFinden(req, deps.store), antworte });
    return;
  }
  const endet = meldetEnde(req, ereignisse);
  if (!endet) antworte(true);
  try {
    await verarbeiteStatus(req, { endet, antworte }, deps);
  } catch (fehler) {
    antworte(false);
    throw fehler;
  }
}

function meldeSprechfehler(speak: { outcome: string; reason: unknown }, { id: callId, provider }: Anruf): void {
  if (speak.outcome === SPEAK_OUTCOME.FAILED) console.error("[voice/speak]", JSON.stringify({ callId, provider, outcome: speak.outcome, reason: speak.reason }));
}

async function verarbeiteStatus(req: Aufruf, { endet, antworte }: { endet: boolean; antworte: MeldeErledigt }, deps: VoiceDeps): Promise<void> {
  const { store, webhookEvents, auflegen } = deps;
  const { call: gefunden, fehler: unlesbar } = await statusCallFinden(req, store);
  if (endet && unlesbar) {
    antworte(false);
    return;
  }
  const meldeErledigt = await bestaetigeEnde(endet ? VOICE_KOERPER.parse(req.body).CallSid : undefined, antworte, auflegen);
  const { call, fehlgeschlagen } = await statusAnruf(req, gefunden, deps);
  if (!call) {
    meldeErledigt(!fehlgeschlagen);
    return;
  }
  const provider = call.provider || DEFAULT_PROVIDER;
  const ereignisse = webhookEvents(provider);

  const speak = ereignisse.parseSpeakOutcome(req.body);
  if (speak.outcome !== SPEAK_OUTCOME.NONE) {
    meldeSprechfehler(speak, { ...call, provider });
    return;
  }

  const { status, diagnostics, gemeldetUm } = ereignisse.parseLifecycleEvent(req.body);
  console.log(
    "[voice/status]",
    JSON.stringify({ callId: call.id, status, provider, diagnostics }),
  );
  if (!endet) return;
  await beendeNachLeitungsende(call, { endeUm: endeUmAus(call, gemeldetUm), status, diagnostics, meldeErledigt }, deps);
  meldeErledigt(true);
}

function endeAusStatus({ status = "completed", diagnostics }: Pick<GemeldetesEnde, "status" | "diagnostics">) {
  return {
    endstatus: status === "completed" ? ("completed" as const) : ("failed" as const),
    fehlergrund: callFailureReason({ status, diagnostics }),
  };
}

type GemeldetesEnde = Pick<Leitungsende, "status" | "endeUm"> & { diagnostics?: Diagnose; meldeErledigt?: MeldeErledigt };

async function beendeNachLeitungsende(call: Anruf, { endeUm, meldeErledigt, ...gemeldet }: GemeldetesEnde, deps: VoiceDeps): Promise<void> {
  const gebunden = bridgeStateOf(call) === BRIDGE_STATE.GEBUNDEN;
  if (gebunden && call.status !== ANRUF_AKTIV) return;
  await beendeAnruf(call, { ende: { ...endeAusStatus(gebunden ? { status: "completed" } : gemeldet), zeitpunkt: endeUm, meldeErledigt } }, deps);
}

function baueVoiceDeps({ store, config, voiceRender, directiveSynth, lifecycle, webhookEvents, inboundBridges, vorspannAblauf, auflegen, finishCall, terminateAndBillCall, billThunk }: VoiceRoutenParameter): VoiceDeps {
  const { render } = voiceRender;
  const sendVoiceXml: SendeXml = async (res, call, directives) => {
    const audio = await directiveSynth.synthesizeDirectiveAudio(call, directives, res.locals.eingangMs);
    res.type("text/xml").send(render(audio, call.provider));
  };
  return {
    store, bereiche: speicherBereiche(store), config, lifecycle, webhookEvents, inboundBridges, directiveSynth,
    render, sendVoiceXml, vorspannAblauf, auflegen, finishCall, terminateAndBillCall, billThunk,
  };
}

export function makeVoiceRoutes(parameter: VoiceRoutenParameter): Router {
  const { store, config, audit, ttsStore, providerFromHeaders, auflegen } = parameter;
  const voiceDeps = baueVoiceDeps(parameter);
  const eingangDeps: EingangDeps = { ...voiceDeps, audit, providerFromHeaders };

  auflegen?.beiLeitungsende(async (leitungsende) => {
    const { leitung, weg, callId, status } = leitungsende;
    const call = await store.leseCall?.(callId);
    if (call?.status !== ANRUF_AKTIV) return;
    if (elevenLabsWaehlt(call)) return beendeNachAuflegen(call, { callControlId: leitung, gemeldetUm: leitungsende.endeUm }, voiceDeps);
    const endeUm = endeUmAus(call, leitungsende.endeUm);
    if (weg === "texml") return beendeNachLeitungsende(call, { endeUm, status }, voiceDeps);
    await voiceDeps.vorspannAblauf.behandle({ call, ereignis: { ereignis: CALL_CONTROL_EREIGNIS.AUFGELEGT, callControlId: leitung }, zugang: elZugangVon(config), endeUm });
  });

  const router = Router();

  const idempotenz = makeWebhookIdempotenz({
    store,
    keepAliveXml: (call) => repeatDeliveryXml(call, voiceDeps),
    elPasswort: () => elZugangVon(config).password,
    stoerungsantwort: ({ headers = {}, body }) =>
      technischeStoerung({ to: normNum(VOICE_KOERPER.parse(body ?? {}).To), provider: providerFromHeaders(headers) ?? DEFAULT_PROVIDER }, voiceDeps),
    jetzt: () => jetztMs(),
    pause: (ms) => schlafe(ms),
  });

  router.get("/voice/tts/:token", (req: Request<{ token: string }>, res: Antwort, next: NextFunction): void => {
    liefereTts(ttsStore, req, res).catch(next);
  });

  router.use("/voice", makeSignaturPruefung(parameter));

  router.post("/voice/incoming", idempotenz.forIncoming, (req, res, next) => {
    imHintergrund(() => nimmEingehendAn(req, res, eingangDeps), next);
  });
  router.post(EL_RUECKFALL_PFAD, idempotenz.forElRueckfall, (req, res, next) => {
    imHintergrund(() => antworteAufElRueckfall(req, res, voiceDeps), next);
  });
  router.post(EL_BEIN_PFAD, idempotenz.forElBein, (req, res, next) => {
    imHintergrund(() => vermerkeElBein(req, res, voiceDeps), next);
  });
  router.post(VORSPANN_PFAD, idempotenz.forVorspann, (req, res, next) => {
    imHintergrund(() => antworteAufTelnyxMeldung(req, res, voiceDeps), next);
  });
  router.post("/voice/status", idempotenz.forStatus, (req, res, next) => {
    imHintergrund(() => beantworteStatus(req, res, voiceDeps), next);
  });

  return router;
}
