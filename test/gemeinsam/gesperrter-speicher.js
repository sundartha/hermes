import { jeTabelleEineTransaktion } from "./je-tabelle-eine-transaktion.js";

const SPERRE = "test_speicher_gesperrt";
const WEITER_BESCHREIBBAR = ["vorspann_zustand", "anruf_frist", "mandant_arbeit"];

const FUNKTION_ANLEGEN = `CREATE FUNCTION ${SPERRE}() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE alt jsonb; neu jsonb; schluessel text;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    alt := to_jsonb(OLD); neu := to_jsonb(NEW);
    FOR schluessel IN SELECT jsonb_object_keys(neu) LOOP
      IF schluessel LIKE 'frist\\_%' THEN alt := alt - schluessel; neu := neu - schluessel; END IF;
    END LOOP;
    IF alt = neu THEN RETURN NEW; END IF;
  END IF;
  RAISE EXCEPTION 'speicher gesperrt';
END $$`;
const SPERRE_ANHAENGEN = jeTabelleEineTransaktion(
  [`CREATE TRIGGER ${SPERRE} BEFORE INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION ${SPERRE}()`],
  { ausser: WEITER_BESCHREIBBAR },
);
const SPERRE_ENTFERNEN = jeTabelleEineTransaktion([`DROP TRIGGER IF EXISTS ${SPERRE} ON %I`]);
const FUNKTION_ENTFERNEN = `DROP FUNCTION IF EXISTS ${SPERRE}()`;

export async function mitGesperrtemSpeicher(srv, lauf) {
  try {
    await srv.sql(FUNKTION_ANLEGEN);
    await srv.sql(SPERRE_ANHAENGEN);
    return await lauf();
  } finally {
    await srv.sql(SPERRE_ENTFERNEN);
    await srv.sql(FUNKTION_ENTFERNEN);
  }
}
