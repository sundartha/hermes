import { fehlerText } from "../utils/fehler-text.ts";
import { canSetEvidenceMaturity, isTerminalMaturity, type CostEvidenceZeile } from "./cost-evidence.ts";
import { inMandantTransaktion } from "./nutzung-pg.js";

const FEHLER = "[pg] kostenbelege fehlgeschlagen:";
const SPALTEN = `id, tenant_id, call_id, traeger, reife, betrag_mikro_cents, waehrung, quelle,
  beleg_ref, versuche, gemessen_at, abstand_zum_gespraechsende_s, detail, nachreifbar`;
const LESEN_SQL = `SELECT ${SPALTEN} FROM call_cost_evidence
  WHERE tenant_id = $1 AND ($2::text IS NULL OR call_id = $2) ORDER BY id ASC`;
const SPERRE_SQL = `SELECT pg_advisory_xact_lock(hashtext($1))`;
const VORHANDEN_SQL = `SELECT reife FROM call_cost_evidence WHERE call_id = $1 AND traeger = $2`;
const SCHREIBEN_SQL = `INSERT INTO call_cost_evidence (${SPALTEN})
  VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
  ON CONFLICT (call_id, traeger) DO UPDATE SET
    reife = EXCLUDED.reife, betrag_mikro_cents = EXCLUDED.betrag_mikro_cents,
    waehrung = EXCLUDED.waehrung, quelle = EXCLUDED.quelle, beleg_ref = EXCLUDED.beleg_ref,
    versuche = EXCLUDED.versuche, gemessen_at = EXCLUDED.gemessen_at,
    abstand_zum_gespraechsende_s = EXCLUDED.abstand_zum_gespraechsende_s,
    detail = EXCLUDED.detail,
    nachreifbar = call_cost_evidence.nachreifbar AND EXCLUDED.nachreifbar`;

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

interface Client {
  query: (sql: string, werte?: unknown[]) => Promise<{ rows: Zeile[] }>;
}

interface Abhaengigkeiten {
  einreihen: <T>(arbeit: (client: Client) => Promise<T>) => Promise<T>;
  protokoll?: { error: (...teile: unknown[]) => void };
}

export interface KostenbelegeSql {
  schreiben: (zeile: CostEvidenceZeile) => Promise<boolean | null>;
  nachladen: (tenantId: string, callId: string) => Promise<CostEvidenceZeile[] | null>;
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

export function belegeUebernehmen(spiegel: CostEvidenceZeile[], gelesen: CostEvidenceZeile[]): void {
  for (const beleg of gelesen) {
    const eigener = spiegel.find((zeile) => zeile.callId === beleg.callId && zeile.traeger === beleg.traeger);
    if (!eigener) spiegel.push(beleg);
    else if (canSetEvidenceMaturity(eigener.reife, beleg.reife)) Object.assign(eigener, beleg);
  }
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

async function schreibenWennVoraus(client: Client, zeile: CostEvidenceZeile): Promise<boolean> {
  await client.query(SPERRE_SQL, [`${zeile.callId}:${zeile.traeger}`]);
  const { rows } = await client.query(VORHANDEN_SQL, [zeile.callId, zeile.traeger]);
  const vorhanden = rows[0]?.reife;
  if (vorhanden !== undefined) {
    if (!canSetEvidenceMaturity(vorhanden, zeile.reife)) return false;
    if (vorhanden === zeile.reife && isTerminalMaturity(zeile.reife)) return false;
  }
  await client.query(SCHREIBEN_SQL, werte(zeile));
  return true;
}

export function macheKostenbelegeSql({ einreihen, protokoll = console }: Abhaengigkeiten): KostenbelegeSql {
  async function ausfuehren<T>(tenantId: string, arbeit: (client: Client) => Promise<T>): Promise<T | null> {
    try {
      return await einreihen((client) => inTransaktion(client, tenantId, arbeit));
    } catch (fehler) {
      protokoll.error(FEHLER, fehlerText(fehler));
      return null;
    }
  }

  return {
    schreiben: (zeile) => ausfuehren(zeile.tenantId, (client) => schreibenWennVoraus(client, zeile)),
    nachladen: (tenantId, callId) => ausfuehren(tenantId, (client) => kostenbelegeLesen(client, tenantId, callId)),
  };
}
