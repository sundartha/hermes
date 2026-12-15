import { starteHermesAufPglite } from "../pg-helpers.js";

const NUMMERNSPRACHE_SQL = "UPDATE number SET language = $2 WHERE e164 = $1 RETURNING id";
const EINSTELLUNGSSPRACHE_SQL = "UPDATE settings SET language = $2 WHERE tenant_id = $1 RETURNING tenant_id";

async function setzeJeZeile(srv, { sql, sprachen, art }) {
  for (const [schluessel, sprache] of Object.entries(sprachen)) {
    const { rows } = await srv.sql(sql, [schluessel, sprache]);
    if (rows.length !== 1) throw new Error(`Testaufbau: ${art} ${schluessel} fehlt, Sprache ${sprache} nicht gesetzt`);
  }
}

export async function starteHermesAufPgliteMitSprachen({ nummernSprachen = {}, einstellungsSprachen = {}, ...optionen }) {
  const srv = await starteHermesAufPglite(optionen);
  if (Object.keys(nummernSprachen).length === 0 && Object.keys(einstellungsSprachen).length === 0) return srv;
  try {
    await setzeJeZeile(srv, { sql: NUMMERNSPRACHE_SQL, sprachen: nummernSprachen, art: "Nummer" });
    await setzeJeZeile(srv, { sql: EINSTELLUNGSSPRACHE_SQL, sprachen: einstellungsSprachen, art: "Einstellungen von" });
    return await srv.neustart();
  } catch (fehler) {
    await srv.stop();
    throw fehler;
  }
}
