import { EventEmitter } from "node:events";

const KANAL = "gemeinsame_abfrage";
const MELDEN_SQL = `CREATE FUNCTION gemeinsame_abfrage_melden(anruf text) RETURNS boolean LANGUAGE plpgsql AS $$
  BEGIN
    IF current_query() LIKE '%xmin%' THEN PERFORM pg_notify('${KANAL}', anruf); END IF;
    RETURN true;
  END $$;
  CREATE POLICY gemeinsame_abfrage_melden ON call AS RESTRICTIVE FOR SELECT USING (gemeinsame_abfrage_melden(id));
  LISTEN ${KANAL}`;

export async function gemeinsameAbfragenMelden(verbindung, anrufId) {
  const runden = Object.assign(new EventEmitter(), { anzahl: 0 });
  verbindung.on("notification", ({ channel, payload }) => {
    if (channel !== KANAL || payload !== anrufId) return;
    runden.anzahl += 1;
    runden.emit("aenderung");
  });
  await verbindung.query(MELDEN_SQL);
  return runden;
}
