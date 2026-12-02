import { POOL_GRENZEN } from "../utils/pg-pool.ts";
import { innerhalbFrist } from "./einstellungen-sql.js";
import { inMandantTransaktion } from "./nutzung-pg.js";
import { KONTEXT_SQL } from "./offene-auftraege-sql.js";
import type { Auftrag, AuftraegeSchreiber, Geschrieben as GeschriebenerAuftrag } from "./auftraege-schreiber-sql.ts";
import type { MandantAnleger } from "./mandant-anlegen-sql.ts";
import type { Geschrieben as GeschriebeneNummer, Nummer, NummernSchreiber, Versuch } from "./nummern-schreiber-sql.ts";
import type { Mandant } from "./zustand/mandant.ts";

const FRIST_ABGELAUFEN = "[pg] gezieltes Schreiben der Nummern: Frist abgelaufen";
const ZEILE_BEGINNEN = "SAVEPOINT nummern_zeile";
const ZEILE_VERWERFEN = "ROLLBACK TO SAVEPOINT nummern_zeile";

type Verwerfen = (fehler: Error) => void;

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
  einreihen: <T>(arbeit: (client: Client, verwerfen?: Verwerfen) => Promise<T>) => Promise<T>;
  requireState: () => Zustand;
  anleger: MandantAnleger;
  nummernSchreiber: NummernSchreiber;
  auftraegeSchreiber: AuftraegeSchreiber;
}

type InTransaktion = (client: Client, tenantId: string, arbeit: () => Promise<Geschrieben>) => Promise<Geschrieben>;

const inTransaktion: InTransaktion = inMandantTransaktion;

function jeZeileMitRuecksprung(client: Client, ablehnungen: unknown[]): Versuch {
  return async (anweisung) => {
    await client.query(ZEILE_BEGINNEN);
    try {
      await anweisung();
      return true;
    } catch (fehler) {
      await client.query(ZEILE_VERWERFEN);
      ablehnungen.push(fehler);
      return false;
    }
  };
}

function ersteAblehnungMelden(ablehnungen: unknown[]): void {
  if (ablehnungen.length > 0) throw ablehnungen[0];
}

export function macheNummernSichern({ einreihen, requireState, anleger, nummernSchreiber, auftraegeSchreiber }: Abhaengigkeiten) {
  async function sichern(client: Client, tenantId: string): Promise<void> {
    const zustand = requireState();
    if (!zustand.tenants.some(({ id }) => id === tenantId)) return;
    const ablehnungen: unknown[] = [];
    const versuch = jeZeileMitRuecksprung(client, ablehnungen);
    const geschrieben = await inTransaktion(client, tenantId, async () => {
      const angelegt = await anleger.anlegen(client, zustand.tenants.filter(({ id }) => id === tenantId));
      await client.query(KONTEXT_SQL, [tenantId]);
      const nummern = await nummernSchreiber.schreiben(client, zustand.numbers, { tenantId, versuch });
      const auftraege = await auftraegeSchreiber.schreiben(client, zustand.provisioningJobs, { tenantId, versuch });
      if (nummern.length + auftraege.length === 0) ersteAblehnungMelden(ablehnungen);
      return { angelegt, nummern, auftraege };
    });
    for (const kennung of geschrieben.angelegt) anleger.alsBekannt(kennung);
    nummernSchreiber.bestaetigen(geschrieben.nummern);
    auftraegeSchreiber.bestaetigen(geschrieben.auftraege);
    ersteAblehnungMelden(ablehnungen);
  }

  async function innerhalbSchreibfrist(client: Client, tenantId: string, verwerfen?: Verwerfen): Promise<void> {
    const abgelaufen = new Error(FRIST_ABGELAUFEN);
    const rechtzeitig: unknown = await innerhalbFrist(
      sichern(client, tenantId).then(() => true),
      POOL_GRENZEN.flushStatementTimeoutMs,
      () => verwerfen?.(abgelaufen),
    );
    if (!rechtzeitig) throw abgelaufen;
  }

  return (tenantId: string): Promise<void> =>
    einreihen((client, verwerfen) => innerhalbSchreibfrist(client, tenantId, verwerfen));
}
