import { z } from "zod";

import { imMandanten } from "../store/eingang.js";
import { fehlerText, jetztDatum } from "../utils/eingang.ts";
import type { Laeufer } from "./verbindung.ts";

const FEHLER = "[pg] kalender fehlgeschlagen:";
const LESEN_SQL = `SELECT id, title, starts_at, ends_at FROM calendar_event WHERE tenant_id = $1 ORDER BY seq ASC`;

const TERMINE = z.array(z.object({ id: z.string(), title: z.string(), starts_at: z.string(), ends_at: z.string() }));

interface Termin {
  id: string;
  title: string;
  start: string;
  end: string;
}

interface Abhaengigkeiten {
  runner: Laeufer;
  protokoll?: Pick<Console, "error">;
}

interface KalenderSql {
  liste: (tenantId: string) => Promise<Termin[]>;
}

function zeileZuTermin(zeile: z.infer<typeof TERMINE>[number]): Termin {
  return { id: zeile.id, title: zeile.title, start: zeile.starts_at, end: zeile.ends_at };
}

const nachBeginn = (termine: Termin[]): Termin[] => [...termine].sort((erster, zweiter) => erster.start.localeCompare(zweiter.start));

export function macheKalenderSql({ runner, protokoll = console }: Abhaengigkeiten): KalenderSql {
  return {
    async liste(tenantId) {
      try {
        const zeilen = await runner.withClient((client) => imMandanten(client, tenantId, [LESEN_SQL, [tenantId]]));
        return nachBeginn(TERMINE.parse(zeilen).map(zeileZuTermin));
      } catch (fehler) {
        protokoll.error(FEHLER, fehlerText(fehler));
        throw fehler;
      }
    },
  };
}

export async function upcomingCalendar(
  store: { getCalendar: (tenantId: string) => { end: string }[] | Promise<{ end: string }[]> },
  tenantId: string,
): Promise<{ end: string }[]> {
  return (await store.getCalendar(tenantId)).filter((event) => event.end >= jetztDatum().toISOString());
}
