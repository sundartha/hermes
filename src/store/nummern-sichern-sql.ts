import { inMandantTransaktion } from "./nutzung-pg.js";
import { KONTEXT_SQL } from "./offene-auftraege-sql.js";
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

export function macheNummernSichern({ einreihen, requireState, anleger, nummernSchreiber, auftraegeSchreiber }: Abhaengigkeiten) {
  async function sichern(client: Client, tenantId: string): Promise<void> {
    const zustand = requireState();
    const geschrieben = await inTransaktion(client, tenantId, async () => {
      const angelegt = await anleger.anlegen(client, zustand.tenants.filter(({ id }) => id === tenantId));
      await client.query(KONTEXT_SQL, [tenantId]);
      const nummern = await nummernSchreiber.schreiben(client, zustand.numbers, tenantId);
      const auftraege = await auftraegeSchreiber.schreiben(client, zustand.provisioningJobs, tenantId);
      return { angelegt, nummern, auftraege };
    });
    for (const kennung of geschrieben.angelegt) anleger.alsBekannt(kennung);
    nummernSchreiber.bestaetigen(geschrieben.nummern);
    auftraegeSchreiber.bestaetigen(geschrieben.auftraege);
  }

  return (tenantId: string): Promise<void> => einreihen((client) => sichern(client, tenantId));
}
