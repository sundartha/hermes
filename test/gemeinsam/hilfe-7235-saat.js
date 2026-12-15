import { starteHermesAufPglite } from "../pg-helpers.js";

const MARKER_SAAT_SQL = `INSERT INTO outage_alert
    (id, code, first_seen_at, last_seen_at, last_attempt_at, reported_at, delivered_channels, closed_at)
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING code`;

const BUDGET_SAAT_SQL = `INSERT INTO tenant_budget (tenant_id, budget_cents, hard_cap_cents) VALUES ($1, $2, $3)
  ON CONFLICT (tenant_id) DO UPDATE SET budget_cents = EXCLUDED.budget_cents, hard_cap_cents = EXCLUDED.hard_cap_cents
  RETURNING tenant_id`;

async function saeeZeile(srv, { sql, werte, beschreibung }) {
  const { rows } = await srv.sql(sql, werte);
  if (rows.length !== 1) throw new Error(`${beschreibung} nicht gesät`);
}

async function saeeZusatz(srv, { outageAlerts, tenantBudgets }) {
  for (const marker of outageAlerts) {
    const { id, code, firstSeenAt, lastSeenAt, lastAttemptAt, reportedAt, deliveredChannels, closedAt } = marker;
    const werte = [id ?? `otg_${code}`, code, firstSeenAt, lastSeenAt, lastAttemptAt ?? null, reportedAt ?? null, deliveredChannels ?? null, closedAt ?? null];
    await saeeZeile(srv, { sql: MARKER_SAAT_SQL, werte, beschreibung: `Ausfallmarker ${code}` });
  }
  for (const { tenantId, budgetCents, hardCapCents } of tenantBudgets) {
    await saeeZeile(srv, { sql: BUDGET_SAAT_SQL, werte: [tenantId, budgetCents, hardCapCents], beschreibung: `Kostendecke fuer ${tenantId}` });
  }
}

export async function starteHermesAufPgliteGesaet({ seed, ...optionen }) {
  const { outageAlerts = [], tenantBudgets = [], ...bestand } = seed ?? {};
  const ohneZusatz = outageAlerts.length === 0 && tenantBudgets.length === 0;
  const gestartet = await starteHermesAufPglite({ ...optionen, seed: seed === undefined ? undefined : bestand });
  if (ohneZusatz) return gestartet;
  try {
    await saeeZusatz(gestartet, { outageAlerts, tenantBudgets });
  } catch (fehler) {
    await gestartet.stop();
    throw fehler;
  }
  return gestartet.neustart();
}
