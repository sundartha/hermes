import { z } from "zod";

import { LEITUNGSPLATZ_DB_FRIST_MS } from "../begriffe/eingang.ts";
import {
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
} from "./leitungsplaetze.js";
import { inEigenerTransaktion, kundeFestlegen, inTransaktion as imSchrittOderTransaktion } from "../db/im-mandanten-arbeit.ts";
import { fehlerText, loescheWecker, stelleWecker } from "../utils/eingang.ts";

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

export const PLATZART = Object.freeze({ AUSGEHEND: "ausgehend", EINGEHEND: "eingehend", WARTEND: "wartend" });

async function verhindereEndeFallsAnrufLaeuft(client, callId) {
  const { rows } = await client.query(LAUFENDEN_ANRUF_HALTEN_SQL, [callId]);
  return rows.length > 0;
}

export async function belegeAufVerbindung({ client, art, anfrage, grenzen }) {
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

function macheInTransaktion(runner) {
  const transaktion = (arbeit, abbruch, callId) =>
    runner.withClient(async (client) => {
      const ergebnis = await inEigenerTransaktion(client, { grund: GRUND, fristMs: LEITUNGSPLATZ_DB_FRIST_MS }, async () => {
        const vorlaeufig = await arbeit(client);
        if (abbruch.abgelaufen) throw new Error("Frist abgelaufen, Transaktion zurueckgerollt");
        return vorlaeufig;
      });
      if (abbruch.abgelaufen && callId) await spaetFreigeben(client, callId);
      return ergebnis;
    });

  const spaetFreigeben = (client, callId) =>
    client.query(FREIGEBEN_SQL, [callId]).catch((fehler) => {
      console.error("[leitungsplaetze] Platz nach spaetem COMMIT nicht freigegeben, bleibt bis zum Ende des Anrufs belegt:", fehlerText(fehler));
    });

  const inTransaktion = (arbeit, callId) => {
    let timer;
    const abbruch = { abgelaufen: false };
    const frist = new Promise((aufgeloest, abgelehnt) => {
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

export function makePostgresLeitungsplaetze(runner) {
  const inTransaktion = macheInTransaktion(runner);

  const imZweifelVoll = (fehler) => {
    console.error("[leitungsplaetze] Datenbank nicht erreichbar, ausgehend abgelehnt:", fehlerText(fehler));
    return { entscheidung: LEITUNGSPLATZ_ENTSCHEIDUNG.ANBIETER_VOLL };
  };

  async function pruefenAusgehend(anfrage) {
    try {
      const { rows } = await inTransaktion((client) => client.query(AKTUELLE_ZEILEN_SQL));
      return entscheideAus(PLATZZEILEN.parse(rows), anfrage, await ladeGrenzen());
    } catch (fehler) {
      return imZweifelVoll(fehler).entscheidung;
    }
  }

  async function belegenAusgehend({ callId, tenantId, weg, hoechstzahlKunde }) {
    try {
      const grenzen = await ladeGrenzen();
      const anfrage = { callId, tenantId, weg, hoechstzahlKunde };
      const belegen = async (client) => {
        await kundeFestlegen(client, tenantId);
        return belegeAufVerbindung({ client, art: PLATZART.AUSGEHEND, anfrage, grenzen });
      };
      return { entscheidung: await inTransaktion(belegen, callId) };
    } catch (fehler) {
      return imZweifelVoll(fehler);
    }
  }

  async function belegung() {
    const { rows } = await inTransaktion((client) => client.query(AKTUELLE_ZEILEN_SQL));
    return belegungAus(PLATZZEILEN.parse(rows), await ladeGrenzen());
  }

  async function belegteAnrufe(callIds) {
    const { rows } = await runner.withClient((client) =>
      imSchrittOderTransaktion(client, {}, () =>
        client.query(BELEGTE_ANRUFE_SQL, [callIds, RICHTUNG.WARTEND]),
      ),
    );
    return new Set(BELEGTE.parse(rows).map((zeile) => zeile.callId));
  }

  return { pruefenAusgehend, belegenAusgehend, belegung, belegteAnrufe };
}
