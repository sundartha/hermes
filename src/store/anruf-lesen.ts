import { z } from "zod";

import { ANRUF_AKTIV, BESTAETIGTE_ZEITZONE_SPALTEN, type GespeicherterAnruf, type Transkriptzeile } from "../begriffe/eingang.ts";
import type { Verbindung } from "../db/arbeitsschritt.ts";
import { imMandantenArbeit } from "../db/im-mandanten-arbeit.ts";
import type { Leser } from "../db/ueber-alle-kunden.ts";
import { fehlerText } from "../utils/eingang.ts";
import { anrufAusSpalten, leseAnrufzeile, type Anrufzeile } from "./anruf-aus-zeile.ts";
import { findeAnrufZuKennung } from "./anruf-finden.ts";
import { anlegenAbwarten, lesefristMs } from "./lesefrist.ts";
import type { Schreibreihe } from "./schreibreihe.ts";
import type { Runner } from "./schreibvorgaenge.ts";
import type { WacheRegister } from "./wache-register.ts";
import { mitZeitgrenze as zeitgrenze } from "./webhook-zustellung.js";

const ACTIVE_CALL_BY_ID_SQL = `SELECT * FROM call WHERE id = $1 AND status = $2`;
const CALL_ZEILE_SQL = `SELECT * FROM call WHERE id = $1`;
const CALL_DES_KUNDEN_SQL = `SELECT * FROM call WHERE tenant_id = $2 AND (id = $1 OR twilio_sid = $1) ORDER BY (id = $1) DESC, id LIMIT 1`;
const SEGMENTE_SQL = `SELECT * FROM transcript_segment WHERE call_id = $1 ORDER BY id ASC`;
const PUNKTE_SQL = `SELECT * FROM action_item WHERE call_id = $1 ORDER BY seq DESC`;
const LESEFEHLER = "[pg] leseCall fehlgeschlagen:";

export const ANSICHT_SPALTEN: readonly string[] = [
  "id", "tenant_id", "twilio_sid", "direction", "from_e164", "to_e164", "goal", "opening_line", "opening_line_sha256",
  "briefing", "constraints", "context", "mandate", "caller_name", "language", "language_explicit", "recipient_name",
  "max_duration_s", "minutenfaktor", "requested_by", "provider", "status", "started_at", "answered_at", "answered_unclear_reason", "ended_at",
  "appointment_date", "appointment_time", "amount", "currency", ...BESTAETIGTE_ZEITZONE_SPALTEN, "menu_only", "auswertung", "summary",
  "failure_reason", "billed_at", "call_control_id", "assistant_id", "callee_is_owner", "caller_is_owner",
  "elevenlabs_conversation_id", "sip_call_id", "result", "objective_achieved", "consults", "lookup_log",
  "no_speech_streak", "consult_polled_at_ms", "from_actual_e164", "from_source", "el_detector_counts",
];

const SEGMENTZEILEN = z.array(z.object({ call_id: z.string(), role: z.string(), text: z.string(), at: z.string() }));
const PUNKTZEILEN = z.array(z.object({ id: z.string(), call_id: z.string().nullable() }));

type Laeufer = Runner<[client: Verbindung]>;
type MitZeitgrenze = <T>(runner: Laeufer, transaktion: { arbeit: (client: Verbindung) => Promise<T>; nurFrist: true }) => Promise<T>;

const mitZeitgrenze: MitZeitgrenze = zeitgrenze;

interface NurUnter {
  mandant: string;
}

interface Abhaengigkeiten {
  runner: Laeufer;
  wache: WacheRegister;
  schreibreihe: Pick<Schreibreihe, "abwarten">;
}

interface Leseart {
  client?: Verbindung;
  inReihe?: boolean;
  nurUnter?: NurUnter | undefined;
}

type Gelesen = Promise<GespeicherterAnruf | null>;

interface AnrufSuche {
  attachActiveCallRow: (callId: string) => Gelesen;
  attachActiveCallImMandanten: (callId: string, mandant: string) => Gelesen;
  leseAnruf: (id: string, nurUnter?: NurUnter) => Gelesen;
  leseAnrufMitClient: (id: string, client: Verbindung) => Gelesen;
  leseAnrufInReihe: (id: string) => Gelesen;
  leseAnrufUngebunden: (id: string) => Gelesen;
  leseAnrufAusDatenbank: (id: string) => Gelesen;
}

function anhaengen<Wert>(jeAnruf: Map<string, Wert[]>, callId: string, wert: Wert): void {
  const bisher = jeAnruf.get(callId);
  if (bisher) bisher.push(wert);
  else jeAnruf.set(callId, [wert]);
}

function transkriptJeAnruf(segmente: unknown[]): Map<string, Transkriptzeile[]> {
  const jeAnruf = new Map<string, Transkriptzeile[]>();
  for (const { call_id: callId, role, text, at } of SEGMENTZEILEN.parse(segmente)) anhaengen(jeAnruf, callId, { role, text, at });
  return jeAnruf;
}

function punkteJeAnruf(punkteNeuesteZuerst: unknown[]): Map<string, string[]> {
  const jeAnruf = new Map<string, string[]>();
  for (const { call_id: callId, id } of PUNKTZEILEN.parse(punkteNeuesteZuerst).reverse()) {
    if (callId !== null) anhaengen(jeAnruf, callId, id);
  }
  return jeAnruf;
}

function mitVerlauf(segmente: unknown[], punkte: unknown[]): (zeile: Anrufzeile) => GespeicherterAnruf {
  const transkripte = transkriptJeAnruf(segmente);
  const kennungen = punkteJeAnruf(punkte);
  return (zeile) =>
    anrufAusSpalten(zeile, { transcript: transkripte.get(zeile.id) ?? [], actionItemIds: kennungen.get(zeile.id) ?? [] });
}

export function zeilenZuAnrufen(anrufe: unknown[], segmente: unknown[], punkte: unknown[]): GespeicherterAnruf[] {
  return anrufe.map(leseAnrufzeile).map(mitVerlauf(segmente, punkte));
}

async function verlaufLesen(client: Leser<unknown>, zeile: Anrufzeile): Promise<GespeicherterAnruf> {
  const { rows: segmente } = await client.query(SEGMENTE_SQL, [zeile.id]);
  const { rows: punkte } = await client.query(PUNKTE_SQL, [zeile.id]);
  return mitVerlauf(segmente, punkte)(zeile);
}

export const anrufAusZeile = (client: Leser<unknown>, zeile: unknown): Promise<GespeicherterAnruf> =>
  verlaufLesen(client, leseAnrufzeile(zeile));

async function ersteZeile(client: Verbindung, sql: string, werte: unknown[]): Promise<Anrufzeile | null> {
  const { rows } = await client.query(sql, werte);
  return rows.length > 0 ? leseAnrufzeile(rows[0]) : null;
}

async function ersterAnruf(client: Verbindung, sql: string, werte: unknown[]): Gelesen {
  const zeile = await ersteZeile(client, sql, werte);
  return zeile && verlaufLesen(client, zeile);
}

export function wacheNachLesen(
  wache: WacheRegister,
  { callId, nurUnter }: { callId: string; nurUnter?: NurUnter | undefined },
  gelesen: GespeicherterAnruf | null,
): void {
  if (gelesen) {
    if (gelesen.status !== ANRUF_AKTIV) wache.beenden(callId);
  } else if (!nurUnter || wache.mandantVon(callId) === nurUnter.mandant) wache.austragenWennBestaetigt(callId);
}

async function mitMeldung<T>(meldung: string, arbeit: () => Promise<T>): Promise<T> {
  try {
    return await arbeit();
  } catch (err) {
    console.error(meldung, fehlerText(err));
    throw err;
  }
}

function macheUebernahme({ runner, wache }: Abhaengigkeiten): Pick<AnrufSuche, "attachActiveCallRow" | "attachActiveCallImMandanten"> {
  async function uebernehmen(client: Verbindung, zeile: Anrufzeile): Promise<GespeicherterAnruf> {
    const anruf = await verlaufLesen(client, zeile);
    wache.eintragen(anruf, true);
    return anruf;
  }

  return {
    attachActiveCallRow: (callId) =>
      mitMeldung("[pg] attachActiveCall fehlgeschlagen:", () =>
        runner.withClient(async (client) => {
          const gefunden = await findeAnrufZuKennung(client, callId);
          if (!gefunden) return null;
          return imMandantenArbeit(client, { tenantId: gefunden.tenantId }, async () => {
            const zeile = await ersteZeile(client, ACTIVE_CALL_BY_ID_SQL, [callId, ANRUF_AKTIV]);
            return zeile && uebernehmen(client, zeile);
          });
        }),
      ),
    attachActiveCallImMandanten: (callId, mandant) =>
      mitMeldung("[pg] attachActiveCall im Mandanten fehlgeschlagen:", () =>
        runner.withClient((client) =>
          imMandantenArbeit(client, { tenantId: mandant }, async () => {
            const zeile = await ersteZeile(client, CALL_ZEILE_SQL, [callId]);
            if (!zeile) return null;
            if (zeile.status === ANRUF_AKTIV) return uebernehmen(client, zeile);
            wache.beenden(zeile.id);
            return null;
          }),
        ),
      ),
  };
}

const anrufDesKundenLesen = (client: Verbindung, { id, mandant, fristMs }: { id: string; mandant: string; fristMs: number | undefined }): Gelesen =>
  imMandantenArbeit(client, { tenantId: mandant, fristMs }, () => ersterAnruf(client, CALL_DES_KUNDEN_SQL, [id, mandant]));

async function anrufLesen(client: Verbindung, id: string, fristMs?: number): Gelesen {
  const gefunden = await findeAnrufZuKennung(client, id, { fristMs });
  if (!gefunden) return null;
  return imMandantenArbeit(client, { tenantId: gefunden.tenantId, fristMs }, () => ersterAnruf(client, CALL_ZEILE_SQL, [gefunden.callId]));
}

export function macheAnrufSuche(abhaengigkeiten: Abhaengigkeiten): AnrufSuche {
  const { runner, wache, schreibreihe } = abhaengigkeiten;

  function leseAusDatenbank(id: string, { client, inReihe = false, nurUnter }: Leseart = {}): Gelesen {
    const lesen = (verbindung: Verbindung, fristMs?: number): Gelesen =>
      nurUnter ? anrufDesKundenLesen(verbindung, { id, mandant: nurUnter.mandant, fristMs }) : anrufLesen(verbindung, id, fristMs);
    return mitMeldung(LESEFEHLER, async () => {
      if (!client && !inReihe) await anlegenAbwarten(schreibreihe, id);
      const gelesen = client
        ? await lesen(client)
        : await mitZeitgrenze(runner, { arbeit: (frisch) => lesen(frisch, lesefristMs()), nurFrist: true });
      wacheNachLesen(wache, { callId: id, nurUnter }, gelesen);
      return gelesen;
    });
  }

  return {
    ...macheUebernahme(abhaengigkeiten),
    leseAnruf: (id, nurUnter) => leseAusDatenbank(id, { nurUnter }),
    leseAnrufMitClient: (id, client) => leseAusDatenbank(id, { client }),
    leseAnrufInReihe: (id) => leseAusDatenbank(id, { inReihe: true }),
    leseAnrufUngebunden: (id) => leseAusDatenbank(id),
    leseAnrufAusDatenbank: (id) =>
      mitMeldung(LESEFEHLER, () => mitZeitgrenze(runner, { arbeit: (frisch) => anrufLesen(frisch, id), nurFrist: true })),
  };
}
