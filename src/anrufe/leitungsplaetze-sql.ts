import { z } from "zod";

import { LEITUNGSPLATZ_DB_FRIST_MS } from "../begriffe/eingang.ts";
import { inEigenerTransaktion, inTransaktion as imSchrittOderTransaktion, kundeFestlegen } from "../store/eingang.js";
import { fehlerText, loescheWecker, stelleWecker } from "../utils/eingang.ts";
import type { Laeufer, Verbindung } from "./fristen-sql.ts";
import {
  type Belegung,
  type Entscheidung,
  type Grenzen,
  type Platzwunsch,
  BEDARF,
  LEITUNGSPLATZ_ENTSCHEIDUNG,
  RICHTUNG,
  WARTE_ABLAUF_S,
  WARTE_ANBIETER,
  belegungAus,
  entscheideAus,
  entscheideEingehendAus,
  entscheideWartendeAus,
  ladeGrenzen,
} from "./leitungsplaetze.ts";

interface Abbruch {
  abgelaufen: boolean;
}

type Platzanfrage = Platzwunsch & { callId: string };

interface Platzversuch {
  client: Verbindung;
  anfrage: Platzanfrage;
}

type Belegungsauftrag =
  | (Platzversuch & { art: typeof PLATZART.AUSGEHEND; grenzen: Grenzen })
  | (Platzversuch & { art: typeof PLATZART.EINGEHEND; grenzen?: Grenzen })
  | (Platzversuch & { art: typeof PLATZART.WARTEND; grenzen?: Grenzen });

export interface Leitungsplaetze {
  pruefenAusgehend: (anfrage: Platzwunsch) => Promise<Entscheidung>;
  belegenAusgehend: (anfrage: Platzanfrage) => Promise<{ entscheidung: Entscheidung }>;
  belegung: () => Promise<Belegung[]>;
  belegteAnrufe: (callIds: string[]) => Promise<Set<string>>;
}

const PLATZZEILEN = z.array(z.object({ anbieter: z.string(), callId: z.string(), tenantId: z.string(), richtung: z.string() }));
const BELEGTE = z.array(z.object({ callId: z.string() }));

const GRUND = "Eine Sperre fuer alle Kunden darf nur kurz gehalten werden";
export const PLATZ_FRIST_SQL = `SELECT set_config('statement_timeout', $1, true), set_config('lock_timeout', $1, true)`;
const SPERRE_SQL = `SELECT pg_advisory_xact_lock(2665, 1)`;
const ABGELAUFENE_LOESCHEN_SQL = `DELETE FROM leitungsplatz WHERE ablauf_um <= now()`;
const ZEILEN_SQL = `SELECT anbieter, call_id AS "callId", tenant_id AS "tenantId", richtung FROM leitungsplatz`;
const AKTUELLE_ZEILEN_SQL = `${ZEILEN_SQL} WHERE ablauf_um > now()`;
const BELEGEN_SQL = `
  INSERT INTO leitungsplatz (call_id, anbieter, tenant_id, ablauf_um, richtung)
  SELECT $1, anbieter, $2, COALESCE(now() + make_interval(secs => $4), 'infinity'), $5 FROM unnest($3::text[]) AS anbieter`;
const OHNE_ABLAUF = null;
const LAUFENDEN_ANRUF_HALTEN_SQL = `SELECT 1 FROM anruf_frist WHERE call_id = $1 AND art = 'beginn' FOR KEY SHARE`;
const BELEGTE_ANRUFE_SQL = `SELECT DISTINCT call_id AS "callId" FROM leitungsplatz WHERE ablauf_um > now() AND richtung <> $2 AND call_id = ANY($1::text[])`;
const WARTEPLATZ_LOESCHEN_SQL = `DELETE FROM leitungsplatz WHERE call_id = $1 AND richtung = $2`;
const FREIGEBEN_SQL = `DELETE FROM leitungsplatz WHERE call_id = $1`;
const PLAETZE_DES_KUNDEN_LOESCHEN_SQL = `DELETE FROM leitungsplatz WHERE tenant_id = $1`;
const FRISTEN_DES_KUNDEN_LOESCHEN_SQL = `DELETE FROM anruf_frist WHERE tenant_id = $1`;

export const PLATZART = Object.freeze({ AUSGEHEND: "ausgehend", EINGEHEND: "eingehend", WARTEND: "wartend" });

async function verhindereEndeFallsAnrufLaeuft(client: Verbindung, callId: string): Promise<boolean> {
  const { rows } = await client.query(LAUFENDEN_ANRUF_HALTEN_SQL, [callId]);
  return rows.length > 0;
}

export async function belegeAufVerbindung({ client, art, anfrage, grenzen }: Belegungsauftrag): Promise<Entscheidung> {
  if (!(await verhindereEndeFallsAnrufLaeuft(client, anfrage.callId))) return LEITUNGSPLATZ_ENTSCHEIDUNG.ANBIETER_VOLL;
  await client.query(SPERRE_SQL);
  await client.query(ABGELAUFENE_LOESCHEN_SQL);
  const belegt = PLATZZEILEN.parse((await client.query(ZEILEN_SQL)).rows);
  const { callId, tenantId, weg, hoechstzahlKunde } = anfrage;
  if (art === PLATZART.WARTEND) {
    const entscheidung = entscheideWartendeAus(belegt, { tenantId });
    if (entscheidung === LEITUNGSPLATZ_ENTSCHEIDUNG.FREI)
      await client.query(BELEGEN_SQL, [callId, tenantId, [WARTE_ANBIETER], WARTE_ABLAUF_S, RICHTUNG.WARTEND]);
    return entscheidung;
  }
  if (art === PLATZART.EINGEHEND) {
    const entscheidung = entscheideEingehendAus(belegt, { tenantId });
    if (entscheidung === LEITUNGSPLATZ_ENTSCHEIDUNG.FREI)
      await client.query(BELEGEN_SQL, [callId, tenantId, BEDARF[weg], OHNE_ABLAUF, RICHTUNG.EINGEHEND]);
    return entscheidung;
  }
  const entscheidung = entscheideAus(belegt, { tenantId, weg, hoechstzahlKunde }, grenzen);
  if (entscheidung === LEITUNGSPLATZ_ENTSCHEIDUNG.FREI) {
    await client.query(WARTEPLATZ_LOESCHEN_SQL, [callId, RICHTUNG.WARTEND]);
    await client.query(BELEGEN_SQL, [callId, tenantId, BEDARF[weg], OHNE_ABLAUF, RICHTUNG.AUSGEHEND]);
  }
  return entscheidung;
}

export async function plaetzeUndFristenLoeschen(client: Verbindung, tenantId: string): Promise<void> {
  await client.query(PLAETZE_DES_KUNDEN_LOESCHEN_SQL, [tenantId]);
  await client.query(FRISTEN_DES_KUNDEN_LOESCHEN_SQL, [tenantId]);
}

function macheInTransaktion(runner: Laeufer) {
  const transaktion = <T>(arbeit: (client: Verbindung) => Promise<T>, abbruch: Abbruch, callId: string | undefined): Promise<T> =>
    runner.withClient(async (client) => {
      const ergebnis = await inEigenerTransaktion(client, { grund: GRUND, fristMs: LEITUNGSPLATZ_DB_FRIST_MS }, async () => {
        const vorlaeufig = await arbeit(client);
        if (abbruch.abgelaufen) throw new Error("Frist abgelaufen, Transaktion zurueckgerollt");
        return vorlaeufig;
      });
      if (abbruch.abgelaufen && callId) await spaetFreigeben(client, callId);
      return ergebnis;
    });

  const spaetFreigeben = (client: Verbindung, callId: string) =>
    client.query(FREIGEBEN_SQL, [callId]).catch((fehler: unknown) => {
      console.error("[leitungsplaetze] Platz nach spaetem COMMIT nicht freigegeben, bleibt bis zum Ende des Anrufs belegt:", fehlerText(fehler));
    });

  const inTransaktion = <T>(arbeit: (client: Verbindung) => Promise<T>, callId?: string): Promise<T> => {
    let timer: ReturnType<typeof stelleWecker>;
    const abbruch = { abgelaufen: false };
    const frist = new Promise<never>((aufgeloest, abgelehnt) => {
      timer = stelleWecker(() => {
        abbruch.abgelaufen = true;
        abgelehnt(new Error(`Frist von ${String(LEITUNGSPLATZ_DB_FRIST_MS)} ms ueberschritten`));
      }, LEITUNGSPLATZ_DB_FRIST_MS);
    });
    const lauf = transaktion(arbeit, abbruch, callId);
    lauf.catch(() => undefined);
    return Promise.race([lauf, frist]).finally(() => {
      loescheWecker(timer);
    });
  };
  return inTransaktion;
}

export function macheLeitungsplaetzeSql(runner: Laeufer): Leitungsplaetze {
  const inTransaktion = macheInTransaktion(runner);

  const imZweifelVoll = (fehler: unknown) => {
    console.error("[leitungsplaetze] Datenbank nicht erreichbar, ausgehend abgelehnt:", fehlerText(fehler));
    return { entscheidung: LEITUNGSPLATZ_ENTSCHEIDUNG.ANBIETER_VOLL };
  };

  async function pruefenAusgehend(anfrage: Platzwunsch): Promise<Entscheidung> {
    try {
      const { rows } = await inTransaktion((client) => client.query(AKTUELLE_ZEILEN_SQL));
      return entscheideAus(PLATZZEILEN.parse(rows), anfrage, await ladeGrenzen());
    } catch (fehler) {
      return imZweifelVoll(fehler).entscheidung;
    }
  }

  async function belegenAusgehend({ callId, tenantId, weg, hoechstzahlKunde }: Platzanfrage): Promise<{ entscheidung: Entscheidung }> {
    try {
      const grenzen = await ladeGrenzen();
      const anfrage = { callId, tenantId, weg, hoechstzahlKunde };
      const belegen = async (client: Verbindung) => {
        await kundeFestlegen(client, tenantId);
        return belegeAufVerbindung({ client, art: PLATZART.AUSGEHEND, anfrage, grenzen });
      };
      return { entscheidung: await inTransaktion(belegen, callId) };
    } catch (fehler) {
      return imZweifelVoll(fehler);
    }
  }

  async function belegung(): Promise<Belegung[]> {
    const { rows } = await inTransaktion((client) => client.query(AKTUELLE_ZEILEN_SQL));
    return belegungAus(PLATZZEILEN.parse(rows), await ladeGrenzen());
  }

  async function belegteAnrufe(callIds: string[]): Promise<Set<string>> {
    const { rows } = await runner.withClient((client) =>
      imSchrittOderTransaktion(client, {}, () =>
        client.query(BELEGTE_ANRUFE_SQL, [callIds, RICHTUNG.WARTEND]),
      ),
    );
    return new Set(BELEGTE.parse(rows).map((zeile) => zeile.callId));
  }

  return { pruefenAusgehend, belegenAusgehend, belegung, belegteAnrufe };
}
