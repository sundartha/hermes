import { imMandanten } from "./im-mandanten.ts";

const FEHLER = "[pg] kalender fehlgeschlagen:";
const LESEN_SQL = `SELECT id, title, starts_at, ends_at FROM calendar_event WHERE tenant_id = $1 ORDER BY seq ASC`;

function zeileZuTermin(zeile) {
  return { id: zeile.id, title: zeile.title, start: zeile.starts_at, end: zeile.ends_at };
}

const nachBeginn = (termine) => [...termine].sort((erster, zweiter) => erster.start.localeCompare(zweiter.start));

export function macheKalenderSql({ runner, protokoll = console }) {
  return {
    async liste(tenantId) {
      try {
        const zeilen = await runner.withClient((client) => imMandanten(client, tenantId, [LESEN_SQL, [tenantId]]));
        return nachBeginn(zeilen.map(zeileZuTermin));
      } catch (fehler) {
        protokoll.error(FEHLER, fehler.message);
        throw fehler;
      }
    },
  };
}
