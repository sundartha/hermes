import { Router } from "express";
import {
  makeKeyedChainMutex,
  pruefeAbfrage,
  pruefeKoerper,
  fehlerText,
  istFristfehler,
  zaehleAnrufAbgelehnt,
  zaehleAnrufGestartet,
  anrufpauseGilt,
  jetztMs,
  messeWartezeit,
  WARTESTRECKE,
  schlafe,
  MS_PER_SECOND,
  internalOnly,
  antworteFehler,
  HTTP_BAD_GATEWAY,
  HTTP_BAD_REQUEST,
  HTTP_CONFLICT,
  HTTP_FORBIDDEN,
  HTTP_NOT_FOUND,
  HTTP_OK,
  HTTP_SERVER_ERROR,
  HTTP_SERVICE_UNAVAILABLE,
} from "../../utils/eingang.ts";
import type { Request, Response } from "express";
import { z } from "zod";
import {
  BOOTSTRAP_TENANT_ID,
  normNum,
  ELEVENLABS_HOECHSTDAUER_S,
  RECIPIENT_NAME_MAX_LENGTH,
  openingSentenceSchema,
  ANRUF_AKTIV,
  type GespeicherterAnruf,
  type Kundenkontext,
  CONSULT_ANSWER,
  CONSULT_ANSWER_MODE,
  resolveProfileFrom,
  NOT_PLACED,
  elevenLabsWaehlt,
  meldetAlsNichtGestartet,
  OUTBOUND_WEG,
  WARTEFRIST_REASON,
  startRejectionReason,
  type AnspruchAnfrage,
  type AnspruchErgebnis,
  type Leser,
  mapStatus,
  isConsultEventId,
} from "../../begriffe/eingang.ts";
import {
  eingabefehlerKoerper,
  validateAssistantContext,
  type Eingabefehler,
  RUECKFALL_SPRACHE,
  sprachangabeOf,
} from "../../i18n/eingang.ts";
import { consultAllowedFor } from "../../consult/gate.ts";
import { CONSULT_OPEN_MS } from "../../consult/in-call.ts";
import { CONSULT_EVENT, NO_EVENT } from "../../consult/delivery.ts";
import { newIdImZustand as newId } from "../../store/eingang.js";
import {
  ANBIETER,
  AUSGEHEND_JE_KUNDE,
  LEITUNGSPLATZ_ENTSCHEIDUNG,
  speicherBereiche,
} from "../../store/eingang.js";
import {
  leitungsplatzAblehnung,
  runOutboundGates,
  type KundeLesung,
} from "../outbound-gates.ts";
import { GatesBestanden, fuehreToreAus, type Ablehnung as TorAblehnung, type OffeneAblehnung, type Tor } from "../gates-bestanden.ts";
import { findDuplicateOutboundCall } from "../call-dedup.ts";
import { calleeIsOwner } from "../callee-is-owner.ts";
import { hoechstminuten, liesGespraechsgrenzeS } from "../../billing/eingang.ts";
import type { RestminutenSpeicher } from "../../billing/eingang.ts";
import type { MinutenJeTarif } from "../../config.ts";
import { beendeAnruf } from "../anruf-abschluss.ts";
import type { Abschlusswege, Endespeicher } from "../anruf-abschluss.ts";
import type { Anspruchsspeicher } from "../ende-anspruch.ts";
import { auflegenNachEnde } from "../call-termination.ts";
import type { LeitungAuflegen } from "../leitung-auflegen.ts";
import type { BeendeUndRechneAb, HangUp, billThunk } from "../call-termination.ts";
import {
  elevenlabsOutbound,
  nachlaufPolitikFuer,
  meldeVorspannBereit,
  meldeVorspannRueckfall,
  beginneAnrufstartMessung,
  ANRUFSTART_SPERR_TORE,
  makeAnrufstartAuftrag,
  type AnrufBeauftragung,
  ladeSprachdienste,
  metrics,
} from "../../elevenlabs/registry.ts";
import { KOSTENPROFIL_FUER_WEG, meldeOutboundWeg, outboundWegFuer } from "../outbound-weg.ts";
import { beginneVorlauf, type Vorlauf } from "../anruf-vorlauf.ts";
import { callMaxDurationMs } from "../call-duration.ts";
import { invalidLanguageBody } from "./_call-request.ts";


export type WaehleAnruf = (call: Anruf, bestanden: GatesBestanden, vorlauf?: Vorlauf) => Promise<Wahlausgang>;

type WegAufruf = Parameters<typeof outboundWegFuer>[0];

const torePruefen = runOutboundGates;
const vorabBriefing: (args: {
  objective: unknown;
  ownerNotes: unknown;
  constraints: unknown;
  to: string;
  tenantId: string | undefined;
  callId: string;
}) => Promise<{ context: AnrufKontext; mandate: unknown } | null> = async (args) => (await ladeSprachdienste()).fetchPrecallBriefing(args);
const KONSULT_OFFEN_MS: unknown = CONSULT_OPEN_MS;

type Anruf = Pick<
  GespeicherterAnruf,
  | "id"
  | "tenantId"
  | "from"
  | "to"
  | "goal"
  | "direction"
  | "status"
  | "answeredAt"
  | "startedAt"
  | "twilioSid"
  | "callControlId"
  | "elCallControlId"
  | "provider"
  | "elFallbackAt"
  | "elevenlabsConversationId"
  | "maxDurationS"
  | "costProfile"
  | "minutenfaktor"
> & { queued?: boolean };

type AnrufKern = Pick<GespeicherterAnruf, "id" | "tenantId">;

interface Ablehnung {
  status: number;
  body: Record<string, unknown>;
  audit?: { grund: string; event: string; detail: string } | null;
}

type Anspruch =
  | { denial: Ablehnung; call?: undefined; created?: false; wartet?: undefined }
  | { denial?: undefined; call: Anruf; created: boolean; wartet?: boolean };

interface Abbruch {
  grund?: string | null;
}

interface Wahlausgang {
  abbruch?: Abbruch;
}

interface Wartet {
  wartet: true;
  denial?: undefined;
  call?: undefined;
  created?: undefined;
}

interface Kontext {
  req: Request;
  to: string;
  objective: unknown;
  koerper: Koerper;
  callId: string;
  language: string;
  tenantId?: string | undefined;
  numberRecord?: unknown;
  context?: AnrufKontext | undefined;
  mandate?: unknown;
  fromNumber?: string | undefined;
  requestedBy?: string | undefined;
  outboundProvider?: string | undefined;
  minutenfaktor?: number | undefined;
  restminuten?: number | undefined;
  kunde?: KundeLesung | undefined;
}

interface AnrufKontext {
  summary?: unknown;
  key_facts?: unknown;
  recipient_relationship?: unknown;
  desired_outcome?: unknown;
  open_questions?: unknown;
}

interface Koerper {
  to?: unknown;
  goal?: unknown;
  objective?: unknown;
  language?: unknown;
  briefing?: unknown;
  constraints?: unknown;
  opening_sentence?: unknown;
  recipient_name?: string | null | undefined;
}

interface Konfiguration {
  billing: { minutenJeTarif: MinutenJeTarif };
  tenancy: { assistantContextEnabled: boolean };
  server: { publicUrl: string };
  voice: {
    elevenLabsInbound: WegAufruf["config"]["voice"]["elevenLabsInbound"];
    elevenLabsOutbound?: { weg?: string };
  };
  telephony: WegAufruf["config"]["telephony"];
  safety: { outboundFrozen: boolean };
}

interface Speicher extends Endespeicher, Partial<Anspruchsspeicher> {
  activeCallsForSql: (tenantId: string | undefined) => Promise<Anruf[]>;
  tenantSubscription: RestminutenSpeicher["tenantSubscription"];
  gebuchteSprachminuten: RestminutenSpeicher["gebuchteSprachminuten"];
  zusatzminuten: RestminutenSpeicher["zusatzminuten"];
  beanspruecheAnruf: (anfrage: AnspruchAnfrage<Anruf, Anspruch>) => Promise<AnspruchErgebnis<Anruf, Anspruch>>;
  rueckfrageGelesen: (callId: string, tenantId: string, nach: null) => Promise<{ status: string | null }>;
  leseCall?: (callId: string, nurUnter?: { mandant: string | undefined }) => Promise<Anruf | null | undefined>;
  getCall: (callId: string) => Anruf | null | undefined;
  recordCallControlId: (callId: string, callControlId: string) => Promise<unknown>;
  anrufpauseGelesen?: () => Promise<unknown>;
  anrufstartMarker: {
    vermerkeAuftrag: (auftrag: { callId: string; tenantId: string; von: string | null; an: string | null; inhaltVonIso: string; jetztIso: string }) => Promise<boolean>;
    nimmAusZuordnung: (callId: string) => Promise<void>;
  };
  numberRecordByE164: WegAufruf["store"]["numberRecordByE164"];
}

interface Bereiche {
  rueckfrage: {
    ackConsult: (callId: string, ereignis: { eventId: unknown }) => Promise<{ outcome: string }>;
    answerConsult: (
      callId: string,
      antwort: { eventId: unknown; facts: unknown[]; nowMs: number; openMs: unknown },
    ) => Promise<{ outcome: string; mergedFacts: number }>;
    emitConsult: (callId: string, fragen: unknown[]) => Promise<unknown>;
    noteConsultPoll: (callId: string) => Promise<unknown>;
    markConsultAskDelivered: (callId: string, eventId: string) => Promise<unknown>;
  };
  rueckfrageAbschluss: {
    zustellungSchreiben: (callId: string, tenantId: string | undefined, eventId: string) => Promise<unknown>;
  };
  mandant: { tenantContext: (tenantId: string | undefined) => Promise<Pick<Kundenkontext, "ownerName">> };
  einstellungen: {
    recordCostProfile: (callId: string, profil: string) => Promise<unknown>;
    resolveProfile: (tenantId: string | undefined) => Promise<unknown>;
  };
}

interface Leitungsplaetze {
  pruefenAusgehend: (anfrage: PlatzAnfrage) => Promise<string>;
  belegenAusgehend: (anfrage: PlatzAnfrage & { callId: string }) => Promise<{ entscheidung: string }>;
}

interface PlatzAnfrage {
  tenantId: string | undefined;
  weg: string;
  hoechstzahlKunde: number;
}

interface Vorspann {
  rueckfall?: string | null;
  callControlId?: string;
}

type AuftragsVerbindung = Omit<
  Parameters<typeof makeAnrufstartAuftrag<Anruf>>[0],
  "store" | "anbieterGespraeche" | "haltAnrufStartFest" | "beendeStartUnklar" | "mandantenToken" | "wartefristMs"
>;

interface Anrufstart {
  einreihen?: (callId: string) => Promise<boolean>;
  macheAuftrag?: ((verbindung: AuftragsVerbindung) => unknown) | null;
  verdrahtung?: { setzeHandler: (handler: unknown) => unknown } | null;
  uhr?: { jetztMs: () => number; warte: (ms: number) => Promise<void> };
  abschaltend?: (() => boolean) | undefined;
}

interface Abhaengigkeiten {
  store: Speicher;
  leitungsplaetze: Leitungsplaetze;
  config: Konfiguration;
  audit: Protokoll;
  outboundGates: readonly Tor<Kontext, OffeneAblehnung>[];
  callQuotaDenial?: (ctx: Kontext, leser: Leser<Anruf>) => Promise<Ablehnung | null | undefined>;
  voiceControl: (provider: string | undefined) => VoiceControl;
  auflegen: LeitungAuflegen;
  erzeugeVorspann?: (call: Anruf) => Promise<Vorspann>;
  vorspannAblauf: {
    pruefe: (anfrage: { call: Anruf }) => Promise<{ grund?: string | null }>;
    waehle: (anfrage: { call: Anruf; vorspann: Vorspann }) => Promise<{ callControlId: string; gewaehltUm: string }>;
  };
  anrufBeauftragung?: AnrufBeauftragung<Anruf> | undefined;
  terminateAndBillCall: BeendeUndRechneAb;
  hangUpAction: (auflegen: LeitungAuflegen, call: Anruf, sid: string | null | undefined) => (() => Promise<unknown>) | null;
  elevenLabsHangUpAction?: (endActiveCall: (callId: string) => Promise<unknown>, call: Anruf) => (() => Promise<unknown>) | null;
  endActiveCall: (callId: string) => Promise<unknown>;
  billThunk: typeof billThunk;
  finishCall: Parameters<typeof billThunk>[0];
  arm: {
    armMaxDurationTimer: (call: Anruf, sid: string | null | undefined) => unknown;
  };
  anrufstart?: Anrufstart;
  tenant: {
    requestTenant: (req: Request) => string;
    requireTenant: (req: Request, res: Response) => string | null | undefined;
    tenantOwnsCall: (call: AnrufKern, tenantId: string | undefined) => boolean;
  };
  consultDelivery: {
    waitForEvent: (anfrage: {
      callId: string;
      tenantId: string;
      afterEventId: string | null;
      signal: null;
    }) => Promise<{ event: string; eventId?: string }>;
  };
  internalIdentity: (req: Request) => string | null | undefined;
  OWNER_ID: string;
}

interface VoiceControl {
  originateCall: (anfrage: object) => Promise<{ sid: string }>;
  endCall: (providerCallSid: string) => Promise<unknown>;
  endCallViaCallControl: (callControlId: string) => Promise<unknown>;
}

type Protokoll = (aktion: string, req: Request, detail: string) => unknown;
function contextReceivedMeta(context: AnrufKontext | null | undefined, config: Konfiguration) {
  return {
    active: config.tenancy.assistantContextEnabled,
    summary: !!context?.summary,
    key_facts_count: Array.isArray(context?.key_facts) ? context.key_facts.length : 0,
    recipient_relationship: !!context?.recipient_relationship,
    desired_outcome: !!context?.desired_outcome,
  };
}

async function anrufVonAndererInstanz(store: Speicher, callId: string, tenantId: string | undefined) {
  if (!tenantId) return null;
  const { status } = await store.rueckfrageGelesen(callId, tenantId, null);
  return status === null ? null : { id: callId, tenantId };
}

const leseAnruf = (store: Speicher, callId: string) => (store.leseCall ? store.leseCall(callId) : store.getCall(callId));

const leseAnrufDesKunden = (store: Speicher, callId: string, mandant: string | undefined) =>
  store.leseCall ? store.leseCall(callId, { mandant }) : store.getCall(callId);

function providerStatusOf(err: unknown): number | string | undefined {
  const status: unknown = Reflect.get(Object(err), "providerStatus");
  return typeof status === "number" || typeof status === "string" ? status : undefined;
}

function startgrundOf(err: unknown): string {
  const startgrund: unknown = Reflect.get(Object(err), "startgrund");
  return typeof startgrund === "string" ? startgrund : startRejectionReason(providerStatusOf(err));
}

const nachrichtOf = (fehler: unknown): unknown => Reflect.get(Object(fehler), "message");

function beschreibungOf(fehler: unknown): unknown {
  const nachricht = nachrichtOf(fehler);
  if (nachricht) return nachricht;
  return String(fehler);
}

const CONSULT_ABFRAGE = z.object({ after: z.string().nullable().catch(null) });
const GEGENSTELLE_TEXT = z.string().trim().max(RECIPIENT_NAME_MAX_LENGTH);
const GEGENSTELLE_NAME = GEGENSTELLE_TEXT.transform((name) => name || null)
  .nullish()
  .catch(null);
const ANRUF_KOERPER = z.object({ recipient_name: GEGENSTELLE_NAME }).passthrough().catch({});
const OPENING_SENTENCE_KOERPER = z.object({ opening_sentence: openingSentenceSchema() });
const OPENING_SENTENCE_MELDUNG = "invalid_opening_sentence";
const PFAD_KENNUNG_MAX = 128;
const PFAD_KENNUNG = z.object({ id: z.string().max(PFAD_KENNUNG_MAX) });
function pfadKennung(res: Response, params: unknown): string | undefined {
  const geprueft: unknown = pruefeKoerper(res, { schema: PFAD_KENNUNG }, params);
  if (geprueft === undefined) return undefined;
  return PFAD_KENNUNG.parse(geprueft).id;
}
const CONSULT_ANTWORT_KOERPER = z
  .object({ event_id: z.unknown(), answers: z.unknown(), status: z.unknown() })
  .catch({});

function elevenLabsCallNotWired(): never {
  throw new Error(
    "Der Anrufstart ist nicht verdrahtet (deps.erzeugeVorspann fehlt)",
  );
}

const GRUND_WARTESCHLANGE = "warteschlange";
const GRUND_TOR_FEHLER = "tor-fehler";
const GRUND_AUFTRAG_FEHLER = "auftrag-nicht-vorbereitet";
const GRUND_MINUTEN_AUFGEBRAUCHT = "minuten_aufgebraucht";

function anrufstartNichtVerdrahtet(): never {
  throw new Error("Der Anrufstart-Auftrag ist nicht verdrahtet (deps.anrufstart fehlt)");
}

const ANRUFSTART_UNVERDRAHTET: Required<Omit<Anrufstart, "abschaltend">> = Object.freeze({
  einreihen: anrufstartNichtVerdrahtet,
  macheAuftrag: null,
  verdrahtung: null,
  uhr: Object.freeze({ jetztMs, warte: schlafe }),
});

function callQuotaDenialNotWired(): never {
  throw new Error(
    "callQuotaDenial ist nicht verdrahtet (deps.callQuotaDenial fehlt) - Quoten-Pruefung im Claim-Lock kann nicht laufen",
  );
}

function elevenLabsHangUpActionNotWired(_endActiveCall: unknown, call: Anruf): null {
  console.error(
    `[cancel] elevenLabsHangUpAction ist nicht verdrahtet (deps fehlt, call=${call.id})`,
  );
  return null;
}

function invalidConsultAnswerStatus(status: unknown): string | null {
  if (status === undefined) return null;
  if (status === CONSULT_ANSWER_MODE.WORKING || status === CONSULT_ANSWER_MODE.FINAL) return null;
  return "invalid_status";
}

interface KonsultAnfrage {
  bereiche: Bereiche;
  audit: Protokoll;
  req: Request;
  res: Response;
  call: Anruf;
  eventId: unknown;
}

async function ackWorkingConsult({ bereiche, audit, req, res, call, eventId }: KonsultAnfrage) {
  const { outcome } = await bereiche.rueckfrage.ackConsult(call.id, { eventId });
  audit("consult_acked", req, `call=${call.id} event=${String(eventId)} ergebnis=${outcome}`);
  if (outcome !== CONSULT_ANSWER.ACCEPTED) return antworteFehler(res, HTTP_CONFLICT, outcome);
  return res.json({ accepted: true, merged_facts: 0 });
}

async function answerConsultFinal({ bereiche, audit, req, res, call, eventId, answers }: KonsultAnfrage & { answers: unknown }) {
  const validated: { value: AnrufKontext | null } | { error: Eingabefehler } = validateAssistantContext({ key_facts: answers });
  if ("error" in validated) return res.status(HTTP_BAD_REQUEST).json(eingabefehlerKoerper(validated.error));
  const fakten = validated.value?.key_facts;
  if (!Array.isArray(fakten) || !fakten.length)
    return res.status(HTTP_BAD_REQUEST).json({ error: "answers_required" });
  const { outcome, mergedFacts } = await bereiche.rueckfrage.answerConsult(call.id, {
    eventId,
    facts: fakten,
    nowMs: jetztMs(),
    openMs: KONSULT_OFFEN_MS,
  });
  audit(
    "consult_answered",
    req,
    `call=${call.id} event=${String(eventId)} ergebnis=${outcome} fakten=${String(mergedFacts)}`,
  );
  if (outcome !== CONSULT_ANSWER.ACCEPTED) return antworteFehler(res, HTTP_CONFLICT, outcome);
  return res.json({ accepted: true, merged_facts: mergedFacts });
}

function denialDimensions({ grund, country, language }: { grund: string; country: string | null; language: string | undefined }) {
  return { grund, country, language };
}

function beobachteAblehnung({ audit, denial, req, country, language }: { audit: Protokoll; denial: Ablehnung; req: Request; country: string | null; language: string | undefined }) {
  if (!denial.audit) return;
  zaehleAnrufAbgelehnt(denial.audit.grund);
  try {
    audit(denial.audit.event, req, denial.audit.detail);
    metrics.logCallDenied(denialDimensions({ grund: denial.audit.grund, country, language }));
  } catch (fehler) {
    console.error("[place_call] Ablehnung nicht protokollierbar:", nachrichtOf(fehler));
  }
}

function denialResponseBody(denial: Ablehnung) {
  return denial.audit ? { ...denial.body, reason: denial.audit.grund } : denial.body;
}

const vorWahlAbgebrochenBody = (callId: string) => ({
  error: "call_aborted_before_dial",
  callId,
});

const CLAIM_ERROR_MESSAGE = "call_not_created";

const platzAnfrage = ({ tenantId }: { tenantId?: string | undefined }) => ({
  tenantId,
  weg: ANBIETER.ELEVENLABS,
  hoechstzahlKunde: AUSGEHEND_JE_KUNDE,
});

async function vorabAblehnung({ store, leitungsplaetze, ctx }: { store: Speicher; leitungsplaetze: Leitungsplaetze; ctx: Kontext }): Promise<Anspruch | Wartet | null> {
  const laeuftSchon = findDuplicateOutboundCall(await store.activeCallsForSql(ctx.tenantId), {
    to: ctx.to,
    nowMs: jetztMs(),
  });
  if (laeuftSchon) return null;
  const entscheidung = await leitungsplaetze.pruefenAusgehend(platzAnfrage(ctx));
  if (entscheidung === LEITUNGSPLATZ_ENTSCHEIDUNG.FREI) return null;
  if (entscheidung === LEITUNGSPLATZ_ENTSCHEIDUNG.ANBIETER_VOLL) return { wartet: true };
  return { denial: leitungsplatzAblehnung({ ctx, entscheidung }) };
}

async function claimCallRecord({
  store,
  ctx,
  felder,
  nowMs,
  callQuotaDenial,
  wartet,
  vorlauf,
  stoppeSperre,
}: {
  store: Speicher;
  ctx: Kontext;
  felder: { id: string };
  nowMs: number;
  callQuotaDenial: (ctx: Kontext, leser: Leser<Anruf>) => Promise<Ablehnung | null | undefined>;
  wartet: boolean;
  vorlauf: Vorlauf;
  stoppeSperre: () => void;
}): Promise<Anspruch> {
  const pruefe = async (leser: Leser<Anruf>): Promise<Anspruch | null> => {
    const laufender = findDuplicateOutboundCall(await leser.aktiveAnrufe(), { to: ctx.to, nowMs });
    if (laufender) return { call: laufender, created: false };
    const denial = await callQuotaDenial(ctx, leser);
    return denial ? { denial, created: false } : null;
  };
  const ergebnis = await store.beanspruecheAnruf({
    felder,
    tenantId: String(ctx.tenantId),
    platz: { ...platzAnfrage(ctx), tenantId: String(ctx.tenantId) },
    wartet,
    pruefe,
    messung: { stoppeSperre, teil: vorlauf.teil },
  });
  if ("vorab" in ergebnis) return ergebnis.vorab;
  if ("abgelehnt" in ergebnis)
    return { denial: leitungsplatzAblehnung({ ctx, entscheidung: ergebnis.abgelehnt }), created: false };
  zaehleAnrufGestartet("outbound");
  return { call: ergebnis.call, created: true, wartet: ergebnis.wartet };
}

function placeCallResponseBody({ call, ctx, config, deduplicated }: { call: Anruf; ctx: Kontext; config: Konfiguration; deduplicated: boolean }) {
  return {
    ok: true,
    callId: call.id,
    twilioSid: call.twilioSid,
    startedAt: call.startedAt,
    status: deduplicated ? mapStatus(call) : "dialing",
    to: call.to,
    objective: call.goal,
    deduplicated,
    context_received: contextReceivedMeta(ctx.context, config),
    minutenfaktor: call.minutenfaktor,
    hoechstminuten: hoechstminuten({
      gespeichertS: call.maxDurationS,
      betreiber: call.tenantId === BOOTSTRAP_TENANT_ID,
      restminuten: ctx.restminuten ?? 0,
      minutenfaktor: call.minutenfaktor,
    }),
  };
}

function antwortOhneNeuenAnruf({ claim, ctx, req, audit, config }: { claim: Anspruch; ctx: Kontext; req: Request; audit: Protokoll; config: Konfiguration }) {
  if (claim.denial) {
    beobachteAblehnung({ audit, denial: claim.denial, req, country: ctx.kunde?.country ?? null, language: ctx.language });
    return { status: claim.denial.status, body: denialResponseBody(claim.denial) };
  }
  const { call } = claim;
  audit("place_call_dedup", req, `to=${ctx.to} call=${call.id} tenant=${String(ctx.tenantId)}`);
  return {
    status: HTTP_OK,
    body: placeCallResponseBody({ call, ctx, config, deduplicated: true }),
  };
}

interface AntwortOhneAnruf {
  claim: Anspruch;
  ctx: Kontext;
  req: Request;
  res: Response;
  audit: Protokoll;
  config: Konfiguration;
}

function antwortOhneAnruf({ claim, ctx, req, res, audit, config }: AntwortOhneAnruf) {
  const antwort = antwortOhneNeuenAnruf({ claim, ctx, req, audit, config });
  return res.status(antwort.status).json(antwort.body);
}

function meldeAnlegenFehler(ctx: Kontext, fehler: unknown) {
  console.error(`[place_call] Anlegen fehlgeschlagen tenant=${String(ctx.tenantId)}:`, nachrichtOf(fehler));
}

type AbschlussWege = Abschlusswege<Abhaengigkeiten["finishCall"], Speicher>;

type Ersetzbar = "anrufstart" | "callQuotaDenial" | "erzeugeVorspann" | "elevenLabsHangUpAction";

interface Werk extends Omit<Abhaengigkeiten, Ersetzbar> {
  callQuotaDenial: NonNullable<Abhaengigkeiten["callQuotaDenial"]>;
  erzeugeVorspann: NonNullable<Abhaengigkeiten["erzeugeVorspann"]>;
  elevenLabsHangUpAction: NonNullable<Abhaengigkeiten["elevenLabsHangUpAction"]>;
  anrufstart: typeof ANRUFSTART_UNVERDRAHTET & Anrufstart;
  bereiche: Bereiche;
  abschlusswege: AbschlussWege;
  jeSchluessel: <T>(schluessel: string, arbeit: () => Promise<T>) => Promise<T>;
}

function baueAnrufWerk({
  callQuotaDenial = callQuotaDenialNotWired,
  erzeugeVorspann = elevenLabsCallNotWired,
  elevenLabsHangUpAction = elevenLabsHangUpActionNotWired,
  anrufstart,
  ...deps
}: Abhaengigkeiten): Werk {
  const { store, finishCall, terminateAndBillCall, billThunk } = deps;
  return {
    ...deps,
    callQuotaDenial,
    erzeugeVorspann,
    elevenLabsHangUpAction,
    anrufstart: { ...ANRUFSTART_UNVERDRAHTET, ...anrufstart },
    bereiche: speicherBereiche(store),
    abschlusswege: { store, finishCall, terminateAndBillCall, billThunk },
    jeSchluessel: makeKeyedChainMutex(),
  };
}

function sichtbarerAnruf<T extends AnrufKern>({ tenant }: Werk, call: T | null | undefined, tenantId: string | undefined) {
  return call && tenant.tenantOwnsCall(call, tenantId) ? call : null;
}

async function bereiteVorspannVor({ erzeugeVorspann }: Werk, call: Anruf) {
  const vorspann = await erzeugeVorspann(call);
  if (vorspann.rueckfall) meldeVorspannRueckfall({ callId: call.id, grund: vorspann.rueckfall });
  else meldeVorspannBereit(call.id);
  return vorspann;
}

async function beendeOhneAnbieter({ store, abschlusswege }: Werk, callId: string, reason: string) {
  await leseAnruf(store, callId);
  return beendeAnruf({ id: callId }, { ende: { endstatus: "failed", fehlergrund: reason }, auflegen: null }, abschlusswege);
}

async function brichVorWahlAb(werk: Werk, { call, grund, res }: { call: Anruf; grund: string; res: Response }) {
  await beendeOhneAnbieter(werk, call.id, `${NOT_PLACED}:${grund}`);
  return res.status(HTTP_CONFLICT).json({ ...vorWahlAbgebrochenBody(call.id), grund });
}

async function haltKennungFest({ store, auflegen }: Werk, call: Anruf, callControlId: string) {
  try {
    await store.recordCallControlId(call.id, callControlId);
  } catch (fehler) {
    await auflegen.legeAuf({ call: { id: call.id, tenantId: call.tenantId, provider: call.provider }, leitung: callControlId, weg: "callControl" })
      .catch((auflegeFehler: unknown) => {
        console.error(`[place_call] Auflegen nach abgelehnter Kennung fehlgeschlagen call=${call.id}:`, beschreibungOf(auflegeFehler));
      });
    throw fehler;
  }
}

async function waehleUeberVorspann(werk: Werk, call: Anruf, vorlauf: Vorlauf): Promise<Wahlausgang> {
  const { vorspannAblauf, anrufstart: { uhr } } = werk;
  const messung = beginneAnrufstartMessung(uhr.jetztMs);
  const vorspann = await messung.teil("ms_tts", () => vorlauf.teil("ms_tts", () => bereiteVorspannVor(werk, call)));
  if ((await messung.teil("ms_pruefe", () => vorspannAblauf.pruefe({ call }))).grund) return { abbruch: {} };
  if (vorspann.rueckfall) return { abbruch: { grund: vorspann.rueckfall } };
  const gewaehlt = await messung.teil("ms_waehle", () => vorspannAblauf.waehle({ call, vorspann }));
  messung.melde(call);
  messeWartezeit({ strecke: WARTESTRECKE.auftragBisGewaehlt, von: call.startedAt, bis: gewaehlt.gewaehltUm });
  await haltKennungFest(werk, call, gewaehlt.callControlId);
  return {};
}

async function bereiteAuftragVor({ store, config, anrufstart: { uhr } }: Werk, beauftragung: AnrufBeauftragung<Anruf>, callId: string) {
  try {
    const call = await leseAnruf(store, callId);
    if (!call) throw new Error("Anruf nicht lesbar");
    const maxDurationS = await liesGespraechsgrenzeS({ store, minutenJeTarif: config.billing.minutenJeTarif, call, jetztMs: uhr.jetztMs() });
    if (maxDurationS <= 0) return { grund: GRUND_MINUTEN_AUFGEBRAUCHT };
    return { call, auftrag: await beauftragung.bereiteVor({ ...call, maxDurationS }) };
  } catch (fehler) {
    console.error(`[place_call] Auftrag an ElevenLabs nicht vorbereitet call=${callId}:`, beschreibungOf(fehler));
    return { grund: GRUND_AUFTRAG_FEHLER };
  }
}

async function vermerkeAuftrag({ store, anrufstart: { uhr } }: Werk, call: Anruf, inhaltVonIso: string): Promise<Wahlausgang> {
  try {
    const { id: callId, tenantId, from: von, to: an } = call;
    const jetztIso = new Date(uhr.jetztMs()).toISOString();
    const erster = await store.anrufstartMarker.vermerkeAuftrag({ callId, tenantId, von, an, inhaltVonIso, jetztIso });
    return erster ? {} : { abbruch: {} };
  } catch (fehler) {
    console.error(`[place_call] Auftrag an ElevenLabs nicht vermerkt call=${call.id}:`, beschreibungOf(fehler));
    return { abbruch: { grund: GRUND_AUFTRAG_FEHLER } };
  }
}

async function lasseElevenLabsWaehlen(werk: Werk, { id }: Anruf): Promise<Wahlausgang> {
  const { vorspannAblauf, anrufBeauftragung, anrufstart: { uhr } } = werk;
  if (!anrufBeauftragung) throw new Error("Der Anrufstart ist nicht verdrahtet (deps.anrufBeauftragung fehlt)");
  const inhaltVonIso = new Date(uhr.jetztMs()).toISOString();
  const vorbereitet = await bereiteAuftragVor(werk, anrufBeauftragung, id);
  if (!vorbereitet.auftrag) return { abbruch: { grund: vorbereitet.grund } };
  const { call, auftrag } = vorbereitet;
  const hindernis = await anrufBeauftragung.ausgangHindernis(call, auftrag);
  if (hindernis) return { abbruch: { grund: hindernis } };
  if ((await vorspannAblauf.pruefe({ call })).grund) return { abbruch: {} };
  const vermerkt = await vermerkeAuftrag(werk, call, inhaltVonIso);
  if (!vermerkt.abbruch) await anrufBeauftragung.erteile(call, auftrag);
  return vermerkt;
}

function makeWaehleAnruf(werk: Werk): WaehleAnruf {
  const { config, store, bereiche, anrufstart: { uhr } } = werk;
  return async (call, bestanden, vorlauf = beginneVorlauf(uhr.jetztMs)) => {
    if (!bestanden.gilt) throw new TypeError("Wählen ohne bestandene Gates");
    const wahl = await outboundWegFuer({ config, store, call });
    meldeOutboundWeg({ callId: call.id, wahl });
    if (!wahl.weg) return { abbruch: { grund: wahl.grund } };
    await bereiche.einstellungen.recordCostProfile(call.id, KOSTENPROFIL_FUER_WEG[wahl.weg]);
    return wahl.weg === OUTBOUND_WEG.ELEVENLABS ? lasseElevenLabsWaehlen(werk, call) : waehleUeberVorspann(werk, call, vorlauf);
  };
}

function armeTimer({ arm }: Werk, call: Anruf) {
  arm.armMaxDurationTimer(call, call.twilioSid);
}

async function leseVorDemEnde({ store }: Werk, call: Anruf): Promise<Anruf> {
  try {
    return (await leseAnruf(store, call.id)) ?? call;
  } catch (fehler) {
    console.error(`[place_call] Lesen vor dem Ende fehlgeschlagen call=${call.id}:`, beschreibungOf(fehler));
    return call;
  }
}

function auflegenOhneWarten({ auflegen: vermerk, hangUpAction }: Werk, call: Anruf): NonNullable<HangUp> {
  const auflegen = auflegenNachEnde(call, (mitBeinen) => hangUpAction(vermerk, mitBeinen, undefined));
  return (beendet) => {
    auflegen(beendet).catch((fehler: unknown) => {
      console.error(`[place_call] Auflegen nach Startfehler fehlgeschlagen call=${call.id}:`, beschreibungOf(fehler));
    });
    return Promise.resolve();
  };
}

async function nimmAbgelehntenAusZuordnung({ store }: Werk, call: Anruf, grund: string): Promise<void> {
  if (!elevenLabsWaehlt(call) || !meldetAlsNichtGestartet(grund)) return;
  try {
    await store.anrufstartMarker.nimmAusZuordnung(call.id);
  } catch (fehler) {
    console.error(`[place_call] Abgelehnter Auftrag bleibt zuordenbar call=${call.id}:`, beschreibungOf(fehler));
  }
}

async function beendeNachStartFehler(werk: Werk, call: Anruf, err: unknown) {
  const providerStatus = providerStatusOf(err);
  const fehlergrund = startgrundOf(err);
  const gelesen = await leseVorDemEnde(werk, call);
  const ende = { endstatus: "failed", fehlergrund, auflegenAusser: [] } as const;
  await beendeAnruf(call, { ende, auflegen: auflegenOhneWarten(werk, gelesen) }, werk.abschlusswege);
  await nimmAbgelehntenAusZuordnung(werk, gelesen, fehlergrund);
  console.error(`[place_call] originate fehlgeschlagen call=${call.id}:`, beschreibungOf(err));
  return providerStatus;
}

function sperrenFuer({ config, store, anrufstart: { abschaltend } }: Werk) {
  const { safety } = config;
  return {
    eingefroren: () => safety.outboundFrozen,
    pausiert: () => anrufpauseGilt(store),
    abgebrochen: (call: Anruf) => call.status !== ANRUF_AKTIV,
    abschaltend,
  };
}

type Sperren = ReturnType<typeof sperrenFuer>;

function sperrAblehnung(call: Anruf, grund: string): TorAblehnung {
  return { status: HTTP_CONFLICT, body: { error: grund }, audit: { event: "anrufstart_gesperrt", grund, detail: call.id } };
}

interface Wartestart {
  werk: Werk;
  waehleAnruf: WaehleAnruf;
  sperren: Sperren;
}

function starteWartendeFuer({ werk, waehleAnruf, sperren }: Wartestart) {
  const wartendeTore: Tor<Anruf>[] = ANRUFSTART_SPERR_TORE.map((tor) => ({
    name: tor.name,
    run: async (call) => ((await tor.gesperrt(sperren, call)) ? sperrAblehnung(call, tor.grund) : null),
  }));

  return async (call: Anruf) => {
    const bestanden = await fuehreToreAus(wartendeTore, call, (tor, betroffen, fehler) => {
      console.error(`[anrufstart] Tor ${tor.name} nicht lesbar call=${betroffen.id}:`, beschreibungOf(fehler));
      return sperrAblehnung(betroffen, GRUND_TOR_FEHLER);
    });
    if (!(bestanden instanceof GatesBestanden)) {
      await beendeOhneAnbieter(werk, call.id, `${NOT_PLACED}:${bestanden.audit.grund}`);
      throw new Error(`[anrufstart] nicht gewaehlt (call=${call.id})`);
    }
    let ausgang: Wahlausgang;
    try {
      ausgang = await waehleAnruf(call, bestanden);
    } catch (fehler) {
      await beendeNachStartFehler(werk, call, fehler);
      throw fehler;
    }
    const { abbruch } = ausgang;
    if (abbruch?.grund) await beendeOhneAnbieter(werk, call.id, `${NOT_PLACED}:${abbruch.grund}`);
    if (abbruch) throw new Error(`[anrufstart] nicht gewaehlt (call=${call.id})`);
  };
}

async function belegePlatzFuer({ leitungsplaetze }: Werk, call: Anruf) {
  const { entscheidung } = await leitungsplaetze.belegenAusgehend({
    ...platzAnfrage(call),
    callId: call.id,
  });
  return entscheidung === LEITUNGSPLATZ_ENTSCHEIDUNG.FREI;
}

function verdrahteAnrufstart(werk: Werk, waehleAnruf: WaehleAnruf) {
  const { macheAuftrag, verdrahtung, uhr } = werk.anrufstart;
  if (!macheAuftrag || !verdrahtung) return;
  const sperren = sperrenFuer(werk);
  verdrahtung.setzeHandler(
    macheAuftrag({
      starte: starteWartendeFuer({ werk, waehleAnruf, sperren }),
      sperren,
      beendeOhneWahl: (callId, grund) => beendeOhneAnbieter(werk, callId, `${NOT_PLACED}:${grund}`),
      armeTimer: (call) => {
        armeTimer(werk, call);
      },
      jetztMs: uhr.jetztMs,
      platz: {
        belege: (call) => belegePlatzFuer(werk, call),
        beendeNachWartefrist: (callId) => beendeOhneAnbieter(werk, callId, WARTEFRIST_REASON),
        warte: uhr.warte,
      },
    }),
  );
}

async function reiheWartendenAnrufEin(werk: Werk, { call, ctx, res }: { call: Anruf; ctx: Kontext; res: Response }) {
  const { config, anrufstart: { einreihen } } = werk;
  try {
    if (!(await einreihen(call.id))) throw new Error("Auftrag nicht eingereiht");
  } catch (fehler) {
    console.error(`[place_call] Warteschlange nicht erreichbar call=${call.id}:`, nachrichtOf(fehler));
    await beendeOhneAnbieter(werk, call.id, `${NOT_PLACED}:${GRUND_WARTESCHLANGE}`);
    return res.status(HTTP_SERVICE_UNAVAILABLE).json({ error: "queue_unavailable" });
  }
  return res.json(placeCallResponseBody({ call, ctx, config, deduplicated: false }));
}

async function emitOpeningConsult({ bereiche, audit }: Werk, { req, call, ctx }: { req: Request; call: Anruf; ctx: Kontext }) {
  const { context, tenantId, kunde } = ctx;
  if (!consultAllowedFor(resolveProfileFrom(tenantId, kunde?.profile))) return;
  const questions = Array.isArray(context?.open_questions) ? context.open_questions : [];
  if (!questions.length) return;
  await bereiche.rueckfrage.emitConsult(call.id, questions);
  audit("consult_emitted", req, `call=${call.id} fragen=${String(questions.length)}`);
}

interface Ablehnungsfall {
  denial: Ablehnung;
  country: string | null;
  language: string;
  req: Request;
  res: Response;
}

function lehneAb({ audit }: Werk, { denial, country, language, req, res }: Ablehnungsfall) {
  beobachteAblehnung({ audit, denial, req, country, language });
  return res.status(denial.status).json(denialResponseBody(denial));
}

interface Anrufeingabe {
  koerper: Koerper;
  to: string;
  objective: unknown;
  openingLine: unknown;
  requestedLanguage: string | undefined;
}

function liesSprache(angabe: unknown, res: Response): { wert: string | undefined } | null {
  const gewaehlt = angabe ? sprachangabeOf(angabe) : null;
  if (gewaehlt && !gewaehlt.ok) {
    res.status(HTTP_BAD_REQUEST).json(invalidLanguageBody());
    return null;
  }
  return { wert: gewaehlt?.wert };
}

function liesAnrufeingabe(req: Request, res: Response): Anrufeingabe | null {
  const koerper: Koerper = ANRUF_KOERPER.parse(pruefeKoerper(res, { schema: ANRUF_KOERPER }, req.body));
  const to = normNum(koerper.to);
  let objective = koerper.goal;
  if (koerper.objective) objective = koerper.objective;
  if (!to || !objective) {
    res.status(HTTP_BAD_REQUEST).json({ error: "to_and_objective_required" });
    return null;
  }
  const satzGeprueft = pruefeKoerper(
    res,
    { schema: OPENING_SENTENCE_KOERPER, meldung: OPENING_SENTENCE_MELDUNG },
    { opening_sentence: koerper.opening_sentence },
  );
  if (satzGeprueft === undefined) return null;
  const sprache = liesSprache(koerper.language, res);
  if (!sprache) return null;
  return { koerper, to, objective, openingLine: satzGeprueft.opening_sentence, requestedLanguage: sprache.wert };
}

interface Anlage {
  req: Request;
  res: Response;
  ctx: Kontext;
  eingabe: Anrufeingabe;
  vorlauf: Vorlauf;
}

async function pruefeSperren(werk: Werk, { req, res, ctx }: Anlage): Promise<GatesBestanden | null> {
  const ergebnis = await torePruefen({ gates: werk.outboundGates, ctx });
  if (ergebnis instanceof GatesBestanden) return ergebnis;
  lehneAb(werk, { denial: ergebnis, country: ctx.kunde?.country ?? null, language: ctx.language, req, res });
  return null;
}

async function ergaenzeBriefing({ ctx, eingabe, vorlauf }: Anlage) {
  if (ctx.context) return;
  const { briefing, constraints } = eingabe.koerper;
  const briefed = await vorlauf.briefing(() =>
    vorabBriefing({
      objective: ctx.objective,
      ownerNotes: briefing,
      constraints,
      to: ctx.to,
      tenantId: ctx.tenantId,
      callId: ctx.callId,
    }),
  );
  if (briefed) Object.assign(ctx, { context: briefed.context, mandate: ctx.mandate ?? briefed.mandate });
}

function anrufFelder({ ctx, eingabe }: Anlage) {
  const { koerper, openingLine, requestedLanguage } = eingabe;
  return {
    id: ctx.callId,
    direction: "outbound",
    from: ctx.fromNumber,
    to: ctx.to,
    goal: ctx.objective,
    recipientName: koerper.recipient_name ?? null,
    openingLine,
    briefing: koerper.briefing,
    constraints: koerper.constraints,
    context: ctx.context,
    mandate: ctx.mandate,
    language: requestedLanguage,
    languageExplicit: requestedLanguage !== undefined,
    requestedBy: ctx.requestedBy,
    tenantId: ctx.tenantId,
    provider: ctx.outboundProvider,
    minutenfaktor: ctx.minutenfaktor,
    calleeIsOwner: calleeIsOwner({ to: ctx.to, ownNumber: ctx.kunde?.privateNumber }),
  };
}

interface Angelegt {
  call: Anruf;
  wartet: boolean;
}

async function legeUnterSperreAn(werk: Werk, anlage: Anlage): Promise<Angelegt | null> {
  const { store, leitungsplaetze, config, audit, callQuotaDenial, jeSchluessel } = werk;
  const { req, res, ctx, vorlauf } = anlage;
  try {
    const vorab = await vorabAblehnung({ store, leitungsplaetze, ctx });
    if (vorab?.denial) {
      antwortOhneAnruf({ claim: vorab, ctx, req, res, audit, config });
      return null;
    }
    const wartet = vorab?.wartet === true;
    await ergaenzeBriefing(anlage);
    const felder = anrufFelder(anlage);
    const stoppeSperre = vorlauf.starte("ms_sperre");
    const claim = await jeSchluessel(String(ctx.tenantId), () =>
      claimCallRecord({ store, ctx, felder, nowMs: jetztMs(), callQuotaDenial, wartet, vorlauf, stoppeSperre }),
    );
    if (!claim.created) {
      antwortOhneAnruf({ claim, ctx, req, res, audit, config });
      return null;
    }
    const { call } = claim;
    audit(
      "place_call",
      req,
      `to=${ctx.to} call=${call.id} provider=${String(ctx.outboundProvider)} requestedBy=${String(ctx.requestedBy)}`,
    );
    return { call, wartet: claim.wartet === true };
  } catch (fehler) {
    meldeAnlegenFehler(ctx, fehler);
    res.status(HTTP_SERVICE_UNAVAILABLE).json({ error: CLAIM_ERROR_MESSAGE });
    return null;
  }
}

interface Sofortwahl {
  waehleAnruf: WaehleAnruf;
  bestanden: GatesBestanden;
  call: Anruf;
}

async function waehleSofort(werk: Werk, anlage: Anlage, { waehleAnruf, bestanden, call }: Sofortwahl) {
  const { res, ctx, vorlauf } = anlage;
  const { config } = werk;
  try {
    const ausgang = await vorlauf.bisWahl(call.id, () => waehleAnruf(call, bestanden, vorlauf));
    const { abbruch } = ausgang;
    if (abbruch?.grund) return await brichVorWahlAb(werk, { call, grund: abbruch.grund, res });
    if (abbruch) return res.status(HTTP_CONFLICT).json(vorWahlAbgebrochenBody(call.id));
    armeTimer(werk, call);
    return res.json(placeCallResponseBody({ call, ctx, config, deduplicated: false }));
  } catch (err) {
    const providerStatus = await beendeNachStartFehler(werk, call, err);
    const body = providerStatus
      ? { error: "provider_rejected", providerStatus: Number(providerStatus) }
      : { error: "call_start_failed" };
    return res.status(providerStatus ? HTTP_BAD_GATEWAY : HTTP_SERVER_ERROR).json(body);
  }
}

function makeLegeAnrufAn(werk: Werk, waehleAnruf: WaehleAnruf) {
  const { anrufstart: { uhr } } = werk;
  return async (req: Request, res: Response) => {
    const vorlauf = beginneVorlauf(uhr.jetztMs);
    const eingabe = liesAnrufeingabe(req, res);
    if (!eingabe) return undefined;
    const { koerper, to, objective, requestedLanguage } = eingabe;
    const callId = newId("call");
    const ctx: Kontext = { req, to, objective, koerper, callId, language: requestedLanguage ?? RUECKFALL_SPRACHE };
    const anlage: Anlage = { req, res, ctx, eingabe, vorlauf };

    const bestanden = await pruefeSperren(werk, anlage);
    if (!bestanden) return undefined;
    const angelegt = await legeUnterSperreAn(werk, anlage);
    if (!angelegt) return undefined;
    const { call, wartet } = angelegt;

    await emitOpeningConsult(werk, { req, call, ctx });
    if (wartet) return await vorlauf.bisWahl(call.id, () => reiheWartendenAnrufEin(werk, { call, ctx, res }));
    return waehleSofort(werk, anlage, { waehleAnruf, bestanden, call });
  };
}

async function liefereConsultEreignis(werk: Werk, req: Request<{ id: string }>, res: Response) {
  const { store, bereiche, tenant, consultDelivery } = werk;
  const callId = pfadKennung(res, req.params);
  if (callId === undefined) return undefined;
  const tenantId = tenant.requestTenant(req);
  const call = sichtbarerAnruf(
    werk,
    (await leseAnrufDesKunden(store, callId, tenantId)) ??
      (await anrufVonAndererInstanz(store, callId, tenantId)),
    tenantId,
  );
  if (!call) return antworteFehler(res, HTTP_NOT_FOUND, "not_found");
  if (!consultAllowedFor(await bereiche.einstellungen.resolveProfile(tenantId)))
    return antworteFehler(res, HTTP_NOT_FOUND, "not_found");
  await bereiche.rueckfrage.noteConsultPoll(call.id).catch((fehler: unknown) => {
    console.error("[consult] abfrage notieren fehlgeschlagen", `anruf=${call.id} mandant=${call.tenantId}`, fehlerText(fehler));
  });
  const event = await consultDelivery.waitForEvent({
    callId: call.id,
    tenantId: call.tenantId,
    afterEventId: CONSULT_ABFRAGE.parse(pruefeAbfrage(res, { schema: CONSULT_ABFRAGE }, req.query)).after,
    signal: null,
  });
  const { eventId } = event;
  if (event.event === CONSULT_EVENT.CONSULT && eventId) {
    await bereiche.rueckfrageAbschluss.zustellungSchreiben(call.id, call.tenantId, eventId);
    await bereiche.rueckfrage.markConsultAskDelivered(call.id, eventId);
  }
  return res.json(event);
}

async function beantworteConsult(werk: Werk, req: Request<{ id: string }>, res: Response) {
  const { store, bereiche, audit, tenant } = werk;
  const callId = pfadKennung(res, req.params);
  if (callId === undefined) return undefined;
  const tenantId = tenant.requireTenant(req, res);
  if (!tenantId) return undefined;
  const call = sichtbarerAnruf(werk, await leseAnrufDesKunden(store, callId, tenantId), tenantId);
  if (!call) return antworteFehler(res, HTTP_NOT_FOUND, "not_found");
  if (!consultAllowedFor(await bereiche.einstellungen.resolveProfile(tenantId)))
    return antworteFehler(res, HTTP_FORBIDDEN, "consult_not_enabled");
  const { event_id: eventId, answers, status } = CONSULT_ANTWORT_KOERPER.parse(
    pruefeKoerper(res, { schema: CONSULT_ANTWORT_KOERPER }, req.body),
  );
  if (!isConsultEventId(eventId))
    return antworteFehler(res, HTTP_BAD_REQUEST, "invalid_event_id");
  const statusError = invalidConsultAnswerStatus(status);
  if (statusError) return antworteFehler(res, HTTP_BAD_REQUEST, statusError);
  const antwort =
    status === CONSULT_ANSWER_MODE.WORKING
      ? ackWorkingConsult({ bereiche, audit, req, res, call, eventId })
      : answerConsultFinal({ bereiche, audit, req, res, call, eventId, answers });
  return antwort;
}

function abbruchAuflegen(werk: Werk, call: Anruf) {
  const { auflegen: vermerk, hangUpAction, elevenLabsHangUpAction, endActiveCall } = werk;
  const bestimme = (mitBeinen: Anruf) => {
    const providerHangUp = hangUpAction(vermerk, mitBeinen, mitBeinen.twilioSid);
    const elHangUp = providerHangUp ? null : elevenLabsHangUpAction(endActiveCall, mitBeinen);
    return { providerHangUp, elHangUp };
  };
  let weg: ReturnType<typeof bestimme> | undefined;
  const auflegen = auflegenNachEnde(call, (mitBeinen) => {
    weg = bestimme(mitBeinen);
    return weg.providerHangUp ?? weg.elHangUp;
  });
  return { auflegen, gewaehlterWeg: () => weg ?? bestimme(call) };
}

async function brecheAnrufAb(werk: Werk, req: Request<{ id: string }>, res: Response) {
  const { store, audit, abschlusswege, tenant, internalIdentity, OWNER_ID } = werk;
  const callId = pfadKennung(res, req.params);
  if (callId === undefined) return undefined;
  const tenantId = tenant.requestTenant(req);
  const leseSichtbaren = async () => sichtbarerAnruf(werk, await leseAnrufDesKunden(store, callId, tenantId), tenantId);
  const call = await leseSichtbaren();
  if (!call) return antworteFehler(res, HTTP_NOT_FOUND, "not_found");
  if (call.status !== ANRUF_AKTIV) return res.json({ status: call.status });
  audit("cancel_call", req, `call=${call.id} requestedBy=${internalIdentity(req) ?? OWNER_ID}`);
  const { auflegen, gewaehlterWeg } = abbruchAuflegen(werk, call);
  const politik = nachlaufPolitikFuer(call);
  const nowMs = jetztMs();
  const ausgang = { gewonnen: false };
  await beendeAnruf(
    call,
    {
      ende: {
        endstatus: "cancelled",
        fehlergrund: null,
        auflegenAusser: [],
        zeitpunkt: elevenlabsOutbound().endeZeitpunktFuer({ store, callId: call.id, politik, nowMs }),
        beiGewonnen: () => {
          ausgang.gewonnen = true;
        },
      },
      auflegen,
      beiAuflegefehler: (fehler) => {
        console.error("[cancel]", nachrichtOf(fehler));
      },
    },
    abschlusswege,
  );
  if (!ausgang.gewonnen) {
    const beendet = await leseSichtbaren();
    if (!beendet) return antworteFehler(res, HTTP_NOT_FOUND, "not_found");
    return res.json({ status: beendet.status });
  }
  const { providerHangUp, elHangUp } = gewaehlterWeg();
  if (!providerHangUp)
    return res.json({
      status: "cancelled",
      line_hangup_confirmed: false,
      max_line_s: callMaxDurationMs(call, ELEVENLABS_HOECHSTDAUER_S) / MS_PER_SECOND,
      hangup_attempted: Boolean(elHangUp),
    });
  return res.json({ status: "cancelled" });
}

export function makeCallRoutes(deps: Abhaengigkeiten): Router {
  const router = Router();
  const werk = baueAnrufWerk(deps);
  const waehleAnruf = makeWaehleAnruf(werk);
  const legeAnrufAn = makeLegeAnrufAn(werk, waehleAnruf);
  verdrahteAnrufstart(werk, waehleAnruf);

  router.post("/api/calls", internalOnly, (req, res, next) => {
    legeAnrufAn(req, res).catch(next);
  });
  router.get("/api/calls/:id/consult", internalOnly, (req, res, next) => {
    liefereConsultEreignis(werk, req, res).catch((err: unknown) => {
      if (istFristfehler(err)) res.json(NO_EVENT);
      else next(err);
    });
  });
  router.post("/api/calls/:id/consult/answer", internalOnly, (req, res, next) => {
    beantworteConsult(werk, req, res).catch(next);
  });
  router.post("/api/calls/:id/cancel", internalOnly, (req, res, next) => {
    brecheAnrufAb(werk, req, res).catch(next);
  });

  return router;
}
