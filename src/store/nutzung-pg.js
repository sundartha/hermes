import { z } from "zod";

import { imMandantenArbeit } from "../db/im-mandanten-arbeit.ts";
import { CENTS_PER_EUR, isBookableCents, MICRO_CENTS_PER_CENT, NUTZUNG_DB_FRIST_MS, USAGE_CORRUPT_REASON } from "../begriffe/eingang.ts";
import { fehlerText } from "../utils/eingang.ts";
import { discardCorruptWrite, emptyUsage, inputTokensOf, spendMonthKeyOf, tokenCostMicroCents, turnIncrementsBookable } from "./nutzung-regeln.ts";

const LESEN_SQL = `SELECT * FROM usage WHERE tenant_id = $1`;

const GANZZAHL = z.union([z.string(), z.number()]).transform(Number);
const ZEILEN = z.array(
  z.object({
    input_tokens: GANZZAHL,
    output_tokens: GANZZAHL,
    calls: GANZZAHL,
    tts_characters: GANZZAHL,
    cost_eur: z.unknown(),
    cost_micro_cents_rem: GANZZAHL,
    spend_month_key: z.string().nullable(),
    spend_month_cost_cents: GANZZAHL,
  }),
);
const GEBUCHT = z.tuple([z.object({ gesperrt: z.boolean() })]);

function kostenCentAusZeile(costEur, tenantId) {
  const euro = Number(costEur);
  if (Number.isFinite(euro) && euro >= 0) return Math.round(euro * CENTS_PER_EUR);
  console.error(`[pg] grund=${USAGE_CORRUPT_REASON} tenant=${tenantId} cost_eur=${String(costEur)} -> gesperrt`);
  return NaN;
}

function ausZeile(zeile, tenantId) {
  return {
    inputTokens: zeile.input_tokens,
    outputTokens: zeile.output_tokens,
    calls: zeile.calls,
    ttsCharacters: zeile.tts_characters,
    costCents: kostenCentAusZeile(zeile.cost_eur, tenantId),
    spendMonthKey: zeile.spend_month_key,
    spendMonthCostCents: zeile.spend_month_cost_cents,
    costMicroCentsRem: zeile.cost_micro_cents_rem,
  };
}

const BUCHEN_SQL = `INSERT INTO usage
  (tenant_id, input_tokens, output_tokens, calls, cost_eur, cost_micro_cents_rem, spend_month_key, spend_month_cost_cents)
  VALUES ($1, $2, $3, $4,
    round((($5::bigint / $7::bigint + $6::bigint)::numeric / $9::numeric), 2),
    $5::bigint % $7::bigint,
    NULLIF($8::text, ''),
    CASE WHEN $8::text = '' THEN 0 ELSE $5::bigint / $7::bigint + $6::bigint END)
  ON CONFLICT (tenant_id) DO UPDATE SET
    input_tokens = usage.input_tokens + EXCLUDED.input_tokens,
    output_tokens = usage.output_tokens + EXCLUDED.output_tokens,
    calls = usage.calls + EXCLUDED.calls,
    cost_micro_cents_rem = (usage.cost_micro_cents_rem + $5::bigint) % $7::bigint,
    cost_eur = CASE WHEN usage.cost_eur < 0 OR usage.cost_eur::text IN ('NaN', 'Infinity', '-Infinity')
        OR (usage.cost_micro_cents_rem + $5::bigint) / $7::bigint + $6::bigint = 0
      THEN usage.cost_eur
      ELSE usage.cost_eur + round((((usage.cost_micro_cents_rem + $5::bigint) / $7::bigint + $6::bigint)::numeric / $9::numeric), 2) END,
    spend_month_key = CASE
      WHEN $8::text = '' THEN usage.spend_month_key
      WHEN COALESCE(usage.spend_month_key, '') COLLATE "C" < $8::text COLLATE "C" THEN $8::text
      ELSE usage.spend_month_key END,
    spend_month_cost_cents = CASE
      WHEN $8::text = '' THEN usage.spend_month_cost_cents
      WHEN COALESCE(usage.spend_month_key, '') COLLATE "C" < $8::text COLLATE "C"
        THEN (usage.cost_micro_cents_rem + $5::bigint) / $7::bigint + $6::bigint
      ELSE usage.spend_month_cost_cents + (usage.cost_micro_cents_rem + $5::bigint) / $7::bigint + $6::bigint END
  RETURNING (cost_eur < 0 OR cost_eur::text IN ('NaN', 'Infinity', '-Infinity')) AS gesperrt`;

function buchungsWerte(tenantId, { inputTokens = 0, outputTokens = 0, calls = 0, mikroCents = 0, cents = 0, nowIso }) {
  const monat = nowIso ? spendMonthKeyOf(nowIso) : null;
  return [tenantId, inputTokens, outputTokens, calls, mikroCents, cents, MICRO_CENTS_PER_CENT, monat ?? "", CENTS_PER_EUR];
}

async function nutzungBuchen(runner, tenantId, zuwachs) {
  const gesperrt = await runner.withClient((client) =>
    imMandantenArbeit(client, { tenantId, fristMs: NUTZUNG_DB_FRIST_MS }, async () => {
      const { rows } = await client.query(BUCHEN_SQL, buchungsWerte(tenantId, zuwachs));
      return GEBUCHT.parse(rows)[0].gesperrt;
    }),
  );
  if (gesperrt) console.error(`[nutzung] grund=${USAGE_CORRUPT_REASON} tenant=${tenantId} Lebenszeit-Kosten der Sperre verworfen (Betrag unbekannt)`);
}

export function buchungVerloren({ tenantId, callId, kante, betrag }, fehler) {
  const anruf = callId === undefined ? "" : ` anruf=${String(callId)}`;
  console.error(`[nutzung] buchung verloren mandant=${tenantId}${anruf} kante=${kante} betrag=${String(betrag)}: ${fehlerText(fehler)}`);
}

export async function turnBuchen(runner, { tenantId, tokens, cfg, nowIso }) {
  const mikroCents = tokenCostMicroCents(tokens, cfg);
  if (!turnIncrementsBookable(tokens, mikroCents)) {
    discardCorruptWrite(`trackUsage tenant:${tenantId}`, mikroCents);
    return;
  }
  await nutzungBuchen(runner, tenantId, {
    inputTokens: inputTokensOf(tokens),
    outputTokens: tokens.outputTokens,
    mikroCents,
    nowIso,
  });
}

export async function gebuehrBuchen(runner, { tenantId, costCents, nowIso, quelle }) {
  if (!isBookableCents(costCents)) {
    discardCorruptWrite(`${quelle} tenant:${tenantId}`, costCents);
    return;
  }
  await nutzungBuchen(runner, tenantId, { cents: costCents, nowIso });
}

export async function anrufZaehlen(runner, tenantId) {
  try {
    await nutzungBuchen(runner, tenantId, { calls: 1 });
  } catch (fehler) {
    buchungVerloren({ tenantId, kante: "calls", betrag: 1 }, fehler);
  }
}

export const aufVerbindung = (client) => ({ withClient: (arbeit) => arbeit(client) });

export function nutzungGelesen(runner, tenantId) {
  return runner.withClient((client) =>
    imMandantenArbeit(client, { tenantId, fristMs: NUTZUNG_DB_FRIST_MS }, async () => {
      const [zeile] = ZEILEN.parse((await client.query(LESEN_SQL, [tenantId])).rows);
      return zeile ? ausZeile(zeile, tenantId) : emptyUsage();
    }),
  );
}
