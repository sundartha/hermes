import { MS_PER_DAY, MS_PER_MINUTE } from "../utils/timer.ts";
import type { Erklaerung, Widerruf } from "./widerruf-erklaerung.ts";

const WIDERRUFE_JE_ADRESSE_UND_TAG = 5;
const ERSTE_WIEDERHOLUNG_NACH_MINUTEN = 10;
const ERSTE_WIEDERHOLUNG_NACH_MS = ERSTE_WIEDERHOLUNG_NACH_MINUTEN * MS_PER_MINUTE;

interface Zeile {
  id: string | number;
  anzahl: number;
  tenant_id: string;
}

interface Client {
  query: (sql: string, werte?: unknown[]) => Promise<{ rows: Zeile[] }>;
}

export interface Runner {
  withClient: <T>(arbeit: (client: Client) => Promise<T>) => Promise<T>;
}

const ADRESSE_SPERREN_SQL = "SELECT pg_advisory_xact_lock(hashtext('widerruf:' || lower($1::text)))";
const ZAEHLEN_SQL =
  "SELECT count(*)::int AS anzahl FROM widerruf WHERE lower(email) = lower($1) AND eingegangen_at > $2";
const ANLEGEN_SQL = `INSERT INTO widerruf (eingegangen_at, name, vertrag, email, sprache, zustellung_ab)
  VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`;
const BESTAETIGT_SQL = "UPDATE widerruf SET bestaetigt_at = $2 WHERE id = $1";
const GEMELDET_SQL = "UPDATE widerruf SET gemeldet_at = $2 WHERE id = $1";
const MANDANTEN_SQL = "SELECT DISTINCT tenant_id FROM account WHERE email = lower($1) LIMIT 2";

export interface WiderrufAblage {
  anlegen: (erklaerung: Erklaerung, jetzt: Date) => Promise<Widerruf | null>;
  alsBestaetigtMerken: (id: string, jetzt: Date) => Promise<void>;
  alsGemeldetMerken: (id: string, jetzt: Date) => Promise<void>;
  mandantZuEmail: (email: string) => Promise<string | null>;
}

async function legeAnWennFrei(client: Client, erklaerung: Erklaerung, jetzt: Date): Promise<Widerruf | null> {
  const { name, vertrag, email, sprache } = erklaerung;
  await client.query(ADRESSE_SPERREN_SQL, [email]);
  const gezaehlt = await client.query(ZAEHLEN_SQL, [email, new Date(jetzt.getTime() - MS_PER_DAY)]);
  if (Number(gezaehlt.rows[0]?.anzahl) >= WIDERRUFE_JE_ADRESSE_UND_TAG) return null;
  const zustellungAb = new Date(jetzt.getTime() + ERSTE_WIEDERHOLUNG_NACH_MS);
  const angelegt = await client.query(ANLEGEN_SQL, [jetzt, name, vertrag, email, sprache, zustellungAb]);
  return { ...erklaerung, id: String(angelegt.rows[0]?.id), eingegangenAt: jetzt };
}

export function makeWiderrufAblage(runner: Runner): WiderrufAblage {
  return {
    anlegen: (erklaerung, jetzt) =>
      runner.withClient(async (client) => {
        await client.query("BEGIN");
        try {
          const widerruf = await legeAnWennFrei(client, erklaerung, jetzt);
          await client.query("COMMIT");
          return widerruf;
        } catch (err) {
          await client.query("ROLLBACK");
          throw err;
        }
      }),
    async alsBestaetigtMerken(id, jetzt) {
      await runner.withClient((client) => client.query(BESTAETIGT_SQL, [id, jetzt]));
    },
    async alsGemeldetMerken(id, jetzt) {
      await runner.withClient((client) => client.query(GEMELDET_SQL, [id, jetzt]));
    },
    async mandantZuEmail(email) {
      const { rows } = await runner.withClient((client) => client.query(MANDANTEN_SQL, [email]));
      const [erster, zweiter] = rows;
      return erster && !zweiter ? erster.tenant_id : null;
    },
  };
}
