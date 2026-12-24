import { imMandanten } from "./fristen-sql.js";
import { newId } from "./zustand/grundlagen.js";

const FEHLER = "[pg] kalender fehlgeschlagen:";
const LESEN_SQL = `SELECT id, title, starts_at, ends_at FROM calendar_event WHERE tenant_id = $1 ORDER BY seq ASC`;
const EINFUEGEN_SQL = `INSERT INTO calendar_event (id, tenant_id, title, starts_at, ends_at) VALUES ($1,$2,$3,$4,$5)`;

function zeileZuTermin(zeile) {
  return { id: zeile.id, title: zeile.title, start: zeile.starts_at, end: zeile.ends_at };
}

const nachBeginn = (termine) => [...termine].sort((erster, zweiter) => erster.start.localeCompare(zweiter.start));
const neuerTermin = ({ title, startIso, endIso }) => ({ id: newId("ev"), title, start: startIso, end: endIso });
const ueberschneidet = (termine, startIso, endIso) =>
  nachBeginn(termine).find((termin) => termin.start < endIso && startIso < termin.end) || null;

export function macheKalenderSql({ runner, schreiber = runner, protokoll = console }) {
  async function ausfuehren(tenantId, anweisung, zugang = runner) {
    try {
      return await zugang.withClient((client) => imMandanten(client, tenantId, anweisung));
    } catch (fehler) {
      protokoll.error(FEHLER, fehler.message);
      throw fehler;
    }
  }

  async function termine(tenantId) {
    const zeilen = await ausfuehren(tenantId, [LESEN_SQL, [tenantId]]);
    return zeilen.map(zeileZuTermin);
  }

  return {
    async liste(tenantId) {
      return nachBeginn(await termine(tenantId));
    },
    async hinzufuegen(eingabe) {
      const termin = neuerTermin(eingabe);
      const anweisung = [EINFUEGEN_SQL, [termin.id, eingabe.tenantId, termin.title, termin.start, termin.end]];
      await ausfuehren(eingabe.tenantId, anweisung, schreiber);
      return termin;
    },
    async konflikt(tenantId, startIso, endIso) {
      return ueberschneidet(await termine(tenantId), startIso, endIso);
    },
  };
}
