import { EventEmitter } from "node:events";

import { warteBis } from "../pg-helpers.js";

const KANAL = "gemeinsame_abfrage";
const MELDEN_SQL = `CREATE FUNCTION gemeinsame_abfrage_melden(anruf text) RETURNS boolean LANGUAGE plpgsql AS $$
  BEGIN
    IF current_query() LIKE '%xmin%' THEN PERFORM pg_notify('${KANAL}', anruf); END IF;
    RETURN true;
  END $$;
  CREATE POLICY gemeinsame_abfrage_melden ON call AS RESTRICTIVE FOR SELECT USING (gemeinsame_abfrage_melden(id));
  LISTEN ${KANAL}`;
const FRUEHERE_MELDUNGEN_ABHOLEN_SQL = "SELECT 1";
const RUNDEN_BIS_NUR_NOCH_AENDERUNGEN_ZAEHLEN = 3;

export async function gemeinsameAbfragenMelden(verbindung) {
  const quelle = new EventEmitter();
  const runden = new Map();
  verbindung.on("notification", ({ channel, payload }) => {
    if (channel !== KANAL) return;
    runden.set(payload, (runden.get(payload) ?? 0) + 1);
    quelle.emit("aenderung");
  });
  await verbindung.query(MELDEN_SQL);

  async function bisGewartetWird(t, { instanz, anrufId }, abrufen = () => new Promise(() => {})) {
    await verbindung.query(FRUEHERE_MELDUNGEN_ABHOLEN_SQL);
    runden.delete(anrufId);
    const abruf = abrufen();
    let beantwortet = false;
    const merken = () => {
      beantwortet = true;
      quelle.emit("aenderung");
    };
    abruf.then(merken, merken);
    await warteBis(
      t,
      { quellen: [quelle], kind: instanz.child, ausgabe: () => instanz.stdout },
      () => beantwortet || (runden.get(anrufId) ?? 0) >= RUNDEN_BIS_NUR_NOCH_AENDERUNGEN_ZAEHLEN,
    );
    return { abruf };
  }

  return { bisGewartetWird };
}
