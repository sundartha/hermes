import { z } from "zod";
import type { Verbindung } from "../db/arbeitsschritt.ts";
import { imMandantenArbeit } from "../db/im-mandanten-arbeit.ts";
import * as ops from "./state-ops.js";
import { MAX_NOTIFICATIONS, NUTZUNG_DB_FRIST_MS } from "../begriffe/eingang.ts";
import { newId } from "./zustand/grundlagen.js";
import { jetztDatum } from "../utils/eingang.ts";

const SPERRE_SQL = `SELECT pg_advisory_xact_lock(hashtext($1))`;
const MANDANT_SPERRE_SQL = `SELECT 1 FROM tenant WHERE id = $1 FOR KEY SHARE`;
const LESEN_SQL = `SELECT id, call_id AS "callId", text, type, done, created_at AS "createdAt" FROM action_item
  WHERE tenant_id = $1 AND call_id = $2 ORDER BY seq`;
const MANDANT_PUNKTE_SQL = `SELECT id, call_id AS "callId", text, type, done, created_at AS "createdAt" FROM action_item
  WHERE tenant_id = $1 ORDER BY seq DESC`;
const MANDANT_MELDUNGEN_SQL = `SELECT id, title, body, call_id AS "callId", reason, at FROM notification
  WHERE tenant_id = $1 ORDER BY seq DESC`;
const ANLEGEN_SQL = `INSERT INTO action_item (id, tenant_id, call_id, text, type, done, created_at)
  SELECT $1, tenant_id, id, $2, $3, false, $4 FROM call WHERE id = $5 AND tenant_id = $6 FOR SHARE RETURNING id`;
const MELDUNG_ANLEGEN_SQL = `INSERT INTO notification (id, tenant_id, title, body, call_id, at, reason)
  SELECT $1, tenant_id, $2, $3, id, $4, $7 FROM call WHERE id = $5 AND tenant_id = $6 FOR SHARE ON CONFLICT (id) DO NOTHING RETURNING id`;
const UMSCHALTEN_SQL = `UPDATE action_item SET done = NOT done WHERE tenant_id = $1 AND id = $2
  RETURNING id, call_id AS "callId", text, type, done, created_at AS "createdAt"`;
const MELDUNG_KUERZEN_SQL = `DELETE FROM notification WHERE tenant_id = $1 AND id NOT IN
  (SELECT id FROM notification WHERE tenant_id = $1 ORDER BY seq DESC LIMIT $2)`;

const AUFGABEN = z.array(z.object({ id: z.string(), text: z.string() }).passthrough());
const MELDUNGEN = z.array(z.object({ id: z.string() }).passthrough());

type Zeile = z.infer<typeof AUFGABEN>[number];
type Meldungszeile = z.infer<typeof MELDUNGEN>[number];

interface Meldung {
  [schluessel: string]: unknown;
  id: string;
  title: string;
  body: string;
  at: string;
  reason?: string | null;
}

interface Aktionspunkt {
  [spalte: string]: unknown;
  id: string;
  callId: string;
  text: string;
  type: string;
  done: boolean;
  createdAt: string;
}

interface Anruf {
  tenantId: string;
  callId: string;
}

interface Abhaengigkeiten {
  runner: { withClient: <T>(arbeit: (client: Verbindung) => Promise<T>) => Promise<T> };
  schreiber: Abhaengigkeiten["runner"];
  findeAnrufZuKennung: (client: Verbindung, kennung: string) => Promise<Anruf | null>;
}

interface Angelegt {
  item: Zeile;
  duplicate?: boolean;
}

const aktionspunktSchluessel: (text: string) => string = ops.actionItemKey;

export function neuerAktionspunkt(callId: string, { text, type }: { text: string; type: string }): Aktionspunkt {
  return { id: newId("ai"), callId, text, type, done: false, createdAt: jetztDatum().toISOString() };
}

function neueBenachrichtigung({ title, body, reason = null }: { title: string; body: string; reason?: string | null | undefined }): Meldung {
  return { id: newId("nt"), title, body, reason, at: jetztDatum().toISOString() };
}

async function meldungEinfuegen(client: Verbindung, anruf: Anruf, meldung: Meldung): Promise<boolean> {
  await client.query(MANDANT_SPERRE_SQL, [anruf.tenantId]);
  const { rows } = await client.query(MELDUNG_ANLEGEN_SQL, [meldung.id, meldung.title, meldung.body, meldung.at, anruf.callId, anruf.tenantId, meldung.reason ?? null]);
  await client.query(MELDUNG_KUERZEN_SQL, [anruf.tenantId, MAX_NOTIFICATIONS]);
  return rows.length > 0;
}

export async function einfuegen(client: Verbindung, anruf: Anruf, item: Aktionspunkt): Promise<{ zeile: Zeile | null; angelegt?: boolean }> {
  await client.query(SPERRE_SQL, [anruf.callId]);
  const vorhanden = AUFGABEN.parse((await client.query(LESEN_SQL, [anruf.tenantId, anruf.callId])).rows);
  const schluessel = aktionspunktSchluessel(item.text);
  const gleich = vorhanden.find((zeile) => aktionspunktSchluessel(zeile.text) === schluessel);
  if (gleich) return { zeile: gleich };
  const { rows } = await client.query(ANLEGEN_SQL, [item.id, item.text, item.type, item.createdAt, anruf.callId, anruf.tenantId]);
  return { zeile: null, angelegt: rows.length > 0 };
}

interface AktionspunkteSql {
  benachrichtigen: (eingabe: { title: string; body: string; callId: string; reason?: string | null }) => Promise<void>;
  umschalten: (tenantId: string, id: string) => Promise<Zeile | null>;
  anlegen: (callId: string, eingabe: { text: string; type: string }) => Promise<Angelegt | null>;
  aufgabenLesen: (tenantId: string) => Promise<Zeile[]>;
  meldungenLesen: (tenantId: string) => Promise<Meldungszeile[]>;
}

export function macheAktionspunkteSql({ runner, schreiber, findeAnrufZuKennung }: Abhaengigkeiten): AktionspunkteSql {
  const amAnruf = <T>(callId: string, arbeit: (client: Verbindung, anruf: Anruf) => Promise<T>): Promise<T | null> =>
    schreiber.withClient(async (client) => {
      const anruf = await findeAnrufZuKennung(client, callId);
      return anruf ? arbeit(client, anruf) : null;
    });
  const amMandanten = (tenantId: string, sql: string): Promise<unknown[]> =>
    runner.withClient((client) => imMandantenArbeit(client, { tenantId, fristMs: NUTZUNG_DB_FRIST_MS }, async () => (await client.query(sql, [tenantId])).rows));
  return {
    benachrichtigen: async ({ title, body, callId, reason }: { title: string; body: string; callId: string; reason?: string | null }) => {
      const meldung = neueBenachrichtigung({ title, body, reason });
      await amAnruf(callId, (client, anruf) => imMandantenArbeit(client, { tenantId: anruf.tenantId, fristMs: NUTZUNG_DB_FRIST_MS }, () => meldungEinfuegen(client, anruf, meldung)));
    },
    umschalten: (tenantId: string, id: string) =>
      schreiber.withClient((client) =>
        imMandantenArbeit(client, { tenantId, fristMs: NUTZUNG_DB_FRIST_MS }, async () => AUFGABEN.parse((await client.query(UMSCHALTEN_SQL, [tenantId, id])).rows)[0] ?? null)),
    anlegen: (callId: string, eingabe: { text: string; type: string }) =>
      amAnruf(callId, (client, anruf) =>
        imMandantenArbeit(client, { tenantId: anruf.tenantId, fristMs: NUTZUNG_DB_FRIST_MS }, async (): Promise<Angelegt | null> => {
          const neu = neuerAktionspunkt(callId, eingabe);
          const ergebnis = await einfuegen(client, anruf, neu);
          if (ergebnis.zeile) return { item: ergebnis.zeile, duplicate: true };
          return ergebnis.angelegt ? { item: neu, duplicate: false } : null;
        })),
    aufgabenLesen: async (tenantId: string) => AUFGABEN.parse(await amMandanten(tenantId, MANDANT_PUNKTE_SQL)),
    meldungenLesen: async (tenantId: string) => MELDUNGEN.parse(await amMandanten(tenantId, MANDANT_MELDUNGEN_SQL)),
  };
}
