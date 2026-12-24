const ANLEGEN_SQL = [
  "CREATE TABLE IF NOT EXISTS segment_protokoll (id bigserial PRIMARY KEY, call_id text NOT NULL, role text NOT NULL, text text NOT NULL)",
  `CREATE OR REPLACE FUNCTION segment_protokollieren() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$
   BEGIN INSERT INTO segment_protokoll (call_id, role, text) VALUES (NEW.call_id, NEW.role, NEW.text); RETURN NEW; END $$`,
  "DROP TRIGGER IF EXISTS segment_protokollieren ON transcript_segment",
  "CREATE TRIGGER segment_protokollieren AFTER INSERT ON transcript_segment FOR EACH ROW EXECUTE FUNCTION segment_protokollieren()",
];
const GESCHRIEBEN_SQL = "SELECT role, text FROM segment_protokoll WHERE call_id = $1 ORDER BY id";
const GESCHLOSSEN_SQL = `SELECT transcript_closed_at IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM transcript_segment s WHERE s.call_id = call.id) AS geschlossen
  FROM call WHERE id = $1`;
const ABGESCHLOSSEN_SQL = "SELECT transcript_closed_at IS NOT NULL AS abgeschlossen FROM call WHERE id = $1";

export async function protokolliereTranskript(sql) {
  for (const befehl of ANLEGEN_SQL) await sql(befehl);
}

export async function geschriebeneZeilen(sql, callId) {
  return (await sql(GESCHRIEBEN_SQL, [callId])).rows;
}

export async function transkriptGeschlossen(sql, callId) {
  return (await sql(GESCHLOSSEN_SQL, [callId])).rows[0]?.geschlossen === true;
}

export async function transkriptAbgeschlossen(sql, callId) {
  return (await sql(ABGESCHLOSSEN_SQL, [callId])).rows[0]?.abgeschlossen === true;
}
