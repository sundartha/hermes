import { newId } from "./zustand/grundlagen.js";
import {
  assertCostEvidenceInput,
  buildCostEvidenceRow,
  canSetEvidenceMaturity,
  costEvidenceFortschreibung,
  isTerminalMaturity,
  type CostEvidenceEingabe,
  type CostEvidenceZeile,
} from "./cost-evidence.ts";
import { inMandantTransaktion } from "./nutzung-pg.js";

const SPALTEN = `id, tenant_id, call_id, traeger, reife, betrag_mikro_cents, waehrung, quelle,
  beleg_ref, versuche, gemessen_at, abstand_zum_gespraechsende_s, detail, nachreifbar`;
const LESEN_SQL = `SELECT ${SPALTEN} FROM call_cost_evidence
  WHERE tenant_id = $1 AND ($2::text IS NULL OR call_id = $2) ORDER BY traeger ASC`;
const SPERRE_SQL = `SELECT pg_advisory_xact_lock(hashtext($1))`;
const VORHANDEN_SQL = `SELECT ${SPALTEN} FROM call_cost_evidence WHERE call_id = $1 AND traeger = $2`;
const SCHREIBEN_SQL = `INSERT INTO call_cost_evidence (${SPALTEN})
  VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
  ON CONFLICT (call_id, traeger) DO UPDATE SET
    reife = EXCLUDED.reife, betrag_mikro_cents = EXCLUDED.betrag_mikro_cents,
    waehrung = EXCLUDED.waehrung, quelle = EXCLUDED.quelle, beleg_ref = EXCLUDED.beleg_ref,
    versuche = EXCLUDED.versuche, gemessen_at = EXCLUDED.gemessen_at,
    abstand_zum_gespraechsende_s = EXCLUDED.abstand_zum_gespraechsende_s,
    detail = EXCLUDED.detail,
    nachreifbar = call_cost_evidence.nachreifbar AND EXCLUDED.nachreifbar
  RETURNING ${SPALTEN}`;

interface Zeile {
  id: string;
  tenant_id: string;
  call_id: string;
  traeger: string;
  reife: string;
  betrag_mikro_cents: string | number | null;
  waehrung: string | null;
  quelle: string | null;
  beleg_ref: string | null;
  versuche: string | number;
  gemessen_at: string | null;
  abstand_zum_gespraechsende_s: number | null;
  detail: unknown;
  nachreifbar: boolean;
}

type CostEvidenceAnruf = CostEvidenceEingabe & { callId: string };

interface Client {
  query: (sql: string, werte?: unknown[]) => Promise<{ rows: Zeile[] }>;
}

interface Abhaengigkeiten {
  runner: { withClient: <T>(arbeit: (client: Client) => Promise<T>) => Promise<T> };
}

export interface KostenbelegeSql {
  schreiben: (eingabe: CostEvidenceAnruf, ziel: { tenantId: string }) => Promise<CostEvidenceZeile>;
  lesen: (tenantId: string, callId: string) => Promise<CostEvidenceZeile[]>;
}

type InTransaktion = <T>(client: Client, tenantId: string, arbeit: (client: Client) => Promise<T>) => Promise<T>;

const inTransaktion: InTransaktion = inMandantTransaktion;

export function zeileZuBeleg(zeile: Zeile): CostEvidenceZeile {
  const betrag = zeile.betrag_mikro_cents ?? null;
  return {
    id: zeile.id,
    tenantId: zeile.tenant_id,
    callId: zeile.call_id,
    traeger: zeile.traeger,
    reife: zeile.reife,
    betragMikroCents: betrag === null ? null : Number(betrag),
    waehrung: zeile.waehrung ?? null,
    quelle: zeile.quelle ?? null,
    belegRef: zeile.beleg_ref ?? null,
    versuche: Number(zeile.versuche),
    gemessenAt: zeile.gemessen_at ?? null,
    abstandZumGespraechsendeS: zeile.abstand_zum_gespraechsende_s ?? null,
    detail: zeile.detail ?? null,
    nachreifbar: zeile.nachreifbar,
  };
}

export async function kostenbelegeLesen(client: Client, tenantId: string, callId: string | null = null): Promise<CostEvidenceZeile[]> {
  const { rows } = await client.query(LESEN_SQL, [tenantId, callId]);
  return rows.map(zeileZuBeleg);
}

function werte(zeile: CostEvidenceZeile): unknown[] {
  return [
    zeile.id,
    zeile.tenantId,
    zeile.callId,
    zeile.traeger,
    zeile.reife,
    zeile.betragMikroCents ?? null,
    zeile.waehrung ?? null,
    zeile.quelle ?? null,
    zeile.belegRef ?? null,
    zeile.versuche,
    zeile.gemessenAt ?? null,
    zeile.abstandZumGespraechsendeS ?? null,
    zeile.detail ? JSON.stringify(zeile.detail) : null,
    zeile.nachreifbar,
  ];
}

async function schreibenInTransaktion(client: Client, tenantId: string, eingabe: CostEvidenceAnruf): Promise<CostEvidenceZeile> {
  assertCostEvidenceInput(eingabe);
  const { callId, traeger, reife } = eingabe;
  await client.query(SPERRE_SQL, [`${callId}:${traeger}`]);
  const { rows } = await client.query(VORHANDEN_SQL, [callId, traeger]);
  const erste = rows[0];
  const vorhanden = erste ? zeileZuBeleg(erste) : null;
  if (vorhanden) {
    if (!canSetEvidenceMaturity(vorhanden.reife, reife))
      throw new Error(
        `recordCallCostEvidence: Reife-Rueckschritt '${vorhanden.reife}' -> '${reife}' (call=${callId}, traeger=${traeger})`,
      );
    if (vorhanden.reife === reife && isTerminalMaturity(reife)) return vorhanden;
  }
  const neu: CostEvidenceZeile = vorhanden
    ? { ...vorhanden, reife, ...costEvidenceFortschreibung(vorhanden, eingabe) }
    : buildCostEvidenceRow({ id: newId("cce"), tenantId, callId, eingabe });
  const { rows: geschrieben } = await client.query(SCHREIBEN_SQL, werte(neu));
  return geschrieben[0] ? zeileZuBeleg(geschrieben[0]) : neu;
}

export function macheKostenbelegeSql({ runner }: Abhaengigkeiten): KostenbelegeSql {
  return {
    schreiben: (eingabe, { tenantId }) =>
      runner.withClient((client) => inTransaktion(client, tenantId, (offen) => schreibenInTransaktion(offen, tenantId, eingabe))),
    lesen: (tenantId, callId) =>
      runner.withClient((client) => inTransaktion(client, tenantId, (offen) => kostenbelegeLesen(offen, tenantId, callId))),
  };
}
