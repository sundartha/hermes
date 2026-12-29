import { z } from "zod";
import { parseSpeakEvent } from "./speak-events.ts";
import { CALL_CONTROL_EREIGNIS } from "../../call-control-ereignis.ts";
import { MIKRO_CENT_JE_MIKRO_USD, parseDecimalToMicroCents } from "../../../begriffe/eingang.ts";

const EREIGNIS_VON_TYP = Object.freeze({
  "call.initiated": CALL_CONTROL_EREIGNIS.ANGELEGT,
  "call.ringing": CALL_CONTROL_EREIGNIS.KLINGELT,
  "call.answered": CALL_CONTROL_EREIGNIS.ABGEHOBEN,
  "call.hangup": CALL_CONTROL_EREIGNIS.AUFGELEGT,
  "call.playback.ended": CALL_CONTROL_EREIGNIS.WIEDERGABE_ENDE,
});

const AUFLEGE_URSACHE_FELDER = Object.freeze({
  hangup_cause: "hangupCause",
  sip_hangup_cause: "sipHangupCause",
  hangup_source: "hangupSource",
});

function parseAufgelegtUrsache(payload) {
  const ursache = {};
  for (const [feld, name] of Object.entries(AUFLEGE_URSACHE_FELDER)) {
    const token = safeCauseToken(payload?.[feld]);
    if (token) ursache[name] = token;
  }
  return ursache;
}

function zeitpunktAls(name, wert) {
  const ms = Date.parse(z.string().catch("").parse(wert));
  return Number.isFinite(ms) ? { [name]: new Date(ms).toISOString() } : {};
}

const gemeldetUmAus = (wert) => zeitpunktAls("gemeldetUm", wert);

const gewaehltUmAus = (data) =>
  zeitpunktAls("gewaehltUm", data?.event_type === "call.initiated" ? data.occurred_at : data?.payload?.start_time);

const LEITUNGSFELDER = Object.freeze({ connection_id: "verbindung", from: "von", to: "an" });

function leitungsangabenAus(payload) {
  const angaben = Object.entries(LEITUNGSFELDER).map(([feld, name]) => [name, z.string().catch("").parse(payload?.[feld])]);
  return Object.fromEntries(angaben.filter(([, wert]) => wert !== ""));
}

export function parseCallControlEvent(body) {
  const data = body?.data;
  return {
    ereignis: Object.hasOwn(EREIGNIS_VON_TYP, data?.event_type) ? EREIGNIS_VON_TYP[data.event_type] : null,
    callControlId: data?.payload?.call_control_id ?? null,
    ...leitungsangabenAus(data?.payload),
    ...gemeldetUmAus(data?.occurred_at),
    ...gewaehltUmAus(data),
    ...parseAufgelegtUrsache(data?.payload),
  };
}

export function parseWiedergabeStatus(body) {
  return body?.data?.payload?.status ?? null;
}

const KOSTEN_EREIGNIS = "call.cost";
const KOSTEN_GESCHEITERT = "error";
const KOSTEN_WAEHRUNG = "USD";
const KOSTEN_NUTZLAST = z.object({
  call_control_id: z.string().min(1),
  status: z.string().optional().refine((status) => status !== KOSTEN_GESCHEITERT),
  total_cost: z.union([z.string(), z.number()]),
  cost_parts: z.array(z.object({ currency: z.literal(KOSTEN_WAEHRUNG).nullish() })).nullish(),
});

function mikroUsdAus(betrag) {
  const mikroCent = parseDecimalToMicroCents(String(betrag));
  return mikroCent === null ? null : Math.round(mikroCent / MIKRO_CENT_JE_MIKRO_USD);
}

const KOSTEN_FORMULAR = "call-cost-events";
const KOSTEN_FORMULARFELD = /^CallCost\[(.*)\]$/;

function postenAusEreignis(nutzlast) {
  const { success, data } = KOSTEN_NUTZLAST.safeParse(nutzlast);
  return success ? [{ bein: data.call_control_id, betrag: data.total_cost }] : [];
}

function postenAusFormular(felder) {
  return Object.entries(felder).flatMap(([feld, betrag]) => {
    const treffer = KOSTEN_FORMULARFELD.exec(feld);
    return treffer ? [{ bein: treffer[1], betrag }] : [];
  });
}

function kostenpostenAus(body) {
  if (body?.data?.event_type === KOSTEN_EREIGNIS) return postenAusEreignis(body.data.payload);
  if (body?.CallbackSource === KOSTEN_FORMULAR) return postenAusFormular(body);
  return null;
}

export function parseKostenmeldung(body) {
  const posten = kostenpostenAus(body);
  if (posten === null) return null;
  const betraege = posten
    .map(({ bein, betrag }) => ({ bein, kostenMikroUsd: mikroUsdAus(betrag) }))
    .filter(({ bein, kostenMikroUsd }) => bein !== "" && kostenMikroUsd !== null);
  return { betraege, fehlend: Math.max(posten.length, 1) - betraege.length };
}

const SAFE_CAUSE_TOKEN = /^[A-Za-z0-9_.:-]{1,48}$/;
function safeCauseToken(value) {
  const text = z.string().safeParse(value);
  if (!text.success) return undefined;
  const token = text.data.trim();
  return SAFE_CAUSE_TOKEN.test(token) ? token : undefined;
}

export function parseLifecycleEvent(body) {
  const status = body.CallStatus;
  const durationS = parseInt(body.CallDuration, 10);
  const diagnostics = {};
  if (Number.isFinite(durationS)) diagnostics.callDurationS = durationS;
  const hangupCause = safeCauseToken(body.HangupCause);
  const hangupSource = safeCauseToken(body.HangupSource);
  const sipHangupCause = safeCauseToken(body.SipHangupCause);
  if (hangupCause) diagnostics.hangupCause = hangupCause;
  if (hangupSource) diagnostics.hangupSource = hangupSource;
  if (sipHangupCause) diagnostics.sipHangupCause = sipHangupCause;
  return { status, diagnostics, ...gemeldetUmAus(body.Timestamp) };
}

export function parseSpeakOutcome(body) {
  return parseSpeakEvent(body);
}

export const telnyxWebhookEvents = {
  parseLifecycleEvent,
  parseSpeakOutcome,
  parseCallControlEvent,
  parseWiedergabeStatus,
  parseKostenmeldung,
};
