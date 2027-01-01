import { z } from "zod";
import { felder } from "./antwort.ts";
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

interface Posten {
  bein: string;
  betrag: unknown;
}

interface Kostenmeldung {
  betraege: { bein: string; kostenMikroUsd: number }[];
  fehlend: number;
}

interface Diagnose {
  callDurationS?: number;
  hangupCause?: string;
  hangupSource?: string;
  sipHangupCause?: string;
}

const oderNichts = (form: z.ZodString) => form.optional().catch(undefined);

const TEXT = oderNichts(z.string().min(1));
const URSACHE = oderNichts(z.string().trim().regex(/^[A-Za-z0-9_.:-]{1,48}$/));
const ZEITPUNKT = z.unknown().transform((wert) => {
  const ms = Date.parse(TEXT.parse(wert) ?? "");
  return Number.isNaN(ms) ? undefined : new Date(ms).toISOString();
});

const OHNE_NULL = z.unknown().transform((wert) => wert ?? {});
const angaben = <T extends z.ZodRawShape>(form: T) => OHNE_NULL.pipe(felder(form));

const MELDUNG = angaben({
  data: angaben({ event_type: z.unknown(), occurred_at: ZEITPUNKT, payload: z.unknown() }),
});
const LEITUNG = angaben({
  call_control_id: z.unknown(),
  connection_id: TEXT,
  from: TEXT,
  to: TEXT,
  start_time: ZEITPUNKT,
  hangup_cause: URSACHE,
  sip_hangup_cause: URSACHE,
  hangup_source: URSACHE,
});
const WIEDERGABE = angaben({ status: z.unknown() });
const STATUSMELDUNG = z
  .unknown()
  .refine((rumpf) => rumpf !== undefined, "Telnyx: Statusmeldung ohne Rumpf")
  .pipe(
    felder({
      CallStatus: z.unknown(),
      CallDuration: z.unknown(),
      HangupCause: URSACHE,
      HangupSource: URSACHE,
      SipHangupCause: URSACHE,
      Timestamp: ZEITPUNKT,
    }),
  );

function nurVorhandene(werte: Record<string, string | undefined>): Record<string, string> {
  return Object.fromEntries(Object.entries(werte).flatMap(([name, wert]) => (wert === undefined ? [] : [[name, wert]])));
}

export function parseCallControlEvent(
  body: unknown,
): { ereignis: string | null; callControlId: unknown } & Record<string, unknown> {
  const { data } = MELDUNG.parse(body);
  const leitung = LEITUNG.parse(data.payload);
  const typ = String(data.event_type);
  return {
    ereignis: Object.entries(EREIGNIS_VON_TYP).find(([bekannt]) => bekannt === typ)?.[1] ?? null,
    callControlId: leitung.call_control_id ?? null,
    ...nurVorhandene({
      verbindung: leitung.connection_id,
      von: leitung.from,
      an: leitung.to,
      gemeldetUm: data.occurred_at,
      gewaehltUm: data.event_type === "call.initiated" ? data.occurred_at : leitung.start_time,
      hangupCause: leitung.hangup_cause,
      sipHangupCause: leitung.sip_hangup_cause,
      hangupSource: leitung.hangup_source,
    }),
  };
}

export function parseWiedergabeStatus(body: unknown): unknown {
  const { data } = MELDUNG.parse(body);
  return WIEDERGABE.parse(data.payload).status ?? null;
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

function mikroUsdAus(betrag: unknown): number | null {
  const mikroCent = parseDecimalToMicroCents(String(betrag));
  return mikroCent === null ? null : Math.round(mikroCent / MIKRO_CENT_JE_MIKRO_USD);
}

const KOSTEN_FORMULAR = "call-cost-events";
const FORMULAR = z.record(z.string(), z.unknown()).catch({});
const KOSTEN_FORMULARFELD = /^CallCost\[(.*)\]$/;

function postenAusEreignis(nutzlast: unknown): Posten[] {
  const { success, data } = KOSTEN_NUTZLAST.safeParse(nutzlast);
  return success ? [{ bein: data.call_control_id, betrag: data.total_cost }] : [];
}

function postenAusFormular(formular: Record<string, unknown>): Posten[] {
  return Object.entries(formular).flatMap(([feld, betrag]) => {
    const [, bein] = KOSTEN_FORMULARFELD.exec(feld) ?? [];
    return bein === undefined ? [] : [{ bein, betrag }];
  });
}

function kostenpostenAus(body: unknown): Posten[] | null {
  const { data } = MELDUNG.parse(body);
  if (data.event_type === KOSTEN_EREIGNIS) return postenAusEreignis(data.payload);
  const formular = FORMULAR.parse(body);
  const { CallbackSource: quelle } = formular;
  return quelle === KOSTEN_FORMULAR ? postenAusFormular(formular) : null;
}

export function parseKostenmeldung(body: unknown): Kostenmeldung | null {
  const posten = kostenpostenAus(body);
  if (posten === null) return null;
  const betraege = posten.flatMap(({ bein, betrag }) => {
    const kostenMikroUsd = mikroUsdAus(betrag);
    return bein === "" || kostenMikroUsd === null ? [] : [{ bein, kostenMikroUsd }];
  });
  return { betraege, fehlend: Math.max(posten.length, 1) - betraege.length };
}

export function parseLifecycleEvent(body: unknown): { status: unknown; diagnostics: Diagnose; gemeldetUm?: string } {
  const meldung = STATUSMELDUNG.parse(body);
  const dauerS = Number.parseInt(String(meldung.CallDuration), 10);
  return {
    status: meldung.CallStatus,
    diagnostics: {
      ...(Number.isNaN(dauerS) ? {} : { callDurationS: dauerS }),
      ...nurVorhandene({
        hangupCause: meldung.HangupCause,
        hangupSource: meldung.HangupSource,
        sipHangupCause: meldung.SipHangupCause,
      }),
    },
    ...nurVorhandene({ gemeldetUm: meldung.Timestamp }),
  };
}

export function parseSpeakOutcome(body: unknown): ReturnType<typeof parseSpeakEvent> {
  return parseSpeakEvent(body);
}

export const telnyxWebhookEvents = {
  parseLifecycleEvent,
  parseSpeakOutcome,
  parseCallControlEvent,
  parseWiedergabeStatus,
  parseKostenmeldung,
};
