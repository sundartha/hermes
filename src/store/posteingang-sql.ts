import * as ops from "./state-ops.js";
import { fehlerText } from "../utils/fehler-text.ts";
import { benachrichtigungHinzufuegen, type EinstellungenZustand } from "./zustand/einstellungen.ts";
import { MAX_NOTIFICATIONS } from "../begriffe/speicher.ts";
import { BOOTSTRAP_TENANT_ID } from "../begriffe/mandant.ts";
import { inMandantTransaktion } from "./nutzung-pg.js";
import { newId } from "./zustand/grundlagen.js";
import { jetztDatum } from "../utils/zeitquelle.ts";

const KONTEXT_SQL = `SELECT set_config('app.current_tenant', $1, false)`;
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
const MELDUNG_OHNE_ANRUF_NACHSCHREIBEN_SQL = `INSERT INTO notification (id, tenant_id, title, body, call_id, at, reason)
  SELECT $1, id, $2, $3, NULL, $4, $6 FROM tenant WHERE id = $5 ON CONFLICT (id) DO NOTHING`;
const UMSCHALTEN_SQL = `UPDATE action_item SET done = NOT done WHERE tenant_id = $1 AND id = $2
  RETURNING id, call_id AS "callId", text, type, done, created_at AS "createdAt"`;
const MELDUNG_DA_SQL = `SELECT 1 FROM notification WHERE id = $1 AND tenant_id = $2`;
const MELDUNG_KUERZEN_SQL = `DELETE FROM notification WHERE tenant_id = $1 AND id NOT IN
  (SELECT id FROM notification WHERE tenant_id = $1 ORDER BY seq DESC LIMIT $2)`;

interface Zeile {
  id: string;
  text: string;
  [spalte: string]: unknown;
}

export interface Client {
  query: (sql: string, werte?: unknown[]) => Promise<{ rows: Zeile[] }>;
}

interface Meldung {
  [schluessel: string]: unknown;
  id: string;
  title: string;
  body: string;
  at: string;
  callId?: string | null;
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

interface Zustand extends EinstellungenZustand {
  notifications: Meldung[];
}

interface Anruf {
  tenantId: string;
  callId: string;
}

type Einreihen = <T>(arbeit: (client: Client) => Promise<T>) => Promise<T>;

interface Abhaengigkeiten {
  runner: { withClient: <T>(arbeit: (client: Client) => Promise<T>) => Promise<T> };
  einreihen: Einreihen;
  schluesselZu: (client: Client, callId: string) => Promise<Anruf | null | undefined>;
}

type InTransaktion = <T>(client: Client, tenantId: string, arbeit: () => Promise<T>) => Promise<T>;

const inTransaktion: InTransaktion = inMandantTransaktion;

interface Angelegt {
  item: Zeile;
  duplicate?: boolean;
}

const aktionspunktSchluessel: (text: string) => string = ops.actionItemKey;

const inDatenbank = new WeakSet<object>();

export function inDatenbankMerken(eintraege: Meldung[]): void {
  for (const eintrag of eintraege) inDatenbank.add(eintrag);
}

async function nurGeschriebene(client: Client, eintraege: Meldung[], { sql, tenantId }: { sql: string; tenantId: string }): Promise<Meldung[]> {
  const da: Meldung[] = [];
  for (const eintrag of eintraege) {
    if ((await client.query(sql, [eintrag.id, tenantId])).rows.length) da.push(eintrag);
  }
  return da;
}

async function ausstehendeSchreiben(client: Client, tenantId: string, meldungen: Meldung[]): Promise<Meldung[]> {
  for (const meldung of meldungen.toReversed()) {
    await client.query(MELDUNG_OHNE_ANRUF_NACHSCHREIBEN_SQL, [meldung.id, meldung.title, meldung.body, meldung.at, tenantId, meldung.reason ?? null]);
  }
  await client.query(MELDUNG_KUERZEN_SQL, [tenantId, MAX_NOTIFICATIONS]);
  return nurGeschriebene(client, meldungen, { sql: MELDUNG_DA_SQL, tenantId });
}

export async function offenesPosteingangSchreiben(client: Client, state: Zustand): Promise<Error | null> {
  const offen = state.notifications.filter((meldung) => meldung.callId == null && !inDatenbank.has(meldung));
  if (!offen.length) return null;
  try {
    inDatenbankMerken(await inTransaktion(client, BOOTSTRAP_TENANT_ID, () => ausstehendeSchreiben(client, BOOTSTRAP_TENANT_ID, offen)));
    return null;
  } catch (fehler) {
    console.error("[pg] Posteingang speichern fehlgeschlagen:", fehlerText(fehler));
    return fehler instanceof Error ? fehler : new Error(String(fehler));
  }
}

async function imVorgang<T>(client: Client, arbeit: () => Promise<T>): Promise<T> {
  await client.query("BEGIN");
  try {
    const ergebnis = await arbeit();
    await client.query("COMMIT");
    return ergebnis;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  }
}

function neuerAktionspunkt(callId: string, { text, type }: { text: string; type: string }): Aktionspunkt {
  return { id: newId("ai"), callId, text, type, done: false, createdAt: jetztDatum().toISOString() };
}

async function einfuegen(client: Client, anruf: Anruf, item: Aktionspunkt): Promise<{ zeile: Zeile | null; angelegt?: boolean }> {
  await client.query(SPERRE_SQL, [anruf.callId]);
  const { rows: vorhanden } = await client.query(LESEN_SQL, [anruf.tenantId, anruf.callId]);
  const schluessel = aktionspunktSchluessel(item.text);
  const gleich = vorhanden.find((zeile) => aktionspunktSchluessel(zeile.text) === schluessel);
  if (gleich) return { zeile: gleich };
  const { rows } = await client.query(ANLEGEN_SQL, [item.id, item.text, item.type, item.createdAt, anruf.callId, anruf.tenantId]);
  return { zeile: null, angelegt: rows.length > 0 };
}

async function meldungEinfuegen(client: Client, anruf: Anruf, meldung: Meldung): Promise<boolean> {
  await client.query(KONTEXT_SQL, [anruf.tenantId]);
  await client.query(MANDANT_SPERRE_SQL, [anruf.tenantId]);
  const { rows } = await client.query(MELDUNG_ANLEGEN_SQL, [meldung.id, meldung.title, meldung.body, meldung.at, anruf.callId, anruf.tenantId, meldung.reason ?? null]);
  await client.query(MELDUNG_KUERZEN_SQL, [anruf.tenantId, MAX_NOTIFICATIONS]);
  return rows.length > 0;
}

interface AktionspunkteSql {
  benachrichtigen: (state: Zustand, eingabe: { title: string; body: string; callId: string; reason?: string | null }) => Promise<void>;
  umschalten: (tenantId: string, id: string) => Promise<Zeile | null>;
  anlegen: (callId: string, eingabe: { text: string; type: string }) => Promise<Angelegt | null>;
  mandantLesen: (tenantId: string) => Promise<{ actionItems: Zeile[]; notifications: Zeile[] }>;
  lesen: (callId: string) => Promise<Zeile[]>;
}

export function macheAktionspunkteSql({ runner, einreihen, schluesselZu }: Abhaengigkeiten): AktionspunkteSql {
  const amAnruf = async <T>(client: Client, callId: string, arbeit: (anruf: Anruf) => Promise<T>): Promise<T | null> => {
    const anruf = await schluesselZu(client, callId);
    return anruf ? arbeit(anruf) : null;
  };
  return {
    benachrichtigen: async (state: Zustand, { title, body, callId, reason }: { title: string; body: string; callId: string; reason?: string | null }) => {
      benachrichtigungHinzufuegen(state, { title, body, callId, reason: reason ?? null });
      const meldung = state.notifications[0];
      if (!meldung) return;
      const verwerfen = () => state.notifications.splice(state.notifications.indexOf(meldung), 1);
      try {
        const angelegt = await einreihen((client) =>
          amAnruf(client, callId, (anruf) => imVorgang(client, () => meldungEinfuegen(client, anruf, meldung))));
        if (!angelegt) verwerfen();
      } catch (err) {
        verwerfen();
        throw err;
      }
    },
    umschalten: (tenantId: string, id: string) =>
      runner.withClient((client) =>
        inTransaktion(client, tenantId, async () => (await client.query(UMSCHALTEN_SQL, [tenantId, id])).rows[0] ?? null)),
    anlegen: (callId: string, eingabe: { text: string; type: string }) =>
      runner.withClient((client) =>
        amAnruf(client, callId, (anruf) =>
          inTransaktion(client, anruf.tenantId, async (): Promise<Angelegt | null> => {
            const neu = neuerAktionspunkt(callId, eingabe);
            const ergebnis = await einfuegen(client, anruf, neu);
            if (ergebnis.zeile) return { item: ergebnis.zeile, duplicate: true };
            return ergebnis.angelegt ? { item: neu, duplicate: false } : null;
          }))),
    mandantLesen: (tenantId: string) =>
      runner.withClient((client) =>
        inTransaktion(client, tenantId, async () => {
          const { rows: actionItems } = await client.query(MANDANT_PUNKTE_SQL, [tenantId]);
          const { rows: notifications } = await client.query(MANDANT_MELDUNGEN_SQL, [tenantId]);
          return { actionItems, notifications };
        })),
    lesen: (callId: string) =>
      runner.withClient(async (client) =>
        (await amAnruf(client, callId, (anruf) =>
          inTransaktion(client, anruf.tenantId, async () => (await client.query(LESEN_SQL, [anruf.tenantId, anruf.callId])).rows))) ?? []),
  };
}
