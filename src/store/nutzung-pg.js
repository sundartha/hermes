import { CENTS_PER_EUR, MICRO_CENTS_PER_CENT, isBookableCents, USAGE_CORRUPT_REASON } from "../begriffe/abrechnung.ts";
import { NUTZUNG_DB_FRIST_MS } from "../begriffe/speicher.ts";
import { emptyUsage } from "./leerzustaende.js";
import {
  discardCorruptWrite,
  inputTokensOf,
  spendMonthKeyOf,
  tokenCostMicroCents,
  turnIncrementsBookable,
} from "./zustand/nutzung.js";

const FRIST_SQL = `SELECT set_config('statement_timeout', $1, true), set_config('lock_timeout', $1, true)`;
const MANDANT_SQL = `SELECT set_config('app.current_tenant', $1, true)`;
const LESEN_SQL = `SELECT * FROM usage WHERE tenant_id = $1`;

export function kostenRohUnbuchbar(roh) {
  const zahl = Number(roh);
  return !Number.isFinite(zahl) || zahl < 0;
}

export function hydratedCostCents(costEur, tenantId) {
  if (!kostenRohUnbuchbar(costEur)) return Math.round(Number(costEur) * CENTS_PER_EUR);
  console.error(`[pg] grund=${USAGE_CORRUPT_REASON} tenant=${tenantId} cost_eur=${costEur} -> gesperrt`);
  return NaN;
}

function ausZeile(zeile, tenantId) {
  return {
    inputTokens: Number(zeile.input_tokens),
    outputTokens: Number(zeile.output_tokens),
    calls: Number(zeile.calls),
    ttsCharacters: Number(zeile.tts_characters),
    costCents: hydratedCostCents(zeile.cost_eur, tenantId),
    spendMonthKey: zeile.spend_month_key ?? null,
    spendMonthCostCents: Number(zeile.spend_month_cost_cents),
    costCorrectionMicroCentsRem: Number(zeile.cost_correction_micro_cents_rem),
    costMicroCentsRem: Number(zeile.cost_micro_cents_rem ?? 0),
    budgetPeriodBaselineCents: Number(zeile.budget_period_baseline_cents),
  };
}

export { ausZeile as nutzungAusZeile };

export async function inMandantTransaktion(client, tenantId, arbeit) {
  await client.query("BEGIN");
  try {
    await client.query(FRIST_SQL, [String(NUTZUNG_DB_FRIST_MS)]);
    await client.query(MANDANT_SQL, [tenantId]);
    const ergebnis = await arbeit(client);
    await client.query("COMMIT");
    return ergebnis;
  } catch (fehler) {
    await client.query("ROLLBACK").catch(() => {});
    throw fehler;
  }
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

function buchungsWerte(tenantId, { inputTokens = 0, outputTokens = 0, calls = 0, mikroCents = 0, cents = 0, nowIso = null }) {
  const monat = nowIso ? spendMonthKeyOf(nowIso) : null;
  return [tenantId, inputTokens, outputTokens, calls, mikroCents, cents, MICRO_CENTS_PER_CENT, monat ?? "", CENTS_PER_EUR];
}

const einmalig = (client, arbeit) => arbeit(client);

export async function nutzungBuchen(runner, tenantId, zuwachs) {
  const { mikroCents = 0, cents = 0, calls = 0, kante } = zuwachs;
  try {
    const gesperrt = await runner.withClient((client) =>
      inMandantTransaktion(client, tenantId, async () => {
        const { rows } = await client.query(BUCHEN_SQL, [
          ...buchungsWerte(tenantId, zuwachs),
        ]);
        return rows[0].gesperrt === true;
      }),
    );
    if (gesperrt)
      console.error(
        `[nutzung] grund=${USAGE_CORRUPT_REASON} tenant=${tenantId} Lebenszeit-Kosten der Sperre verworfen (Betrag unbekannt)`,
      );
  } catch (fehler) {
    console.error(
      `[nutzung] buchung verloren mandant=${tenantId} kante=${kante} betrag=${mikroCents || cents || calls}: ${fehler.message}`,
    );
  }
}

export function turnBuchen(runner, { tenantId, tokens, cfg, nowIso }) {
  const mikroCents = tokenCostMicroCents(tokens, cfg);
  if (!turnIncrementsBookable(tokens, mikroCents)) {
    discardCorruptWrite(null, `trackUsage tenant:${tenantId}`, mikroCents);
    return Promise.resolve();
  }
  return nutzungBuchen(runner, tenantId, {
    inputTokens: inputTokensOf(tokens),
    outputTokens: tokens.outputTokens,
    mikroCents,
    nowIso,
    kante: "trackUsage",
  });
}

export function gebuehrBuchen(runner, { tenantId, costCents, nowIso, quelle }) {
  if (!isBookableCents(costCents)) {
    discardCorruptWrite(null, `${quelle} tenant:${tenantId}`, costCents);
    return Promise.resolve();
  }
  return nutzungBuchen(runner, tenantId, { cents: costCents, nowIso, kante: quelle });
}

export function anrufZaehlen(client, tenantId) {
  return nutzungBuchen({ withClient: (arbeit) => einmalig(client, arbeit) }, tenantId, { calls: 1, kante: "calls" });
}

export function nutzungGelesen(runner, tenantId) {
  return runner.withClient((client) =>
    inMandantTransaktion(client, tenantId, async () => {
      const { rows } = await client.query(LESEN_SQL, [tenantId]);
      return rows[0] ? ausZeile(rows[0], tenantId) : emptyUsage();
    }),
  );
}
