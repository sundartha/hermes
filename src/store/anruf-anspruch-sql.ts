import { ANRUF_SPERRE_FRIST_MS, ANRUF_SPERRE_NAMENSRAUM, LEITUNGSPLATZ_DB_FRIST_MS } from "../begriffe/speicher.ts";
import { fehlerText } from "../utils/fehler-text.ts";
import { AKTIVE_SQL } from "./aktive-anrufe-sql.js";
import { ZAEHLEN_SQL } from "./anrufe.js";
import { FREIGEBEN_SQL, PLATZART, PLATZ_FRIST_SQL, belegeAufVerbindung } from "./leitungsplaetze-pg.js";
import { LEITUNGSPLATZ_ENTSCHEIDUNG, ladeGrenzen } from "./leitungsplaetze.js";

const FRIST_SQL = `SELECT set_config('lock_timeout', $1, true), set_config('statement_timeout', $1, true)`;
const MANDANT_SQL = `SELECT set_config('app.current_tenant', $1, true)`;
const SPERRE_SQL = `SELECT pg_advisory_xact_lock($1, hashtext($2))`;
const SAVEPOINT_SQL = "SAVEPOINT platz";
const ZURUECK_SQL = "ROLLBACK TO SAVEPOINT platz";
const FREIGEBEN_FEHLER = "[anruf-anspruch] Platz nach unklarem COMMIT nicht freigegeben:";
const PLATZ_FEHLER = "[leitungsplaetze] Datenbank nicht erreichbar, ausgehend abgelehnt:";
const AKTIVE_FEHLER = "[pg] aktive anrufe lesen fehlgeschlagen:";

interface Verbindung {
  query: (text: string, werte?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;
}

interface Anruf {
  id: string;
  tenantId: string;
}

interface Lesen {
  gelungen: (gelesen: unknown[]) => void;
  gescheitert: () => void;
}

export interface Leser<A = unknown> {
  aktiveAnrufe: () => Promise<A[]>;
  zaehleAusgehend: (sinceIso: string, filter: { tenantId: string; requestedBy?: string | null; to?: string | null }) => Promise<number>;
}

export interface Messung {
  stoppeSperre: () => void;
  teil: <T>(name: string, lauf: () => Promise<T>) => Promise<T>;
}

export interface Platzanfrage {
  tenantId: string;
  weg: string;
  hoechstzahlKunde: number;
  maxDauerS: number | undefined;
}

export interface AnspruchAnfrage<A = unknown, V = object> {
  felder: object;
  tenantId: string;
  platz: Platzanfrage;
  wartet: boolean;
  pruefe: (leser: Leser<A>) => Promise<V | null | undefined>;
  messung?: Messung | undefined;
}

export type AnspruchErgebnis<A = Anruf, V = object> =
  | { vorab: V }
  | { abgelehnt: string }
  | { call: A; wartet: boolean };

interface Abhaengigkeiten {
  runner: { withClient: <T>(arbeit: (client: Verbindung) => Promise<T>) => Promise<T> };
  wache: { lesenBeginnt: (tenantId: string) => Lesen };
  zeilenZuAnrufen: (zeilen: unknown[], segmente: unknown[], punkte: unknown[]) => unknown[];
  baueAnruf: (felder: object) => Anruf;
  schreibeAnrufZeile: (client: Verbindung, tenantId: string, call: Anruf) => Promise<unknown>;
  uebernehme: (call: Anruf) => void;
  zuruecknehmen: (call: Anruf) => Promise<void>;
}

const ohneMessung: Messung = { stoppeSperre: () => undefined, teil: (_name, lauf) => lauf() };

function macheLeser({ client, tenantId, wache, zeilenZuAnrufen }: { client: Verbindung; tenantId: string } & Pick<Abhaengigkeiten, "wache" | "zeilenZuAnrufen">): Leser {
  return {
    async aktiveAnrufe() {
      const lesen = wache.lesenBeginnt(tenantId);
      try {
        const gelesen = zeilenZuAnrufen((await client.query(AKTIVE_SQL, [tenantId])).rows, [], []);
        lesen.gelungen(gelesen);
        return gelesen;
      } catch (fehler) {
        lesen.gescheitert();
        console.error(AKTIVE_FEHLER, fehlerText(fehler));
        throw fehler;
      }
    },
    async zaehleAusgehend(sinceIso, { tenantId: mandant, requestedBy = null, to = null }) {
      const { rows } = await client.query(ZAEHLEN_SQL, [mandant, sinceIso, requestedBy, to]);
      return Number(rows[0]?.["anzahl"]);
    },
  };
}

async function versuchePlatz({ client, art, anfrage, grenzen }: { client: Verbindung; art: string; anfrage: object; grenzen: unknown }): Promise<string> {
  await client.query(SAVEPOINT_SQL);
  try {
    await client.query(PLATZ_FRIST_SQL, [String(LEITUNGSPLATZ_DB_FRIST_MS)]);
    const entscheidung: string = await belegeAufVerbindung({ client, art, anfrage, grenzen });
    await client.query("RELEASE SAVEPOINT platz");
    return entscheidung;
  } catch (fehler) {
    await client.query(ZURUECK_SQL);
    console.error(PLATZ_FEHLER, fehlerText(fehler));
    return LEITUNGSPLATZ_ENTSCHEIDUNG.ANBIETER_VOLL;
  }
}

async function belegePlatz({ client, callId, platz, wartet }: { client: Verbindung; callId: string; platz: Platzanfrage; wartet: boolean }) {
  const grenzen = await ladeGrenzen();
  const anfrage = { ...platz, callId };
  if (!wartet) {
    const entscheidung = await versuchePlatz({ client, art: PLATZART.AUSGEHEND, anfrage, grenzen });
    if (entscheidung === LEITUNGSPLATZ_ENTSCHEIDUNG.FREI) return { wartet: false, abgelehnt: null };
    if (entscheidung !== LEITUNGSPLATZ_ENTSCHEIDUNG.ANBIETER_VOLL) return { wartet: false, abgelehnt: entscheidung };
  }
  const warteplatz = await versuchePlatz({ client, art: PLATZART.WARTEND, anfrage, grenzen });
  return { wartet: true, abgelehnt: warteplatz === LEITUNGSPLATZ_ENTSCHEIDUNG.FREI ? null : warteplatz };
}

export function macheAnrufAnspruch(abh: Abhaengigkeiten) {
  const { runner, wache, zeilenZuAnrufen, schreibeAnrufZeile } = abh;

  async function inTransaktion({ client, call, anfrage, commitBegonnen }: { client: Verbindung; call: Anruf; anfrage: AnspruchAnfrage; commitBegonnen: () => void }): Promise<AnspruchErgebnis> {
    const { tenantId, platz, wartet, pruefe, messung = ohneMessung } = anfrage;
    await client.query("BEGIN");
    try {
      await client.query(FRIST_SQL, [String(ANRUF_SPERRE_FRIST_MS)]);
      await client.query(MANDANT_SQL, [tenantId]);
      await client.query(SPERRE_SQL, [ANRUF_SPERRE_NAMENSRAUM, tenantId]);
      const vorab = await pruefe(macheLeser({ client, tenantId, wache, zeilenZuAnrufen }));
      if (vorab) {
        await client.query("ROLLBACK");
        return { vorab };
      }
      messung.stoppeSperre();
      await messung.teil("ms_speichern", () => schreibeAnrufZeile(client, tenantId, call));
      const ausgang = await messung.teil("ms_platz", async () => {
        const belegt = await belegePlatz({ client, callId: call.id, platz, wartet });
        if (belegt.abgelehnt) return belegt;
        commitBegonnen();
        await client.query("COMMIT");
        return belegt;
      });
      if (ausgang.abgelehnt) {
        await client.query("ROLLBACK");
        return { abgelehnt: ausgang.abgelehnt };
      }
      return { call, wartet: ausgang.wartet };
    } catch (fehler) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw fehler;
    }
  }

  async function gleicheAus(call: Anruf) {
    await runner
      .withClient((client) => client.query(FREIGEBEN_SQL, [call.id]))
      .catch((fehler: unknown) => {
        console.error(FREIGEBEN_FEHLER, fehlerText(fehler));
      });
    await abh.zuruecknehmen(call);
  }

  return async function beanspruecheAnruf(anfrage: AnspruchAnfrage): Promise<AnspruchErgebnis> {
    const call = abh.baueAnruf(anfrage.felder);
    const stand = { unklar: false };
    const commitBegonnen = () => {
      stand.unklar = true;
    };
    let ergebnis: AnspruchErgebnis;
    try {
      ergebnis = await runner.withClient((client) => inTransaktion({ client, call, anfrage, commitBegonnen }));
    } catch (fehler) {
      if (stand.unklar) await gleicheAus(call);
      throw fehler;
    }
    if ("call" in ergebnis) abh.uebernehme(ergebnis.call);
    return ergebnis;
  };
}
