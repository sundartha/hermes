import type { macheAnrufAnlegen } from "../anrufdaten/eingang.ts";
import {
  type AnspruchAnfrage,
  type AnspruchErgebnis,
  type EingehendAnfrage,
  type GespeicherterAnruf,
  type Platzanfrage,
  ANRUF_SPERRE_NAMENSRAUM,
  EINGEHEND_PLATZ_FRIST_MS,
  LEITUNGSPLATZ_DB_FRIST_MS,
} from "../begriffe/eingang.ts";
import type { schreibreihe, schreibvorgaenge } from "../store/eingang.ts";
import { fehlerText } from "../utils/eingang.ts";
import type { Verbindung } from "./fristen-sql.ts";
import { LEITUNGSPLATZ_ENTSCHEIDUNG, ladeGrenzen } from "./leitungsplaetze.ts";
import { PLATZART, PLATZ_FRIST_SQL, belegeAufVerbindung } from "./leitungsplaetze-sql.ts";

const SPERRE_SQL = `SELECT pg_advisory_xact_lock($1, hashtext($2))`;
const SAVEPOINT_SQL = "SAVEPOINT platz";
const ZURUECK_SQL = "ROLLBACK TO SAVEPOINT platz";
const PLATZ_FEHLER = "[leitungsplaetze] Datenbank nicht erreichbar, ausgehend abgelehnt:";
const EINGEHEND_FEHLER = "[leitungsplaetze] Eingehend nicht gezaehlt:";

type AnrufBeanspruchen = ReturnType<typeof macheAnrufAnlegen>["anrufBeanspruchen"];
type NeuerAnruf = ReturnType<AnrufBeanspruchen>["call"];

interface Abhaengigkeiten {
  schreibvorgaenge: Pick<typeof schreibvorgaenge, "merke" | "meldeVerlust">;
  schreibreihe: Pick<typeof schreibreihe, "schreibeJeAnruf">;
  anrufBeanspruchen: AnrufBeanspruchen;
}

type Platzversuch = Parameters<typeof belegeAufVerbindung>[0] & {
  fristMs: number;
  beiFehler: (fehler: unknown) => string;
};

async function versuchePlatz({ fristMs, beiFehler, ...versuch }: Platzversuch): Promise<string> {
  const { client } = versuch;
  await client.query(SAVEPOINT_SQL);
  try {
    await client.query(PLATZ_FRIST_SQL, [String(fristMs)]);
    const entscheidung = await belegeAufVerbindung(versuch);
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
  beanspruecheAnruf: <Vorab extends object>(anfrage: AnspruchAnfrage<GespeicherterAnruf, Vorab>) => Promise<AnspruchErgebnis<NeuerAnruf, Vorab>>;
  beanspruecheEingehend: (anfrage: EingehendAnfrage) => Promise<NeuerAnruf | null>;
}

export function macheAnrufAnspruch({ schreibvorgaenge, schreibreihe, anrufBeanspruchen }: Abhaengigkeiten): AnrufAnspruch {
  async function beanspruecheAnruf<Vorab extends object>({ felder, tenantId, platz, wartet, pruefe, messung }: AnspruchAnfrage<GespeicherterAnruf, Vorab>): Promise<AnspruchErgebnis<NeuerAnruf, Vorab>> {
    const { call, inTransaktion } = anrufBeanspruchen({ felder, tenantId });
    return inTransaktion(async ({ client, leser, schreibeZeile, bestaetige }): Promise<AnspruchErgebnis<NeuerAnruf, Vorab>> => {
      await client.query(SPERRE_SQL, [ANRUF_SPERRE_NAMENSRAUM, tenantId]);
      const vorab = await pruefe(leser);
      if (vorab) return { vorab };
      messung.stoppeSperre();
      await messung.teil("ms_speichern", schreibeZeile);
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
    schreibvorgaenge.meldeVerlust(fehler);
    return LEITUNGSPLATZ_ENTSCHEIDUNG.FREI;
  }

  async function beanspruecheEingehend({ felder, tenantId, weg }: EingehendAnfrage): Promise<NeuerAnruf | null> {
    const { call, inTransaktion } = anrufBeanspruchen({ felder, tenantId });
    return schreibreihe.schreibeJeAnruf(call.id, () =>
      inTransaktion(async ({ client, schreibeZeile, bestaetige }): Promise<NeuerAnruf | null> => {
        await schreibeZeile();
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

  return {
    beanspruecheAnruf: (anfrage) => schreibvorgaenge.merke(beanspruecheAnruf(anfrage)),
    beanspruecheEingehend,
  };
}
