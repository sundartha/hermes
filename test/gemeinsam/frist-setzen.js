const FRIST_SETZEN_SQL = `WITH ziel AS (
    SELECT id AS call_id, tenant_id, instanz FROM call WHERE id = $1 AND status = 'active'
    UNION ALL
    SELECT call_id, tenant_id, NULL FROM vorspann_zustand
      WHERE call_id = $1 AND $2 IN ('klingel', 'wiedergabe', 'elBein') AND NOT EXISTS (SELECT 1 FROM call WHERE id = $1))
  INSERT INTO anruf_frist (call_id, art, tenant_id, faellig_um, lease_bis, instanz)
  SELECT call_id, $2, tenant_id, COALESCE($3::timestamptz, now() + $4::interval), now() + $5::interval, instanz FROM ziel
  ON CONFLICT (call_id, art) DO UPDATE SET faellig_um = EXCLUDED.faellig_um, lease_bis = EXCLUDED.lease_bis,
    versuche = 0, tenant_id = EXCLUDED.tenant_id, instanz = EXCLUDED.instanz
  RETURNING call_id`;

export async function setzeFrist(sql, { callId, art, um = null, inZeit = null, leaseInZeit = null }) {
  if ((um === null) === (inZeit === null)) throw new Error(`Testaufbau: Frist ${art} braucht genau eines von um und inZeit`);
  const { rows } = await sql(FRIST_SETZEN_SQL, [callId, art, um, inZeit, leaseInZeit]);
  if (rows.length !== 1) throw new Error(`Testaufbau: Frist ${art} nicht gesetzt, es gibt keinen laufenden Anruf ${callId}`);
}
