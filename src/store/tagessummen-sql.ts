import { liesUeberAlleKunden } from "../db/ueber-alle-kunden.ts";
import { MS_PER_DAY, jetztDatum } from "../utils/eingang.ts";
import { tagesmesswerte, type AnrufeZeile, type Tagessummen } from "./tagessummen.ts";

const FRIST_MS = 2000;

const ANRUFE_DES_TAGES_SQL = `SELECT direction AS richtung, answered_at IS NOT NULL AS abgehoben, ended_at IS NOT NULL AS beendet, status,
    split_part(failure_reason, ':', 1) AS grund, count(*)::int AS anzahl,
    COALESCE(sum(CASE WHEN pg_input_is_valid(answered_at, 'timestamptz') AND pg_input_is_valid(ended_at, 'timestamptz')
      THEN extract(epoch FROM ended_at::timestamptz - answered_at::timestamptz) END), 0)::float8 AS "gespraechSekunden",
    COALESCE(sum(CASE WHEN jsonb_typeof(consults) = 'array' THEN jsonb_array_length(consults) END), 0)::int AS rueckfragen,
    COALESCE(sum(kosten.gesamt_mikro_usd), 0)::float8 AS "kostenMikroUsd"
  FROM call LEFT JOIN anruf_kosten_gesamt kosten ON kosten.call_id = call.id
  WHERE started_at >= $1 COLLATE "C" AND started_at < $2 COLLATE "C"
  GROUP BY 1, 2, 3, 4, 5`;

type Laeufer = Parameters<typeof liesUeberAlleKunden<AnrufeZeile>>[0];

const utcTag = (zeitpunkt: Date): string => zeitpunkt.toISOString().slice(0, "JJJJ-MM-TT".length);

export const macheTagessummen = (runner: Laeufer) => async (): Promise<Tagessummen> => {
  const jetzt = jetztDatum();
  const werte = [utcTag(jetzt), utcTag(new Date(jetzt.getTime() + MS_PER_DAY))];
  return tagesmesswerte(await liesUeberAlleKunden(runner, ANRUFE_DES_TAGES_SQL, { werte, fristMs: FRIST_MS }));
};
