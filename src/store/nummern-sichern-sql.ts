import { POOL_GRENZEN } from "../utils/pg-pool.ts";
import { innerhalbFrist } from "./einstellungen-sql.js";
import { inMandantTransaktion } from "./nutzung-pg.js";
import { KONTEXT_SQL } from "./offene-auftraege-sql.js";
import { VerbindungHaengt } from "./pg-runner.js";
import type { Auftrag, AuftraegeSchreiber, Geschrieben as GeschriebenerAuftrag } from "./auftraege-schreiber-sql.ts";
import type { MandantAnleger } from "./mandant-anlegen-sql.ts";
import type { Geschrieben as GeschriebeneNummer, Nummer, NummernSchreiber } from "./nummern-schreiber-sql.ts";
import type { Mandant } from "./zustand/mandant.ts";

interface Client {
  query: (sql: string, werte?: unknown[]) => Promise<{ rows: { id: string }[] }>;
}

interface Zustand {
  tenants: Mandant[];
  numbers: Nummer[];
  provisioningJobs: Auftrag[];
}

interface Geschrieben {
  angelegt: string[];
  nummern: GeschriebeneNummer[];
  auftraege: GeschriebenerAuftrag[];
  abgelehnt: unknown[];
}

interface Abhaengigkeiten {
  einreihen: <T>(arbeit: (client: Client) => Promise<T>) => Promise<T>;
  requireState: () => Zustand;
  anleger: MandantAnleger;
  nummernSchreiber: NummernSchreiber;
  auftraegeSchreiber: AuftraegeSchreiber;
}

type InTransaktion = (client: Client, tenantId: string, arbeit: () => Promise<Geschrieben>) => Promise<Geschrieben>;

const inTransaktion: InTransaktion = inMandantTransaktion;

type BinnenFrist = (arbeit: Promise<boolean>, fristMs: number, beiAblauf: () => void) => Promise<boolean>;

const binnenFrist: BinnenFrist = innerhalbFrist;

async function mitSchreibFrist(arbeit: Promise<void>): Promise<void> {
  const meldung = "[pg] nummern sichern: Frist abgelaufen";
  const fertig = await binnenFrist(
    arbeit.then(() => true),
    POOL_GRENZEN.flushStatementTimeoutMs,
    () => {
      console.error(meldung);
    },
  );
  if (!fertig) throw new VerbindungHaengt(meldung);
}

function macheZeilenweise(client: Client) {
  const abgelehnt: unknown[] = [];
  const gesichert: Client = {
    query: async (sql, werte) => {
      await client.query("SAVEPOINT zeile");
      return client.query(sql, werte);
    },
  };
  async function schreiben<Z, G>(zeilen: readonly Z[], eine: (verbindung: Client, zeile: Z) => Promise<G[]>): Promise<G[]> {
    const geschrieben: G[] = [];
    for (const zeile of zeilen) {
      try {
        geschrieben.push(...(await eine(gesichert, zeile)));
      } catch (fehler) {
        await client.query("ROLLBACK TO SAVEPOINT zeile");
        abgelehnt.push(fehler);
      }
    }
    return geschrieben;
  }
  return { abgelehnt, schreiben };
}

export function macheNummernSichern({ einreihen, requireState, anleger, nummernSchreiber, auftraegeSchreiber }: Abhaengigkeiten) {
  async function sichern(client: Client, tenantId: string): Promise<void> {
    const zustand = requireState();
    const geschrieben = await inTransaktion(client, tenantId, async () => {
      const angelegt = await anleger.anlegen(client, zustand.tenants.filter(({ id }) => id === tenantId));
      await client.query(KONTEXT_SQL, [tenantId]);
      const { abgelehnt, schreiben } = macheZeilenweise(client);
      const nummern = await schreiben(zustand.numbers, (verbindung, nummer) =>
        nummernSchreiber.schreiben(verbindung, [nummer], tenantId),
      );
      const auftraege = await schreiben(zustand.provisioningJobs, (verbindung, auftrag) =>
        auftraegeSchreiber.schreiben(verbindung, [auftrag], tenantId),
      );
      if (abgelehnt.length > 0 && nummern.length === 0 && auftraege.length === 0) throw abgelehnt[0];
      return { angelegt, nummern, auftraege, abgelehnt };
    });
    for (const kennung of geschrieben.angelegt) anleger.alsBekannt(kennung);
    nummernSchreiber.bestaetigen(geschrieben.nummern);
    auftraegeSchreiber.bestaetigen(geschrieben.auftraege);
    if (geschrieben.abgelehnt.length > 0) throw geschrieben.abgelehnt[0];
  }

  return (tenantId: string): Promise<void> => einreihen((client) => mitSchreibFrist(sichern(client, tenantId)));
}
