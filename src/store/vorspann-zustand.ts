import { z } from "zod";

import type { Verbindung } from "../db/arbeitsschritt.ts";
import { imMandantenArbeit } from "../db/im-mandanten-arbeit.ts";
import { MS_PER_SECOND } from "../utils/eingang.ts";
import type { Anweisung } from "./im-mandanten.ts";
import { jeKundeMitFaelligem, wirfGesammelt } from "./kunde-mit-faelligem.ts";

interface Laeufer {
  withClient: <T>(arbeit: (client: Verbindung) => Promise<T>) => Promise<T>;
}

interface Ref {
  tenantId: string;
  callId: string;
}

interface Vorspannzeile {
  calleeId: string | null;
  token: string;
  text: string;
  stand: Record<string, number>;
  aufgelegt: string[];
  abgehoben: boolean;
  elBeinId: string | null | undefined;
}

type NeueZeile = Ref & Pick<Vorspannzeile, "token" | "text"> & Partial<Pick<Vorspannzeile, "calleeId" | "stand" | "aufgelegt" | "abgehoben">> & { ttlMs: number };

export interface VorspannZustandAblage {
  anlegen: (zeile: NeueZeile) => Promise<void>;
  raeumeAbgelaufene: () => Promise<void>;
  leseText: (ref: Ref) => Promise<string | undefined>;
  loesche: (ref: Ref) => Promise<void>;
  lade: (ref: Ref) => Promise<Vorspannzeile | undefined>;
  setzeCallee: (ref: Ref & { calleeId: string | undefined }) => Promise<string | null | undefined>;
  beanspruecheAbgehoben: (ref: Ref) => Promise<boolean>;
  beanspruecheMarke: (ref: Ref & { marke: string | undefined; ms: number }) => Promise<Record<string, number> | undefined>;
  entnimm: (ref: Ref) => Promise<Vorspannzeile | undefined>;
  speichere: (ref: Ref & { stand: Record<string, number>; aufgelegt?: string[] | undefined }) => Promise<void>;
  legeAufgelegtAn: (ref: Ref & { bein: string | null | undefined }) => Promise<boolean>;
}

const STAND = z.record(z.string(), z.number());
const TEXTE = z.array(z.object({ text: z.string() }));
const ANGERUFENE = z.array(z.object({ callee_id: z.string().nullable() }));
const STAENDE = z.array(z.object({ stand: STAND }));
const ANSPRUCH = z.tuple([z.object({ beansprucht: z.boolean() })]);
const ZEILEN = z.array(
  z.object({
    callee_id: z.string().nullable(),
    token: z.string(),
    text: z.string(),
    stand: STAND,
    aufgelegt: z.array(z.string()),
    abgehoben: z.boolean(),
    el_bein_id: z.string().nullish(),
  }),
);

const ABGELAUFENE_LOESCHEN_SQL = `DELETE FROM vorspann_zustand WHERE expires_at <= now()`;
const AUFRAEUMEN = {
  name: "vorspann-aufraeumen",
  suche: "SELECT call_id AS id, tenant_id FROM vorspann_zustand WHERE expires_at <= now()",
  schreiben: "DELETE FROM vorspann_zustand WHERE tenant_id = $1 AND call_id = ANY($2::text[]) AND expires_at <= now() RETURNING call_id AS id",
};
const ANLEGEN_SQL = `INSERT INTO vorspann_zustand (call_id, tenant_id, token, text, expires_at, callee_id, stand, aufgelegt, abgehoben)
  VALUES ($1, $2, $3, $4, now() + make_interval(secs => $5), $6, $7::jsonb, $8::jsonb, $9)`;
const TEXT_SQL = `SELECT text FROM vorspann_zustand WHERE call_id = $1 AND expires_at > now()`;
const LOESCHEN_SQL = `DELETE FROM vorspann_zustand WHERE call_id = $1`;
const LADEN_SQL = `SELECT callee_id, token, text, stand, aufgelegt, abgehoben,
  (SELECT el_call_control_id FROM call WHERE id = $1) AS el_bein_id FROM vorspann_zustand WHERE call_id = $1`;
const CALLEE_SQL = `UPDATE vorspann_zustand SET callee_id = COALESCE(callee_id, $2) WHERE call_id = $1 RETURNING callee_id`;
const ABGEHOBEN_SQL = `UPDATE vorspann_zustand SET abgehoben = true WHERE call_id = $1 AND NOT abgehoben RETURNING call_id`;
const MARKE_SQL = `UPDATE vorspann_zustand SET stand = stand || jsonb_build_object($2::text, $3::bigint)
  WHERE call_id = $1 AND NOT stand ? $2::text RETURNING stand`;
const ENTNEHMEN_SQL = `DELETE FROM vorspann_zustand WHERE call_id = $1 RETURNING callee_id, token, text, stand, aufgelegt, abgehoben`;
const SPEICHERN_SQL = `UPDATE vorspann_zustand SET stand = $2::jsonb || stand, aufgelegt = COALESCE($3::jsonb, aufgelegt) WHERE call_id = $1`;
const AUFGELEGT_ANLEGEN_SQL = `WITH alt AS (SELECT aufgelegt ? $2::text AS schon FROM vorspann_zustand WHERE call_id = $1 FOR UPDATE),
  neu AS (UPDATE vorspann_zustand SET aufgelegt = aufgelegt || to_jsonb($2::text) WHERE call_id = $1 AND NOT aufgelegt ? $2::text RETURNING call_id)
  SELECT NOT COALESCE((SELECT schon FROM alt), false) AS beansprucht`;

const ersteZeile = (zeilen: unknown[]): Vorspannzeile | undefined => {
  const [zeile] = ZEILEN.parse(zeilen);
  return zeile && { calleeId: zeile.callee_id, token: zeile.token, text: zeile.text, stand: zeile.stand, aufgelegt: zeile.aufgelegt, abgehoben: zeile.abgehoben, elBeinId: zeile.el_bein_id };
};

export function makePostgresVorspannZustand({ runner, schreiber }: { runner: Laeufer; schreiber: Laeufer }): VorspannZustandAblage {
  const imMandanten = (tenantId: string, anweisungen: Anweisung[]) =>
    schreiber.withClient((client) =>
      imMandantenArbeit(client, { tenantId }, async () => {
        let rows: unknown[] = [];
        for (const anweisung of anweisungen) ({ rows } = await client.query(...anweisung));
        return rows;
      }),
    );

  return {
    anlegen: async ({ tenantId, callId, token, text, ttlMs, calleeId = null, stand = {}, aufgelegt = [], abgehoben = false }) => {
      await imMandanten(tenantId, [
        [ABGELAUFENE_LOESCHEN_SQL],
        [ANLEGEN_SQL, [callId, tenantId, token, text, ttlMs / MS_PER_SECOND, calleeId, JSON.stringify(stand), JSON.stringify(aufgelegt), abgehoben]],
      ]);
    },
    raeumeAbgelaufene: async () => {
      const { fehler } = await jeKundeMitFaelligem({ runner, schreiber }, AUFRAEUMEN);
      wirfGesammelt("Vorspann-Aufräumen", fehler);
    },
    leseText: async ({ tenantId, callId }) => TEXTE.parse(await imMandanten(tenantId, [[TEXT_SQL, [callId]]]))[0]?.text,
    loesche: async ({ tenantId, callId }) => {
      await imMandanten(tenantId, [[LOESCHEN_SQL, [callId]]]);
    },
    lade: async ({ tenantId, callId }) => ersteZeile(await imMandanten(tenantId, [[LADEN_SQL, [callId]]])),
    setzeCallee: async ({ tenantId, callId, calleeId }) => ANGERUFENE.parse(await imMandanten(tenantId, [[CALLEE_SQL, [callId, calleeId]]]))[0]?.callee_id,
    beanspruecheAbgehoben: async ({ tenantId, callId }) => (await imMandanten(tenantId, [[ABGEHOBEN_SQL, [callId]]])).length === 1,
    beanspruecheMarke: async ({ tenantId, callId, marke, ms }) =>
      STAENDE.parse(await imMandanten(tenantId, [[MARKE_SQL, [callId, marke, ms]]]))[0]?.stand,
    entnimm: async ({ tenantId, callId }) => ersteZeile(await imMandanten(tenantId, [[ENTNEHMEN_SQL, [callId]]])),
    speichere: async ({ tenantId, callId, stand, aufgelegt }) => {
      await imMandanten(tenantId, [[SPEICHERN_SQL, [callId, JSON.stringify(stand), aufgelegt && JSON.stringify(aufgelegt)]]]);
    },
    legeAufgelegtAn: async ({ tenantId, callId, bein }) => ANSPRUCH.parse(await imMandanten(tenantId, [[AUFGELEGT_ANLEGEN_SQL, [callId, bein]]]))[0].beansprucht,
  };
}

