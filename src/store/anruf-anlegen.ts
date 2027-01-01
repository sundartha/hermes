import { z } from "zod";

import {
  type AnspruchAnfrage,
  type AnspruchErgebnis,
  type EingehendAnfrage,
  type GespeicherterAnruf,
  ANRUF_AKTIV,
  BESTAETIGTE_ZEITZONE_SPALTEN,
  DEFAULT_PROVIDER,
  NUTZUNG_DB_FRIST_MS,
  bestaetigteZeitzoneWerte,
} from "../begriffe/eingang.ts";
import { ohneZeitpunkt } from "../db/antwortfrist.ts";
import type { Verbindung } from "../db/arbeitsschritt.ts";
import { imMandantenArbeit } from "../db/im-mandanten-arbeit.ts";
import { macheAnrufAnlegenZuruecknehmen } from "./anruf-anlegen-zuruecknehmen.ts";
import { macheAnrufAnspruch } from "./anruf-anspruch-sql.ts";
import { zeilenZuAnrufen } from "./anruf-lesen.ts";
import { ENDE_NACHTRAG_SQL, ENDE_NACHTRAG_WERTE } from "./anrufe.js";
import { EIGENE_KENNUNG } from "./eigene-kennung.ts";
import { type NeuerAnruf, neuerAnruf } from "./neuer-anruf.ts";
import { anrufZaehlen, aufVerbindung } from "./nutzung-pg.js";
import type { Schreibreihe } from "./schreibreihe.ts";
import type { Runner, Schreibvorgaenge } from "./schreibvorgaenge.ts";
import type { WacheRegister } from "./wache-register.ts";

const ANLEGEN_SQL = `INSERT INTO call
         (id, tenant_id, stream_token, twilio_sid, direction, from_e164, to_e164, goal,
          briefing, constraints, caller_name, language, max_duration_s, requested_by,
          status, started_at, answered_at, ended_at, summary, provider,
          context, failure_reason, billed_at,
          call_control_id, assistant_id, mandate,
          telnyx_conversation_id, caller_turns, result,
          consults,
          elevenlabs_conversation_id, answered_unclear_reason,
          appointment_date, appointment_time, amount, currency,
          ${BESTAETIGTE_ZEITZONE_SPALTEN.join(", ")}, sip_call_id, opening_line, opening_line_sha256,
          lookup_log, callee_is_owner, inbox_entry_at, inbox_seen_at,
          from_actual_e164, from_source, cost_profile,
          el_detector_counts, webhook_anchors, el_bound_at, el_fallback_at,
          caller_is_owner, bridged_at, el_call_control_id, instanz,
          no_speech_streak, consult_polled_at_ms, language_explicit,
          recipient_name, minutenfaktor)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$33,$34,$35,$36,$37,$38,$39,$40,$41,$42,$43,$44,$45,$46,$47,$48,$49,$50,$51,$52,$53,$54,$55,$56,$57,$58,$59,$60,$61,$62)
       ON CONFLICT (id) DO NOTHING RETURNING status`;

const ANGELEGT = z.array(z.object({ status: z.string() }));

const alsJson = (wert: object | null): string | null => (wert ? JSON.stringify(wert) : null);

function auftragWerte(call: GespeicherterAnruf): unknown[] {
  return [
    call.id, call.tenantId, call.streamToken, call.twilioSid, call.direction, call.from, call.to, call.goal,
    call.briefing, call.constraints, call.callerName, call.language, call.maxDurationS, call.requestedBy,
    call.status, call.startedAt, call.answeredAt, call.endedAt, call.summary, call.provider ?? DEFAULT_PROVIDER,
    alsJson(call.context), call.failureReason, call.billedAt,
    call.callControlId, call.assistantId, alsJson(call.mandate),
  ];
}

function ergebnisWerte(call: GespeicherterAnruf): unknown[] {
  return [
    call.telnyxConversationId, call.callerTurns, alsJson(call.result),
    alsJson(call.consults),
    call.elevenlabsConversationId, call.answeredUnclearReason,
    call.appointmentDate, call.appointmentTime, call.amount, call.currency,
    ...bestaetigteZeitzoneWerte(call), call.sipCallId, call.openingLine, call.openingLineSha256,
    alsJson(call.lookupLog), call.calleeIsOwner, call.inboxEntryAt, call.inboxSeenAt,
  ];
}

function leitungWerte(call: GespeicherterAnruf): unknown[] {
  return [
    call.fromActualE164, call.fromSource, call.costProfile,
    alsJson(call.elDetectorCounts), call.webhookAnchors.length > 0 ? JSON.stringify(call.webhookAnchors) : null, call.elBoundAt, call.elFallbackAt,
    call.callerIsOwner, call.bridgedAt, call.elCallControlId, call.instanz,
    call.noSpeechStreak, call.consultPolledAtMs, call.languageExplicit,
    call.recipientName, call.minutenfaktor,
  ];
}

async function schreibeAnrufZeile(client: Verbindung, call: GespeicherterAnruf): Promise<string | null> {
  const { rows } = await client.query(ANLEGEN_SQL, [...auftragWerte(call), ...ergebnisWerte(call), ...leitungWerte(call)]);
  return ANGELEGT.parse(rows)[0]?.status ?? null;
}

async function anrufZeileAnlegen(client: Verbindung, call: GespeicherterAnruf, { laeufer }: Schreibvorgaenge): Promise<void> {
  const eingefuegt = await imMandantenArbeit(client, { tenantId: call.tenantId, fristMs: NUTZUNG_DB_FRIST_MS }, async () => {
    const status = await schreibeAnrufZeile(client, call);
    if (status === null) return false;
    if (status !== ANRUF_AKTIV) await client.query(ENDE_NACHTRAG_SQL, ENDE_NACHTRAG_WERTE(call));
    return true;
  });
  if (eingefuegt) await anrufZaehlen(laeufer(aufVerbindung(client)), call.tenantId);
}

const eigenerAnruf = (felder: object): NeuerAnruf => neuerAnruf({ ...felder, instanz: EIGENE_KENNUNG });

interface Abhaengigkeiten {
  runner: Runner<[client: Verbindung]>;
  schreiber: Runner<[client: Verbindung]>;
  wache: WacheRegister;
  schreibreihe: Schreibreihe;
  schreibvorgaenge: Schreibvorgaenge;
}

interface AnrufAnlegen {
  createCall: (felder: object) => NeuerAnruf;
  persistCall: (callId: string) => Promise<void>;
  beanspruecheAnruf: (anfrage: AnspruchAnfrage) => Promise<AnspruchErgebnis<NeuerAnruf>>;
  beanspruecheEingehend: (anfrage: EingehendAnfrage) => Promise<NeuerAnruf | null>;
}

export function macheAnrufAnlegen({ runner, schreiber, wache, schreibreihe, schreibvorgaenge }: Abhaengigkeiten): AnrufAnlegen {
  const neuAngelegte = new Map<string, NeuerAnruf>();
  const zuruecknehmen = macheAnrufAnlegenZuruecknehmen(schreiber);
  const { beanspruecheAnruf, beanspruecheEingehend } = macheAnrufAnspruch({
    runner: schreiber,
    zeilenZuAnrufen,
    schreibeAnrufZeile,
    baueAnruf: eigenerAnruf,
    uebernehme: (call) => {
      wache.eintragen(call, true);
      return { gezaehlt: ohneZeitpunkt(() => anrufZaehlen(schreiber, call.tenantId)) };
    },
    zuruecknehmen,
    schreibeJeAnruf: schreibreihe.schreibeJeAnruf,
    meldeVerlust: schreibvorgaenge.meldeVerlust,
  });

  async function bestaetigen(callId: string, tenantId: string | undefined): Promise<void> {
    try {
      await schreibreihe.bestaetige(callId);
      wache.bestaetigen(callId);
    } catch (fehler) {
      wache.austragen(callId);
      if (tenantId) await zuruecknehmen({ id: callId, tenantId });
      throw fehler;
    }
  }

  return {
    createCall(felder) {
      const call = eigenerAnruf(felder);
      wache.eintragen(call, false);
      neuAngelegte.set(call.id, call);
      schreibreihe.beginne(call.id, () => runner.withClient((client) => anrufZeileAnlegen(client, call, schreibvorgaenge)));
      return call;
    },
    persistCall(callId) {
      const tenantId = wache.mandantVon(callId);
      wache.nachfuehren(neuAngelegte.get(callId));
      neuAngelegte.delete(callId);
      return schreibvorgaenge.merke(bestaetigen(callId, tenantId), callId);
    },
    beanspruecheAnruf: (anfrage) => schreibvorgaenge.merke(beanspruecheAnruf(anfrage)),
    beanspruecheEingehend,
  };
}
