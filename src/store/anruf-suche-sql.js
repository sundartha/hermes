import { imMandanten } from "./fristen-sql.js";
import { SCHLUESSEL_ARTEN, schluesselHash } from "./anruf-schluessel.ts";

const KONVERSATIONEN_SQL = `SELECT wert_hash FROM anruf_schluessel WHERE art = '${SCHLUESSEL_ARTEN.konversation}' AND wert_hash = ANY($1) AND call_id <> $2`;
const MANDANT_SQL = `SELECT * FROM call WHERE tenant_id = $1 ORDER BY seq ASC`;
const MANDANT_SEIT_SQL = `SELECT * FROM call WHERE tenant_id = $1 AND ended_at >= $2 COLLATE "C" ORDER BY seq ASC`;
const FEHLER = "[pg] anruf-suche lesen fehlgeschlagen:";

export function macheAnrufSucheSql({ runner, zeilenZuAnrufen, geschrieben }) {
  const lesen = (arbeit) =>
    runner.withClient(arbeit).catch((err) => {
      console.error(FEHLER, err.message);
      throw err;
    });
  const stapel = new Map();
  const belegteKennungen = (callId, kennungen) =>
    lesen(async (client) => {
      const nachHash = new Map(kennungen.map((kennung) => [schluesselHash(kennung), kennung]));
      const { rows } = await client.query(KONVERSATIONEN_SQL, [[...nachHash.keys()], callId]);
      return new Set(rows.map((zeile) => nachHash.get(zeile.wert_hash)));
    });
  const arbeiteStapelAb = (callId) => {
    const wartende = stapel.get(callId);
    stapel.delete(callId);
    geschrieben(callId)
      .then(() => belegteKennungen(callId, wartende.map((eintrag) => eintrag.konversationId)))
      .then(
        (belegt) => wartende.forEach((eintrag) => eintrag.ok(belegt.has(eintrag.konversationId))),
        (err) => wartende.forEach((eintrag) => eintrag.fehl(err)),
      );
  };
  const einreihenInStapel = (callId, konversationId) =>
    new Promise((ok, fehl) => {
      const eintrag = { konversationId, ok, fehl };
      if (stapel.has(callId)) return stapel.get(callId).push(eintrag);
      stapel.set(callId, [eintrag]);
      queueMicrotask(() => arbeiteStapelAb(callId));
    });
  return {
    anderesMitKonversation: (callId, konversationId) => einreihenInStapel(callId, konversationId),
    anrufeDesMandanten: (tenantId, seit) =>
      lesen(async (client) => {
        const abfrage = seit === undefined ? [MANDANT_SQL, [tenantId]] : [MANDANT_SEIT_SQL, [tenantId, seit]];
        return zeilenZuAnrufen(await imMandanten(client, tenantId, abfrage), [], []);
      }),
  };
}
