import { POOL_GRENZEN } from "../utils/pg-pool.ts";
import { innerhalbFrist } from "./einstellungen-sql.js";
import { inMandantTransaktion } from "./nutzung-pg.js";
import { KONTEXT_SQL } from "./offene-auftraege-sql.js";
import { committeteNeuanlageBehalten } from "./nummern-neuanlage-sql.ts";
import type { Auftrag, AuftraegeSchreiber, Geschrieben as GeschriebenerAuftrag } from "./auftraege-schreiber-sql.ts";
import type { MandantAnleger } from "./mandant-anlegen-sql.ts";
import type { Geschrieben as GeschriebeneNummer, Nummer, NummernSchreiber, Versuch } from "./nummern-schreiber-sql.ts";
import type { Mandant } from "./zustand/mandant.ts";

const FRIST_ABGELAUFEN = "[pg] gezieltes Schreiben der Nummern: Frist abgelaufen";
const NEUANLAGE_ZURUECKGENOMMEN = "[pg] gezieltes Schreiben der Nummern: Neuanlage zurueckgenommen";
const NOCH_OFFEN = "[pg] gezieltes Schreiben der Nummern: noch ungeschrieben bei tenant=";
const NACHSCHREIBEN_FEHLGESCHLAGEN = "[pg] Nummern nachschreiben fehlgeschlagen tenant=";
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

interface Sicherung {
  neuanlageZuruecknehmen?: boolean;
}

interface Gezielt {
  nummernSichern: (tenantId: string, optionen?: Sicherung) => Promise<void>;
  nummernWiederholen: () => Promise<void>;
  hatOffeneSchreibungen: (tenantId: string) => boolean;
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

export function macheNummernSichern({ einreihen, requireState, anleger, nummernSchreiber, auftraegeSchreiber }: Abhaengigkeiten): Gezielt {
  const fehlgeschlagen = new Set<string>();
  const zurueckgenommen = new WeakSet<object>();

  async function sichern(client: Client, tenantId: string, zeilen: Zustand): Promise<void> {
    const zustand = requireState();
    if (!zustand.tenants.some(({ id }) => id === tenantId)) return;
    const ablehnungen: unknown[] = [];
    const versuch = jeZeileMitRuecksprung(client, ablehnungen);
    const geschrieben = await inTransaktion(client, tenantId, async () => {
      const angelegt = await anleger.anlegen(client, zeilen.tenants);
      await client.query(KONTEXT_SQL, [tenantId]);
      const nummern = await nummernSchreiber.schreiben(client, zeilen.numbers, { tenantId, versuch });
      const auftraege = await auftraegeSchreiber.schreiben(client, zeilen.provisioningJobs, { tenantId, versuch });
      if (nummern.length + auftraege.length === 0) ersteAblehnungMelden(ablehnungen);
      return { angelegt, nummern, auftraege };
    });
    for (const kennung of geschrieben.angelegt) anleger.alsBekannt(kennung);
    nummernSchreiber.bestaetigen(geschrieben.nummern);
    auftraegeSchreiber.bestaetigen(geschrieben.auftraege);
    ersteAblehnungMelden(ablehnungen);
  }

  async function innerhalbSchreibfrist(lauf: Promise<void>, verwerfen?: Verwerfen): Promise<void> {
    const abgelaufen = new Error(FRIST_ABGELAUFEN);
    const rechtzeitig: unknown = await innerhalbFrist(
      lauf.then(() => true),
      POOL_GRENZEN.flushStatementTimeoutMs,
      () => verwerfen?.(abgelaufen),
    );
    if (!rechtzeitig) throw abgelaufen;
  }

  function schreiben(tenantId: string, waehle: () => Zustand): Promise<void> {
    return einreihen((client, verwerfen) => innerhalbSchreibfrist(sichern(client, tenantId, waehle()), verwerfen));
  }

  function bestand(tenantId: string): Zustand {
    const { tenants, numbers, provisioningJobs } = requireState();
    return {
      tenants: tenants.filter(({ id }) => id === tenantId),
      numbers: numbers.filter((zeile) => zeile.tenantId === tenantId),
      provisioningJobs: provisioningJobs.filter((zeile) => zeile.tenantId === tenantId),
    };
  }

  function offeneZeilen(tenantId: string): Zustand {
    const { numbers, provisioningJobs } = bestand(tenantId);
    return {
      tenants: [],
      numbers: numbers.filter(nummernSchreiber.istOffen),
      provisioningJobs: provisioningJobs.filter(auftraegeSchreiber.istOffen),
    };
  }

  function zuruecknehmen({ numbers, provisioningJobs }: Zustand): void {
    const gescheitert = [...numbers.filter(nummernSchreiber.istNeu), ...provisioningJobs.filter(auftraegeSchreiber.istNeu)];
    for (const zeile of gescheitert) zurueckgenommen.add(zeile);
    const zustand = requireState();
    const bleibt = (zeile: object): boolean => !zurueckgenommen.has(zeile);
    zustand.numbers = zustand.numbers.filter(bleibt);
    zustand.provisioningJobs = zustand.provisioningJobs.filter(bleibt);
  }

  async function zuruecknehmenNachFehler(tenantId: string, beimAufruf: Zustand, fehler: unknown): Promise<void> {
    const schreiber = { nummernSchreiber, auftraegeSchreiber };
    const behalten = (client: Client, verwerfen?: Verwerfen): Promise<void> =>
      innerhalbSchreibfrist(committeteNeuanlageBehalten(client, { ...beimAufruf, tenantId }, schreiber), verwerfen);
    if (Reflect.get(Object(fehler), "message") === FRIST_ABGELAUFEN && !(await einreihen(behalten).then(() => true, () => false))) return;
    zuruecknehmen(beimAufruf);
  }

  async function nummernSichern(tenantId: string, optionen?: Sicherung): Promise<void> {
    const beimAufruf = bestand(tenantId);
    try {
      await schreiben(tenantId, () => {
        if ([...beimAufruf.numbers, ...beimAufruf.provisioningJobs].some((zeile) => zurueckgenommen.has(zeile)))
          throw new Error(NEUANLAGE_ZURUECKGENOMMEN);
        return bestand(tenantId);
      });
    } catch (fehler) {
      if (optionen?.neuanlageZuruecknehmen === true) await zuruecknehmenNachFehler(tenantId, beimAufruf, fehler);
      fehlgeschlagen.add(tenantId);
      throw fehler;
    }
  }

  async function nummernWiederholen(): Promise<void> {
    for (const tenantId of fehlgeschlagen) {
      await schreiben(tenantId, () => offeneZeilen(tenantId)).catch((fehler: unknown) => {
        console.error(`${NACHSCHREIBEN_FEHLGESCHLAGEN}${tenantId}: ${String(Reflect.get(Object(fehler), "message"))}`);
      });
      const offen = offeneZeilen(tenantId);
      if (offen.numbers.length + offen.provisioningJobs.length === 0) fehlgeschlagen.delete(tenantId);
    }
    if (fehlgeschlagen.size > 0) throw new Error(`${NOCH_OFFEN}${[...fehlgeschlagen].join(",")}`);
  }

  return { nummernSichern, nummernWiederholen, hatOffeneSchreibungen: (tenantId) => fehlgeschlagen.has(tenantId) };
}
