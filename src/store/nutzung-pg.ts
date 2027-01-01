import { z } from "zod";

import type { Verbindung } from "../db/arbeitsschritt.ts";
import { imMandantenArbeit } from "../db/im-mandanten-arbeit.ts";
import {
  CENTS_PER_EUR,
  isBookableCents,
  MICRO_CENTS_PER_CENT,
  NUTZUNG_DB_FRIST_MS,
  USAGE_CORRUPT_REASON,
} from "../begriffe/eingang.ts";
import { fehlerText } from "../utils/eingang.ts";
import {
  discardCorruptWrite,
  emptyUsage,
  inputTokensOf,
  type Nutzung,
  type Preise,
  spendMonthKeyOf,
  tokenCostMicroCents,
  type Tokens,
  turnIncrementsBookable,
} from "./nutzung-regeln.ts";
import type { Runner } from "./schreibvorgaenge.ts";

type Laeufer = Runner<[client: Verbindung]>;

interface Zuwachs {
  inputTokens?: number;
  outputTokens?: number;
  calls?: number;
  mikroCents?: number;
  cents?: number;
  nowIso?: string;
}

interface Verlust {
  tenantId: string;
  callId?: string | null;
  kante: string;
  betrag: number;
}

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

function kostenCentAusZeile(costEur: unknown, tenantId: string): number {
  const euro = Number(costEur);
  if (Number.isFinite(euro) && euro >= 0) return Math.round(euro * CENTS_PER_EUR);
  console.error(`[pg] grund=${USAGE_CORRUPT_REASON} tenant=${tenantId} cost_eur=${String(costEur)} -> gesperrt`);
  return NaN;
}

function ausZeile(zeile: z.infer<typeof ZEILEN>[number], tenantId: string): Nutzung {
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

function buchungsWerte(
  tenantId: string,
  { inputTokens = 0, outputTokens = 0, calls = 0, mikroCents = 0, cents = 0, nowIso }: Zuwachs,
): unknown[] {
  const monat = nowIso ? spendMonthKeyOf(nowIso) : null;
  return [tenantId, inputTokens, outputTokens, calls, mikroCents, cents, MICRO_CENTS_PER_CENT, monat ?? "", CENTS_PER_EUR];
}

async function nutzungBuchen(runner: Laeufer, tenantId: string, zuwachs: Zuwachs): Promise<void> {
  const gesperrt = await runner.withClient((client) =>
    imMandantenArbeit(client, { tenantId, fristMs: NUTZUNG_DB_FRIST_MS }, async () => {
      const { rows } = await client.query(BUCHEN_SQL, buchungsWerte(tenantId, zuwachs));
      return GEBUCHT.parse(rows)[0].gesperrt;
    }),
  );
  if (gesperrt)
    console.error(
      `[nutzung] grund=${USAGE_CORRUPT_REASON} tenant=${tenantId} Lebenszeit-Kosten der Sperre verworfen (Betrag unbekannt)`,
    );
}

export function buchungVerloren({ tenantId, callId, kante, betrag }: Verlust, fehler: unknown): void {
  const anruf = callId === undefined ? "" : ` anruf=${String(callId)}`;
  console.error(`[nutzung] buchung verloren mandant=${tenantId}${anruf} kante=${kante} betrag=${String(betrag)}: ${fehlerText(fehler)}`);
}

export async function turnBuchen(
  runner: Laeufer,
  { tenantId, tokens, cfg, nowIso }: { tenantId: string; tokens: Tokens; cfg: Preise; nowIso: string },
): Promise<void> {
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

export async function gebuehrBuchen(
  runner: Laeufer,
  { tenantId, costCents, nowIso, quelle }: { tenantId: string; costCents: number; nowIso: string; quelle: string },
): Promise<void> {
  if (!isBookableCents(costCents)) {
    discardCorruptWrite(`${quelle} tenant:${tenantId}`, costCents);
    return;
  }
  await nutzungBuchen(runner, tenantId, { cents: costCents, nowIso });
}

export async function anrufZaehlen(runner: Laeufer, tenantId: string): Promise<void> {
  try {
    await nutzungBuchen(runner, tenantId, { calls: 1 });
  } catch (fehler) {
    buchungVerloren({ tenantId, kante: "calls", betrag: 1 }, fehler);
  }
}

export const aufVerbindung = (client: Verbindung): Laeufer => ({ withClient: (arbeit) => arbeit(client) });

export function nutzungGelesen(runner: Laeufer, tenantId: string): Promise<Nutzung> {
  return runner.withClient((client) =>
    imMandantenArbeit(client, { tenantId, fristMs: NUTZUNG_DB_FRIST_MS }, async () => {
      const [zeile] = ZEILEN.parse((await client.query(LESEN_SQL, [tenantId])).rows);
      return zeile ? ausZeile(zeile, tenantId) : emptyUsage();
    }),
  );
}
