import { MS_PER_SECOND } from "../utils/timer.ts";
import { jeMandantMitArbeit } from "./mandant-arbeit.js";

const KONTEXT_SQL = `SELECT set_config('app.current_tenant', $1, true)`;
const ABGELAUFENE_LOESCHEN_SQL = `DELETE FROM vorspann_zustand WHERE expires_at <= now()`;
const NAECHSTES_ABLAUFEN_SQL = `SELECT min(expires_at) AS ab FROM vorspann_zustand`;
const ANLEGEN_SQL = `INSERT INTO vorspann_zustand (call_id, tenant_id, token, text, expires_at)
  VALUES ($1, $2, $3, $4, now() + make_interval(secs => $5))`;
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
const AUFGELEGT_WEGNEHMEN_SQL = `UPDATE vorspann_zustand SET aufgelegt = aufgelegt - $2::text WHERE call_id = $1`;

const zeileVon = (zeile) => zeile && { calleeId: zeile.callee_id, token: zeile.token, text: zeile.text, stand: zeile.stand, aufgelegt: zeile.aufgelegt, abgehoben: zeile.abgehoben, elBeinId: zeile.el_bein_id };

export function makePostgresVorspannZustand(runner) {
  const imMandanten = (tenantId, anweisungen) =>
    runner.withClient(async (client) => {
      await client.query("BEGIN");
      try {
        await client.query(KONTEXT_SQL, [tenantId]);
        let rows = [];
        for (const anweisung of anweisungen) ({ rows } = await client.query(...anweisung));
        await client.query("COMMIT");
        return rows;
      } catch (fehler) {
        await client.query("ROLLBACK");
        throw fehler;
      }
    });

  return {
    anlegen: async ({ tenantId, callId, token, text, ttlMs }) => {
      await imMandanten(tenantId, [
        [ABGELAUFENE_LOESCHEN_SQL],
        [ANLEGEN_SQL, [callId, tenantId, token, text, ttlMs / MS_PER_SECOND]],
      ]);
    },
    raeumeAbgelaufene: async () => {
      await jeMandantMitArbeit(runner, {
        art: "vorspann",
        arbeit: (client) => client.query(ABGELAUFENE_LOESCHEN_SQL),
        naechstesSql: NAECHSTES_ABLAUFEN_SQL,
      });
    },
    leseText: async ({ tenantId, callId }) => (await imMandanten(tenantId, [[TEXT_SQL, [callId]]]))[0]?.text,
    loesche: async ({ tenantId, callId }) => {
      await imMandanten(tenantId, [[LOESCHEN_SQL, [callId]]]);
    },
    lade: async ({ tenantId, callId }) => zeileVon((await imMandanten(tenantId, [[LADEN_SQL, [callId]]]))[0]),
    setzeCallee: async ({ tenantId, callId, calleeId }) => (await imMandanten(tenantId, [[CALLEE_SQL, [callId, calleeId]]]))[0]?.callee_id,
    beanspruecheAbgehoben: async ({ tenantId, callId }) => (await imMandanten(tenantId, [[ABGEHOBEN_SQL, [callId]]])).length === 1,
    beanspruecheMarke: async ({ tenantId, callId, marke, ms }) =>
      (await imMandanten(tenantId, [[MARKE_SQL, [callId, marke, ms]]]))[0]?.stand,
    entnimm: async ({ tenantId, callId }) => zeileVon((await imMandanten(tenantId, [[ENTNEHMEN_SQL, [callId]]]))[0]),
    speichere: async ({ tenantId, callId, stand, aufgelegt }) => {
      await imMandanten(tenantId, [[SPEICHERN_SQL, [callId, JSON.stringify(stand), aufgelegt && JSON.stringify(aufgelegt)]]]);
    },
    legeAufgelegtAn: async ({ tenantId, callId, bein }) => (await imMandanten(tenantId, [[AUFGELEGT_ANLEGEN_SQL, [callId, bein]]]))[0].beansprucht,
    nimmAufgelegtWeg: async ({ tenantId, callId, bein }) => {
      await imMandanten(tenantId, [[AUFGELEGT_WEGNEHMEN_SQL, [callId, bein]]]);
    },
  };
}

