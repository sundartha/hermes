import { z } from "zod";

import {
  type AnspruchAnfrage,
  type AnspruchErgebnis,
  type EingehendAnfrage,
  type Leser,
  type Platzanfrage,
  ANRUF_SPERRE_FRIST_MS,
  ANRUF_SPERRE_NAMENSRAUM,
  EINGEHEND_PLATZ_FRIST_MS,
  LEITUNGSPLATZ_DB_FRIST_MS,
} from "../begriffe/eingang.ts";
import { ohneZeitpunkt, pruefeZeitpunkt } from "../db/antwortfrist.ts";
import type { Verbindung } from "../db/arbeitsschritt.ts";
import { inEigenerTransaktion, kundeFestlegen } from "../db/im-mandanten-arbeit.ts";
import { fehlerText } from "../utils/eingang.ts";
import { AKTIVE_SQL } from "./aktive-anrufe-sql.js";
import { ZAEHLEN_SQL } from "./anrufe.js";
import { PLATZART, PLATZ_FRIST_SQL, belegeAufVerbindung } from "./leitungsplaetze-pg.js";
import { LEITUNGSPLATZ_ENTSCHEIDUNG, ladeGrenzen } from "./leitungsplaetze.js";
import type { NeuerAnruf } from "./neuer-anruf.ts";
import type { Runner } from "./schreibvorgaenge.ts";

const GRUND = "Der Anruf muss vor dem Waehlen gespeichert sein, eine Ablehnung rollt zurueck";
const SPERRE_SQL = `SELECT pg_advisory_xact_lock($1, hashtext($2))`;
const SAVEPOINT_SQL = "SAVEPOINT platz";
const ZURUECK_SQL = "ROLLBACK TO SAVEPOINT platz";
const PLATZ_FEHLER = "[leitungsplaetze] Datenbank nicht erreichbar, ausgehend abgelehnt:";
const EINGEHEND_FEHLER = "[leitungsplaetze] Eingehend nicht gezaehlt:";
const AKTIVE_FEHLER = "[pg] aktive anrufe lesen fehlgeschlagen:";

const ANZAHL = z.tuple([z.object({ anzahl: z.coerce.number() })]);

interface Abhaengigkeiten {
  runner: Runner<[client: Verbindung]>;
  zeilenZuAnrufen: (zeilen: unknown[], segmente: unknown[], punkte: unknown[]) => unknown[];
  baueAnruf: (felder: object) => NeuerAnruf;
  schreibeAnrufZeile: (client: Verbindung, call: NeuerAnruf) => Promise<unknown>;
  uebernehme: (call: NeuerAnruf) => { gezaehlt: Promise<void> };
  zuruecknehmen: (call: NeuerAnruf) => Promise<void>;
  schreibeJeAnruf: <T>(callId: string, arbeit: () => Promise<T>) => Promise<T>;
  meldeVerlust: (fehler: unknown) => void;
}

interface Vorgang {
  call: NeuerAnruf;
  tenantId: string;
  aufZaehlenWarten: boolean;
}

interface Schritt {
  client: Verbindung;
  bestaetige: () => void;
}

function macheLeser({ client, tenantId, zeilenZuAnrufen }: { client: Verbindung; tenantId: string } & Pick<Abhaengigkeiten, "zeilenZuAnrufen">): Leser {
  return {
    async aktiveAnrufe() {
      try {
        return zeilenZuAnrufen((await client.query(AKTIVE_SQL, [tenantId])).rows, [], []);
      } catch (fehler) {
        console.error(AKTIVE_FEHLER, fehlerText(fehler));
        throw fehler;
      }
    },
    async zaehleAusgehend(sinceIso, { tenantId: mandant, requestedBy = null, to = null }) {
      const { rows } = await client.query(ZAEHLEN_SQL, [mandant, sinceIso, requestedBy, to]);
      return ANZAHL.parse(rows)[0].anzahl;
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
  beanspruecheAnruf: (anfrage: AnspruchAnfrage) => Promise<AnspruchErgebnis<NeuerAnruf>>;
  beanspruecheEingehend: (anfrage: EingehendAnfrage) => Promise<NeuerAnruf | null>;
}

export function macheAnrufAnspruch(abh: Abhaengigkeiten): AnrufAnspruch {
  const { zeilenZuAnrufen, schreibeAnrufZeile } = abh;

  async function inTransaktion<E>({ call, tenantId, aufZaehlenWarten }: Vorgang, arbeit: (schritt: Schritt) => Promise<E>): Promise<E> {
    const anspruch = { bestaetigt: false };
    const bestaetige = (): void => {
      pruefeZeitpunkt();
      anspruch.bestaetigt = true;
    };
    const transaktion = (client: Verbindung): Promise<E> =>
      inEigenerTransaktion(client, { grund: GRUND, fristMs: ANRUF_SPERRE_FRIST_MS, speichern: () => anspruch.bestaetigt }, async () => {
        await kundeFestlegen(client, tenantId);
        return arbeit({ client, bestaetige });
      });
    let ergebnis: E;
    try {
      ergebnis = await abh.runner.withClient(transaktion);
      if (anspruch.bestaetigt) pruefeZeitpunkt();
    } catch (fehler) {
      if (anspruch.bestaetigt) await ohneZeitpunkt(() => abh.zuruecknehmen(call));
      throw fehler;
    }
    if (anspruch.bestaetigt) {
      const { gezaehlt } = abh.uebernehme(call);
      if (aufZaehlenWarten) await gezaehlt;
    }
    return ergebnis;
  }

  async function beanspruecheAnruf({ felder, tenantId, platz, wartet, pruefe, messung }: AnspruchAnfrage): Promise<AnspruchErgebnis<NeuerAnruf>> {
    const call = abh.baueAnruf(felder);
    return inTransaktion({ call, tenantId, aufZaehlenWarten: true }, async ({ client, bestaetige }): Promise<AnspruchErgebnis<NeuerAnruf>> => {
      await client.query(SPERRE_SQL, [ANRUF_SPERRE_NAMENSRAUM, tenantId]);
      const vorab = await pruefe(macheLeser({ client, tenantId, zeilenZuAnrufen }));
      if (vorab) return { vorab };
      messung.stoppeSperre();
      await messung.teil("ms_speichern", () => schreibeAnrufZeile(client, call));
      const ausgang = await messung.teil("ms_platz", async () => {
        const belegt = await belegePlatz({ client, callId: call.id, platz, wartet });
        if (!belegt.abgelehnt) bestaetige();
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

  async function beanspruecheEingehend({ felder, tenantId, weg }: EingehendAnfrage): Promise<NeuerAnruf | null> {
    const call = abh.baueAnruf(felder);
    return abh.schreibeJeAnruf(call.id, () =>
      inTransaktion({ call, tenantId, aufZaehlenWarten: false }, async ({ client, bestaetige }): Promise<NeuerAnruf | null> => {
        await schreibeAnrufZeile(client, call);
        const entscheidung = await versuchePlatz({
          client,
          art: PLATZART.EINGEHEND,
          anfrage: { callId: call.id, tenantId, weg },
          fristMs: EINGEHEND_PLATZ_FRIST_MS,
          beiFehler: trotzdemAnnehmen,
        });
        if (entscheidung === LEITUNGSPLATZ_ENTSCHEIDUNG.KUNDE_VOLL) return null;
        bestaetige();
        return call;
      }),
    );
  }

  return { beanspruecheAnruf, beanspruecheEingehend };
}
