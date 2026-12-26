import type { Anruf, AnspruchAnfrage, AnspruchErgebnis, EingehendAnfrage, Leser, Platzanfrage } from "../begriffe/speicher.ts";
import { ANRUF_SPERRE_FRIST_MS, ANRUF_SPERRE_NAMENSRAUM, EINGEHEND_PLATZ_FRIST_MS, LEITUNGSPLATZ_DB_FRIST_MS } from "../begriffe/speicher.ts";
import { fehlerText } from "../utils/fehler-text.ts";
import { AKTIVE_SQL } from "./aktive-anrufe-sql.js";
import { ZAEHLEN_SQL } from "./anrufe.js";
import { PLATZART, PLATZ_FRIST_SQL, belegeAufVerbindung } from "./leitungsplaetze-pg.js";
import { LEITUNGSPLATZ_ENTSCHEIDUNG, ladeGrenzen } from "./leitungsplaetze.js";

const FRIST_SQL = `SELECT set_config('lock_timeout', $1, true), set_config('statement_timeout', $1, true)`;
const MANDANT_SQL = `SELECT set_config('app.current_tenant', $1, true)`;
const SPERRE_SQL = `SELECT pg_advisory_xact_lock($1, hashtext($2))`;
const SAVEPOINT_SQL = "SAVEPOINT platz";
const ZURUECK_SQL = "ROLLBACK TO SAVEPOINT platz";
const PLATZ_FEHLER = "[leitungsplaetze] Datenbank nicht erreichbar, ausgehend abgelehnt:";
const EINGEHEND_FEHLER = "[leitungsplaetze] Eingehend nicht gezaehlt:";
const AKTIVE_FEHLER = "[pg] aktive anrufe lesen fehlgeschlagen:";

interface Verbindung {
  query: (text: string, werte?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;
}

interface Lesen {
  gelungen: (gelesen: unknown[]) => void;
  gescheitert: () => void;
}

interface Abhaengigkeiten {
  runner: { withClient: <T>(arbeit: (client: Verbindung) => Promise<T>) => Promise<T> };
  wache: { lesenBeginnt: (tenantId: string) => Lesen };
  zeilenZuAnrufen: (zeilen: unknown[], segmente: unknown[], punkte: unknown[]) => unknown[];
  baueAnruf: (felder: object) => Anruf;
  schreibeAnrufZeile: (client: Verbindung, tenantId: string, call: Anruf) => Promise<unknown>;
  uebernehme: (call: Anruf) => void | Promise<void>;
  zuruecknehmen: (call: Anruf) => Promise<void>;
  schreibeJeAnruf: <T>(callId: string, arbeit: () => Promise<T>) => Promise<T>;
  meldeVerlust: (fehler: unknown) => void;
}

interface Schritt {
  client: Verbindung;
  bestaetige: () => Promise<void>;
}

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

interface Platzversuch {
  client: Verbindung;
  art: string;
  anfrage: object;
  grenzen?: unknown;
  fristMs: number;
  beiFehler: (fehler: unknown) => string;
}

async function versuchePlatz({ client, art, anfrage, grenzen, fristMs, beiFehler }: Platzversuch): Promise<string> {
  await client.query(SAVEPOINT_SQL);
  try {
    await client.query(PLATZ_FRIST_SQL, [String(fristMs)]);
    const entscheidung: string = await belegeAufVerbindung({ client, art, anfrage, grenzen });
    await client.query("RELEASE SAVEPOINT platz");
    return entscheidung;
  } catch (fehler) {
    await client.query(ZURUECK_SQL);
    return beiFehler(fehler);
  }
}

function imZweifelVoll(fehler: unknown): string {
  console.error(PLATZ_FEHLER, fehlerText(fehler));
  return LEITUNGSPLATZ_ENTSCHEIDUNG.ANBIETER_VOLL;
}

async function belegePlatz({ client, callId, platz, wartet }: { client: Verbindung; callId: string; platz: Platzanfrage; wartet: boolean }) {
  const versuch = { client, anfrage: { ...platz, callId }, grenzen: await ladeGrenzen(), fristMs: LEITUNGSPLATZ_DB_FRIST_MS, beiFehler: imZweifelVoll };
  if (!wartet) {
    const entscheidung = await versuchePlatz({ ...versuch, art: PLATZART.AUSGEHEND });
    if (entscheidung === LEITUNGSPLATZ_ENTSCHEIDUNG.FREI) return { wartet: false, abgelehnt: null };
    if (entscheidung !== LEITUNGSPLATZ_ENTSCHEIDUNG.ANBIETER_VOLL) return { wartet: false, abgelehnt: entscheidung };
  }
  const warteplatz = await versuchePlatz({ ...versuch, art: PLATZART.WARTEND });
  return { wartet: true, abgelehnt: warteplatz === LEITUNGSPLATZ_ENTSCHEIDUNG.FREI ? null : warteplatz };
}

interface AnrufAnspruch {
  beanspruecheAnruf: (anfrage: AnspruchAnfrage) => Promise<AnspruchErgebnis>;
  beanspruecheEingehend: (anfrage: EingehendAnfrage) => Promise<Anruf | null>;
}

export function macheAnrufAnspruch(abh: Abhaengigkeiten): AnrufAnspruch {
  const { wache, zeilenZuAnrufen, schreibeAnrufZeile } = abh;

  async function inTransaktion<E>({ call, tenantId }: { call: Anruf; tenantId: string }, arbeit: (schritt: Schritt) => Promise<E>): Promise<E> {
    const commit = { begonnen: false };
    const transaktion = async (client: Verbindung): Promise<E> => {
      const bestaetige = async (): Promise<void> => {
        commit.begonnen = true;
        await client.query("COMMIT");
      };
      await client.query("BEGIN");
      try {
        await client.query(FRIST_SQL, [String(ANRUF_SPERRE_FRIST_MS)]);
        await client.query(MANDANT_SQL, [tenantId]);
        const ergebnis = await arbeit({ client, bestaetige });
        if (!commit.begonnen) await client.query("ROLLBACK");
        return ergebnis;
      } catch (fehler) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw fehler;
      }
    };
    let ergebnis: E;
    try {
      ergebnis = await abh.runner.withClient(transaktion);
    } catch (fehler) {
      if (commit.begonnen) await abh.zuruecknehmen(call);
      throw fehler;
    }
    if (commit.begonnen) await abh.uebernehme(call);
    return ergebnis;
  }

  async function beanspruecheAnruf({ felder, tenantId, platz, wartet, pruefe, messung }: AnspruchAnfrage): Promise<AnspruchErgebnis> {
    const call = abh.baueAnruf(felder);
    return inTransaktion({ call, tenantId }, async ({ client, bestaetige }): Promise<AnspruchErgebnis> => {
      await client.query(SPERRE_SQL, [ANRUF_SPERRE_NAMENSRAUM, tenantId]);
      const vorab = await pruefe(macheLeser({ client, tenantId, wache, zeilenZuAnrufen }));
      if (vorab) return { vorab };
      messung.stoppeSperre();
      await messung.teil("ms_speichern", () => schreibeAnrufZeile(client, tenantId, call));
      const ausgang = await messung.teil("ms_platz", async () => {
        const belegt = await belegePlatz({ client, callId: call.id, platz, wartet });
        if (!belegt.abgelehnt) await bestaetige();
        return belegt;
      });
      return ausgang.abgelehnt ? { abgelehnt: ausgang.abgelehnt } : { call, wartet: ausgang.wartet };
    });
  }

  function trotzdemAnnehmen(fehler: unknown): string {
    console.error(EINGEHEND_FEHLER, fehlerText(fehler));
    abh.meldeVerlust(fehler);
    return LEITUNGSPLATZ_ENTSCHEIDUNG.FREI;
  }

  async function beanspruecheEingehend({ felder, tenantId, weg }: EingehendAnfrage): Promise<Anruf | null> {
    const call = abh.baueAnruf(felder);
    return abh.schreibeJeAnruf(call.id, () =>
      inTransaktion({ call, tenantId }, async ({ client, bestaetige }): Promise<Anruf | null> => {
        await schreibeAnrufZeile(client, tenantId, call);
        const entscheidung = await versuchePlatz({
          client,
          art: PLATZART.EINGEHEND,
          anfrage: { callId: call.id, tenantId, weg },
          fristMs: EINGEHEND_PLATZ_FRIST_MS,
          beiFehler: trotzdemAnnehmen,
        });
        if (entscheidung === LEITUNGSPLATZ_ENTSCHEIDUNG.KUNDE_VOLL) return null;
        await bestaetige();
        return call;
      }),
    );
  }

  return { beanspruecheAnruf, beanspruecheEingehend };
}
