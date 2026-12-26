import { LEITUNGSPLATZ_DB_FRIST_MS } from "../begriffe/speicher.ts";
import {
  BEDARF,
  LEITUNGSPLATZ_ENTSCHEIDUNG,
  RICHTUNG,
  WARTE_ABLAUF_S,
  WARTE_ANBIETER,
  belegungAus,
  entscheideAus,
  entscheideWartendeAus,
  ladeGrenzen,
} from "./leitungsplaetze.js";
import { loescheWecker, stelleWecker } from "../utils/zeitquelle.ts";

const FRIST_SQL = `SELECT set_config('statement_timeout', $1, true), set_config('lock_timeout', $1, true)`;
const SPERRE_SQL = `SELECT pg_advisory_xact_lock(2665, 1)`;
const ABGELAUFENE_LOESCHEN_SQL = `DELETE FROM leitungsplatz WHERE ablauf_um <= now()`;
const ZEILEN_SQL = `SELECT anbieter, call_id AS "callId", tenant_id AS "tenantId", richtung FROM leitungsplatz`;
const AKTUELLE_ZEILEN_SQL = `${ZEILEN_SQL} WHERE ablauf_um > now()`;
const BELEGEN_SQL = `
  INSERT INTO leitungsplatz (call_id, anbieter, tenant_id, ablauf_um, richtung)
  SELECT $1, anbieter, $2, COALESCE(now() + make_interval(secs => $4), 'infinity'), $5 FROM unnest($3::text[]) AS anbieter`;
const BELEGEN_EINGEHEND_SQL = `${BELEGEN_SQL} ON CONFLICT DO NOTHING`;
const OHNE_ABLAUF = null;
const LAUFENDEN_ANRUF_HALTEN_SQL = `SELECT 1 FROM anruf_frist WHERE call_id = $1 AND art = 'beginn' FOR KEY SHARE`;
const BELEGTE_ANRUFE_SQL = `SELECT DISTINCT call_id AS "callId" FROM leitungsplatz WHERE ablauf_um > now() AND richtung <> $2 AND call_id = ANY($1::text[])`;
const WARTEPLATZ_LOESCHEN_SQL = `DELETE FROM leitungsplatz WHERE call_id = $1 AND richtung = $2`;
const FREIGEBEN_SQL = `DELETE FROM leitungsplatz WHERE call_id = $1`;

export const PLATZART = Object.freeze({ AUSGEHEND: "ausgehend", WARTEND: "wartend" });

async function verhindereEndeFallsAnrufLaeuft(client, callId) {
  const { rows } = await client.query(LAUFENDEN_ANRUF_HALTEN_SQL, [callId]);
  return rows.length > 0;
}

export async function belegeAufVerbindung({ client, art, anfrage, grenzen }) {
  if (!(await verhindereEndeFallsAnrufLaeuft(client, anfrage.callId))) return LEITUNGSPLATZ_ENTSCHEIDUNG.ANBIETER_VOLL;
  await client.query(SPERRE_SQL);
  await client.query(ABGELAUFENE_LOESCHEN_SQL);
  const { rows } = await client.query(ZEILEN_SQL);
  const { callId, tenantId, weg, hoechstzahlKunde } = anfrage;
  if (art === PLATZART.WARTEND) {
    const entscheidung = entscheideWartendeAus(rows, { tenantId });
    if (entscheidung === LEITUNGSPLATZ_ENTSCHEIDUNG.FREI)
      await client.query(BELEGEN_SQL, [callId, tenantId, [WARTE_ANBIETER], WARTE_ABLAUF_S, RICHTUNG.WARTEND]);
    return entscheidung;
  }
  const entscheidung = entscheideAus(rows, { tenantId, weg, hoechstzahlKunde }, grenzen);
  if (entscheidung === LEITUNGSPLATZ_ENTSCHEIDUNG.FREI) {
    await client.query(WARTEPLATZ_LOESCHEN_SQL, [callId, RICHTUNG.WARTEND]);
    await client.query(BELEGEN_SQL, [callId, tenantId, BEDARF[weg], OHNE_ABLAUF, RICHTUNG.AUSGEHEND]);
  }
  return entscheidung;
}

export const PLATZ_FRIST_SQL = FRIST_SQL;

function macheInTransaktion(runner) {
  const transaktion = (arbeit, abbruch, callId) =>
    runner.withClient(async (client) => {
      await client.query("BEGIN");
      try {
        await client.query(FRIST_SQL, [String(LEITUNGSPLATZ_DB_FRIST_MS)]);
        const ergebnis = await arbeit(client);
        if (abbruch.abgelaufen) throw new Error("Frist abgelaufen, Transaktion zurueckgerollt");
        await client.query("COMMIT");
        if (abbruch.abgelaufen && callId) await spaetFreigeben(client, callId);
        return ergebnis;
      } catch (fehler) {
        await client.query("ROLLBACK").catch(() => {});
        throw fehler;
      }
    });

  const spaetFreigeben = (client, callId) =>
    client.query(FREIGEBEN_SQL, [callId]).catch((fehler) => {
      console.error("[leitungsplaetze] Platz nach spaetem COMMIT nicht freigegeben, bleibt bis zum Ende des Anrufs belegt:", fehler.message);
    });

  const inTransaktion = (arbeit, callId) => {
    let timer;
    const abbruch = { abgelaufen: false };
    const frist = new Promise((aufgeloest, abgelehnt) => {
      timer = stelleWecker(() => {
        abbruch.abgelaufen = true;
        abgelehnt(new Error(`Frist von ${LEITUNGSPLATZ_DB_FRIST_MS} ms ueberschritten`));
      }, LEITUNGSPLATZ_DB_FRIST_MS);
    });
    const lauf = transaktion(arbeit, abbruch, callId);
    lauf.catch(() => {});
    return Promise.race([lauf, frist]).finally(() => loescheWecker(timer));
  };
  return inTransaktion;
}

export function makePostgresLeitungsplaetze(runner) {
  const inTransaktion = macheInTransaktion(runner);

  const imZweifelVoll = (fehler) => {
    console.error("[leitungsplaetze] Datenbank nicht erreichbar, ausgehend abgelehnt:", fehler.message);
    return { entscheidung: LEITUNGSPLATZ_ENTSCHEIDUNG.ANBIETER_VOLL };
  };

  async function pruefenAusgehend(anfrage) {
    try {
      const { rows } = await inTransaktion((client) => client.query(AKTUELLE_ZEILEN_SQL));
      return entscheideAus(rows, anfrage, await ladeGrenzen());
    } catch (fehler) {
      return imZweifelVoll(fehler).entscheidung;
    }
  }

  const unterSperre = (callId, belegen) => inTransaktion((client) => belegen(client), callId);

  async function belegenAusgehend({ callId, tenantId, weg, hoechstzahlKunde }) {
    try {
      const grenzen = await ladeGrenzen();
      const anfrage = { callId, tenantId, weg, hoechstzahlKunde };
      return { entscheidung: await unterSperre(callId, (client) => belegeAufVerbindung({ client, art: PLATZART.AUSGEHEND, anfrage, grenzen })) };
    } catch (fehler) {
      return imZweifelVoll(fehler);
    }
  }

  async function belegenEingehend({ callId, tenantId, weg }) {
    try {
      await inTransaktion(async (client) => {
        if (!(await verhindereEndeFallsAnrufLaeuft(client, callId))) return;
        await client.query(BELEGEN_EINGEHEND_SQL, [callId, tenantId, BEDARF[weg], OHNE_ABLAUF, RICHTUNG.EINGEHEND]);
      });
    } catch (fehler) {
      console.error("[leitungsplaetze] Eingehend nicht gezaehlt:", fehler.message);
    }
  }

  async function freigeben(callId) {
    try {
      await inTransaktion((client) => client.query(FREIGEBEN_SQL, [callId]));
    } catch (fehler) {
      console.error("[leitungsplaetze] Platz nicht freigegeben, bleibt bis zum Ende des Anrufs belegt:", fehler.message);
    }
  }

  async function belegung() {
    const { rows } = await inTransaktion((client) => client.query(AKTUELLE_ZEILEN_SQL));
    return belegungAus(rows, await ladeGrenzen());
  }

  async function belegteAnrufe(callIds) {
    const { rows } = await inTransaktion((client) => client.query(BELEGTE_ANRUFE_SQL, [callIds, RICHTUNG.WARTEND]));
    return new Set(rows.map((zeile) => zeile.callId));
  }

  return { pruefenAusgehend, belegenAusgehend, belegenEingehend, freigeben, belegung, belegteAnrufe };
}
