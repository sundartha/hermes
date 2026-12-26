const JETZT = `to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
const KUNDE_SQL = "INSERT INTO tenant (id, status) VALUES ($1, 'active') ON CONFLICT (id) DO NOTHING";
const ANRUF_SQL = `INSERT INTO call (id, tenant_id, stream_token, direction, status, provider, started_at, max_duration_s)
  VALUES ($1, $2, $3, $4, 'active', 'telnyx', ${JETZT}, 1800)`;
const BEENDEN_SQL = `UPDATE call SET status = 'completed', ended_at = ${JETZT} WHERE id = $1`;

export async function legeLaufendenAnrufAn(sql, { callId, tenantId, richtung = "outbound" }) {
  await sql(KUNDE_SQL, [tenantId]);
  await sql(ANRUF_SQL, [callId, tenantId, `token-${callId}`, richtung]);
}

export const beendeAnrufOhneLeitung = (sql, callId) => sql(BEENDEN_SQL, [callId]);
