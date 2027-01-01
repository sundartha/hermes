import { z } from "zod";

import type { anrufdaten } from "../anrufdaten/eingang.ts";
import { type GespeicherterAnruf, MAX_NOTIFICATIONS, NUTZUNG_DB_FRIST_MS } from "../begriffe/eingang.ts";
import { findeAnrufZuKennung, imMandantenArbeit, type leseVerbindung, newIdImZustand as newId } from "../store/eingang.js";
import { jetztDatum } from "../utils/eingang.ts";

const SPERRE_SQL = `SELECT pg_advisory_xact_lock(hashtext($1))`;
const MANDANT_SPERRE_SQL = `SELECT 1 FROM tenant WHERE id = $1 FOR KEY SHARE`;
const LESEN_SQL = `SELECT id, call_id AS "callId", text, type, done, created_at AS "createdAt" FROM action_item
  WHERE tenant_id = $1 AND call_id = $2 ORDER BY seq`;
const MANDANT_PUNKTE_SQL = `SELECT id, call_id AS "callId", text, type, done, created_at AS "createdAt" FROM action_item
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

type Zeile = z.infer<typeof AUFGABEN>[number];
type Laeufer = typeof leseVerbindung;
type Verbindung = Parameters<Parameters<Laeufer["withClient"]>[0]>[0];
type Anruf = Pick<GespeicherterAnruf, "id" | "tenantId">;
type ZusammenfassungSchreiben = typeof anrufdaten.zusammenfassungSchreiben;
type Zusammenfassung = Parameters<ZusammenfassungSchreiben>[1] & { actionItems: string[] };
type Meldungsbezug = { callId?: string | null; reason?: string | null } | string | null | undefined;

interface Meldung {
  id: string;
  title: string;
  body: string;
  at: string;
  reason: string | null;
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

export interface Abhaengigkeiten {
  lesend: Laeufer;
  schreibend: Laeufer;
  zusammenfassungSchreiben: ZusammenfassungSchreiben;
}

interface Angelegt {
  item: Zeile;
  duplicate: boolean;
}

export interface Aufgabenablage {
  aufgabenLesen: (tenantId: string) => Promise<Zeile[]>;
  addActionItem: (callId: string, text: string, type?: string) => Promise<Angelegt | null>;
  toggleActionItem: (tenantId: string, id: string) => Promise<Zeile | null>;
  addNotification: (title: string, body: string, bezug: Meldungsbezug) => Promise<void>;
  zusammenfassungAbschliessen: (callId: string, zusammenfassung: Zusammenfassung) => Promise<boolean>;
}

const SATZZEICHEN_AM_ENDE = /[.,;:!?\s]+$/;

export function actionItemKey(text: string | null | undefined): string {
  const einzeilig = (text ?? "").replace(/\s+/g, " ").trim();
  return einzeilig.toLowerCase().replace(SATZZEICHEN_AM_ENDE, "");
}

function neuerAktionspunkt(callId: string, { text, type }: { text: string; type: string }): Aktionspunkt {
  return { id: newId("ai"), callId, text, type, done: false, createdAt: jetztDatum().toISOString() };
}

async function meldungEinfuegen(client: Verbindung, { id: callId, tenantId }: Anruf, meldung: Meldung): Promise<void> {
  await client.query(MANDANT_SPERRE_SQL, [tenantId]);
  await client.query(MELDUNG_ANLEGEN_SQL, [meldung.id, meldung.title, meldung.body, meldung.at, callId, tenantId, meldung.reason]);
  await client.query(MELDUNG_KUERZEN_SQL, [tenantId, MAX_NOTIFICATIONS]);
}

async function aufgabeEinfuegen(client: Verbindung, { id: callId, tenantId }: Anruf, item: Aktionspunkt): Promise<Angelegt | null> {
  await client.query(SPERRE_SQL, [callId]);
  const vorhanden = AUFGABEN.parse((await client.query(LESEN_SQL, [tenantId, callId])).rows);
  const schluessel = actionItemKey(item.text);
  const gleich = vorhanden.find((zeile) => actionItemKey(zeile.text) === schluessel);
  if (gleich) return { item: gleich, duplicate: true };
  const { rows } = await client.query(ANLEGEN_SQL, [item.id, item.text, item.type, item.createdAt, callId, tenantId]);
  return rows.length > 0 ? { item, duplicate: false } : null;
}

export function macheAufgabenSql({ lesend, schreibend, zusammenfassungSchreiben }: Abhaengigkeiten): Aufgabenablage {
  const amAnruf = <T>(callId: string, arbeit: (client: Verbindung, anruf: Anruf) => Promise<T>): Promise<T | null> =>
    schreibend.withClient(async (client) => {
      const gefunden = await findeAnrufZuKennung(client, callId);
      if (!gefunden) return null;
      const anruf = { id: gefunden.callId, tenantId: gefunden.tenantId };
      return imMandantenArbeit(client, { tenantId: anruf.tenantId, fristMs: NUTZUNG_DB_FRIST_MS }, () => arbeit(client, anruf));
    });
  return {
    aufgabenLesen: (tenantId) =>
      lesend.withClient((client) =>
        imMandantenArbeit(client, { tenantId, fristMs: NUTZUNG_DB_FRIST_MS }, async () => AUFGABEN.parse((await client.query(MANDANT_PUNKTE_SQL, [tenantId])).rows))),
    addActionItem: (callId, text, type = "todo") =>
      amAnruf(callId, (client, anruf) => aufgabeEinfuegen(client, anruf, neuerAktionspunkt(callId, { text, type }))),
    toggleActionItem: (tenantId, id) =>
      schreibend.withClient((client) =>
        imMandantenArbeit(client, { tenantId, fristMs: NUTZUNG_DB_FRIST_MS }, async () => AUFGABEN.parse((await client.query(UMSCHALTEN_SQL, [tenantId, id])).rows)[0] ?? null)),
    async addNotification(title, body, bezug) {
      const { callId, reason = null } = bezug !== null && typeof bezug === "object" ? bezug : { callId: bezug };
      if (!callId) throw new Error("Meldung braucht eine Anrufkennung");
      const meldung = { id: newId("nt"), title, body, reason, at: jetztDatum().toISOString() };
      await amAnruf(callId, (client, anruf) => meldungEinfuegen(client, anruf, meldung));
    },
    zusammenfassungAbschliessen: (callId, { actionItems, ...zusammenfassung }) =>
      zusammenfassungSchreiben(callId, zusammenfassung, async (client, { tenantId }) => {
        for (const text of actionItems) await aufgabeEinfuegen(client, { id: callId, tenantId }, neuerAktionspunkt(callId, { text, type: "todo" }));
      }),
  };
}
