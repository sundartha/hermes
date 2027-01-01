import { z } from "zod";

import { KUNDENZUSTAND, TENANT_STATUS } from "../begriffe/eingang.ts";
import { liesUeberAlleKunden } from "../db/ueber-alle-kunden.ts";
import { MS_PER_DAY, jetztDatum } from "../utils/eingang.ts";
import { tagesmesswerte, type Tagessummen } from "./tagessummen.ts";
import type { macheLaufendeVerbindung } from "./verbindung.ts";

const FRIST_MS = 2000;

export const ANZAHL_RUECKFRAGEN = `CASE WHEN jsonb_typeof(consults) = 'array' THEN jsonb_array_length(consults) ELSE 0 END`;

const ANRUFE_DES_TAGES = `SELECT direction AS richtung, answered_at IS NOT NULL AS abgehoben, ended_at IS NOT NULL AS beendet, status,
    split_part(failure_reason, ':', 1) AS grund, count(*)::int AS anzahl,
    COALESCE(sum(CASE WHEN pg_input_is_valid(answered_at, 'timestamptz') AND pg_input_is_valid(ended_at, 'timestamptz')
      THEN GREATEST(0, extract(epoch FROM ended_at::timestamptz - answered_at::timestamptz)) END), 0)::float8 AS "gespraechSekunden",
    COALESCE(sum(${ANZAHL_RUECKFRAGEN}), 0)::int AS rueckfragen,
    COALESCE(sum(kosten.gesamt_mikro_usd), 0)::float8 AS "kostenMikroUsd"
  FROM call LEFT JOIN anruf_kosten_gesamt kosten ON kosten.call_id = call.id
  WHERE started_at >= $1 COLLATE "C" AND started_at < $2 COLLATE "C"
  GROUP BY 1, 2, 3, 4, 5`;

const NEUE_KUNDEN_DES_TAGES = `SELECT tenant_id FROM account GROUP BY tenant_id
  HAVING min(created_at) >= ($1 || 'T00:00:00Z')::timestamptz AND min(created_at) < ($2 || 'T00:00:00Z')::timestamptz`;

const LAUFENDE_ABOS = `SELECT stripe_plan_slug AS tarif, count(*)::int AS anzahl FROM tenant
  WHERE stripe_subscription_id IS NOT NULL AND status = '${TENANT_STATUS.ACTIVE}'
    AND COALESCE(abo_zustand, '${KUNDENZUSTAND.AKTIV}') = '${KUNDENZUSTAND.AKTIV}'
  GROUP BY 1`;

const TAGESSUMMEN_SQL = `SELECT
  (SELECT COALESCE(json_agg(zeile), '[]') FROM (${ANRUFE_DES_TAGES}) zeile) AS anrufe,
  (SELECT count(*)::int FROM (${NEUE_KUNDEN_DES_TAGES}) neu) AS anmeldungen,
  (SELECT COALESCE(json_agg(zeile), '[]') FROM (${LAUFENDE_ABOS}) zeile) AS abos`;

const ANRUFE = z.array(
  z.object({
    richtung: z.string(),
    abgehoben: z.boolean(),
    beendet: z.boolean(),
    status: z.string(),
    grund: z.string().nullable(),
    anzahl: z.number(),
    gespraechSekunden: z.number(),
    rueckfragen: z.number(),
    kostenMikroUsd: z.number(),
  }),
);
const ABOS = z.array(z.object({ tarif: z.string().nullable(), anzahl: z.number() }));
const TAGESZEILEN = z.array(z.object({ anrufe: ANRUFE, anmeldungen: z.number(), abos: ABOS }));

type Laeufer = ReturnType<typeof macheLaufendeVerbindung>;

const utcTag = (zeitpunkt: Date): string => zeitpunkt.toISOString().slice(0, "JJJJ-MM-TT".length);

export const macheTagessummen = (runner: Laeufer) => async (): Promise<Tagessummen> => {
  const jetzt = jetztDatum();
  const werte = [utcTag(jetzt), utcTag(new Date(jetzt.getTime() + MS_PER_DAY))];
  const [zeile] = TAGESZEILEN.parse(await liesUeberAlleKunden(runner, TAGESSUMMEN_SQL, { werte, fristMs: FRIST_MS }));
  if (!zeile) throw new Error("Die Abfrage der Tagessummen lieferte keine Zeile");
  return tagesmesswerte(zeile);
};
