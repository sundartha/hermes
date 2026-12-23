import { CENTS_PER_EUR, MICRO_CENTS_PER_CENT, isBookableCents, USAGE_CORRUPT_REASON } from "../begriffe/abrechnung.ts";
import { NUTZUNG_DB_FRIST_MS, NUTZUNG_AUFFRISCHEN_FRIST_MS } from "../begriffe/speicher.ts";
import { emptyUsage } from "./leerzustaende.js";
import {
  CORRECTION_DIVISOR,
  discardCorruptWrite,
  inputTokensOf,
  laterMonotonicKey,
  spendMonthKeyOf,
  tokenCostMicroCents,
  turnIncrementsBookable,
  usageFor,
} from "./zustand/nutzung.js";
import { loescheWecker, stelleWecker } from "../utils/zeitquelle.ts";

const DIVISOR = BigInt(CORRECTION_DIVISOR);
const NULL = BigInt(0);
const ZAEHLER = ["inputTokens", "outputTokens", "calls", "ttsCharacters"];
const FELDER = [
  ...ZAEHLER,
  "costCents",
  "costCorrectionMicroCentsRem",
  "spendMonthKey",
  "spendMonthCostCents",
  "budgetPeriodBaselineCents",
];

const ANLEGEN_SQL = `INSERT INTO usage (tenant_id) VALUES ($1) ON CONFLICT (tenant_id) DO NOTHING`;
const SPERREN_SQL = `SELECT input_tokens, output_tokens, calls, tts_characters, cost_eur,
  spend_month_key, spend_month_cost_cents, cost_correction_micro_cents_rem,
  budget_period_baseline_cents
  FROM usage WHERE tenant_id = $1 FOR UPDATE`;
const SCHREIBEN_SQL = `UPDATE usage SET input_tokens=$2, output_tokens=$3, calls=$4, tts_characters=$5,
  cost_eur=CASE WHEN $6::numeric IS NULL OR cost_eur < 0 OR cost_eur::text IN ('NaN', 'Infinity', '-Infinity')
    THEN cost_eur ELSE $6::numeric END, spend_month_key=$7, spend_month_cost_cents=$8, cost_correction_micro_cents_rem=$9,
  budget_period_baseline_cents=$10 WHERE tenant_id = $1`;

const FRIST_SQL = `SELECT set_config('statement_timeout', $1, true), set_config('lock_timeout', $1, true)`;
const MANDANT_SQL = `SELECT set_config('app.current_tenant', $1, true)`;
const LESEN_SQL = `SELECT * FROM usage WHERE tenant_id = $1`;

const standJeZustand = new WeakMap();

function standVon(state) {
  if (!standJeZustand.has(state)) standJeZustand.set(state, { geladen: new Map(), vorgemerkt: new Map() });
  return standJeZustand.get(state);
}

const bildVon = (usage) => Object.fromEntries(FELDER.map((feld) => [feld, usage[feld]]));

export function nutzungGeladen(state, tenantId, usage) {
  standVon(state).geladen.set(tenantId, bildVon(usage));
}

function nutzungBestaetigen(state, tenantId) {
  const stand = standVon(state);
  stand.geladen.set(tenantId, stand.vorgemerkt.get(tenantId));
  stand.vorgemerkt.delete(tenantId);
}

function nutzungVerwerfen(state, tenantId) {
  standVon(state).vorgemerkt.delete(tenantId);
}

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

const zuwachs = (feld, { db, aktuell, basis }) => Math.max(0, db[feld] + aktuell[feld] - basis[feld]);

const unbuchbar = (cents) => !isBookableCents(cents);

function kostenZusammen({ db, aktuell, basis, tenantId }) {
  if (unbuchbar(db.costCents))
    return { costCents: NaN, costCorrectionMicroCentsRem: db.costCorrectionMicroCentsRem, uebertrag: 0, uebernommen: true };
  if (unbuchbar(aktuell.costCents) || unbuchbar(basis.costCents)) {
    console.error(
      `[pg] grund=${USAGE_CORRUPT_REASON} tenant=${tenantId} Stand der Datenbank uebernommen, Lebenszeit-Kosten der Sperre verworfen (Betrag unbekannt)`,
    );
    return { costCents: db.costCents, costCorrectionMicroCentsRem: db.costCorrectionMicroCentsRem, uebertrag: 0, uebernommen: true };
  }
  const erwartet = db.costCents + aktuell.costCents - basis.costCents;
  const rest =
    db.costCorrectionMicroCentsRem + aktuell.costCorrectionMicroCentsRem - basis.costCorrectionMicroCentsRem;
  const gesamt = BigInt(erwartet) * DIVISOR + BigInt(rest);
  if (gesamt < NULL) return { costCents: 0, costCorrectionMicroCentsRem: 0, uebertrag: 0 };
  const costCents = Number(gesamt / DIVISOR);
  return {
    costCents,
    costCorrectionMicroCentsRem: Number(gesamt % DIVISOR),
    uebertrag: costCents - Math.max(erwartet, 0),
  };
}

function monatZusammen({ db, aktuell, basis }, uebertrag) {
  const gewechselt = aktuell.spendMonthKey !== basis.spendMonthKey;
  const eigen = gewechselt ? aktuell.spendMonthCostCents : aktuell.spendMonthCostCents - basis.spendMonthCostCents;
  const schluessel = laterMonotonicKey(db.spendMonthKey, aktuell.spendMonthKey);
  const vorhanden = schluessel === db.spendMonthKey ? db.spendMonthCostCents : 0;
  const zaehlt = schluessel !== null && schluessel === aktuell.spendMonthKey;
  return { spendMonthKey: schluessel, spendMonthCostCents: Math.max(0, vorhanden + (zaehlt ? eigen + uebertrag : 0)) };
}

function ankerZusammen(stand, kosten) {
  if (kosten.uebernommen) return { budgetPeriodBaselineCents: stand.db.budgetPeriodBaselineCents };
  return { budgetPeriodBaselineCents: zuwachs("budgetPeriodBaselineCents", stand) };
}

function ankerPruefen({ db, tenantId }, kosten) {
  if (kosten.uebernommen && db.budgetPeriodBaselineCents > kosten.costCents)
    console.error(
      `[pg] grund=usage_anker_ueber_stand tenant=${tenantId} anker=${db.budgetPeriodBaselineCents} stand=${kosten.costCents}`,
    );
}

function zusammenfuehren(stand) {
  const kosten = kostenZusammen(stand);
  ankerPruefen(stand, kosten);
  return {
    ...Object.fromEntries(ZAEHLER.map((feld) => [feld, zuwachs(feld, stand)])),
    costCents: kosten.costCents,
    costCorrectionMicroCentsRem: kosten.costCorrectionMicroCentsRem,
    ...monatZusammen(stand, kosten.uebertrag),
    ...ankerZusammen(stand, kosten),
  };
}

const unveraendert = (aktuell, basis) => FELDER.every((feld) => aktuell[feld] === basis[feld]);

const bildOderLeer = (state, tenantId) => bildVon(state.usage[tenantId] ?? emptyUsage());

function nutzungOffen(state) {
  const { geladen } = standVon(state);
  return state.tenants
    .map((tenant) => tenant.id)
    .filter((tenantId) => !geladen.has(tenantId) || !unveraendert(bildOderLeer(state, tenantId), geladen.get(tenantId)));
}

export async function nutzungZeileSperren(client, tenantId) {
  await client.query(ANLEGEN_SQL, [tenantId]);
  const { rows } = await client.query(SPERREN_SQL, [tenantId]);
  return ausZeile(rows[0], tenantId);
}

export function nutzungZeileSchreiben(client, tenantId, neu) {
  return client.query(SCHREIBEN_SQL, [
    tenantId,
    neu.inputTokens,
    neu.outputTokens,
    neu.calls,
    neu.ttsCharacters,
    isBookableCents(neu.costCents) ? neu.costCents / CENTS_PER_EUR : null,
    neu.spendMonthKey,
    neu.spendMonthCostCents,
    neu.costCorrectionMicroCentsRem,
    neu.budgetPeriodBaselineCents,
  ]);
}

async function nutzungSchreiben(client, state, tenantId) {
  const aktuell = bildOderLeer(state, tenantId);
  const stand = standVon(state);
  const basis = stand.geladen.get(tenantId) ?? bildVon(emptyUsage());
  await client.query(ANLEGEN_SQL, [tenantId]);
  if (unveraendert(aktuell, basis)) {
    stand.vorgemerkt.set(tenantId, aktuell);
    return;
  }
  const { rows } = await client.query(SPERREN_SQL, [tenantId]);
  const neu = zusammenfuehren({ db: ausZeile(rows[0], tenantId), aktuell, basis, tenantId });
  await nutzungZeileSchreiben(client, tenantId, neu);
  stand.vorgemerkt.set(tenantId, aktuell);
}

export async function offeneNutzungSchreiben(client, state) {
  let ersterFehler = null;
  for (const tenantId of nutzungOffen(state)) {
    try {
      await inMandantTransaktion(client, tenantId, () => nutzungSchreiben(client, state, tenantId));
      nutzungBestaetigen(state, tenantId);
    } catch (fehler) {
      nutzungVerwerfen(state, tenantId);
      console.error("[pg] Nutzung speichern fehlgeschlagen:", fehler.message);
      ersterFehler ??= fehler;
    }
  }
  return ersterFehler;
}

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

function dbStandUebernehmen(state, tenantId, { zeile }) {
  const db = zeile ? ausZeile(zeile, tenantId) : bildVon(emptyUsage());
  const aktuell = usageFor(state, tenantId);
  const stand = standVon(state);
  const basis = stand.geladen.get(tenantId) ?? bildVon(emptyUsage());
  Object.assign(aktuell, zusammenfuehren({ db, aktuell: bildVon(aktuell), basis, tenantId }));
  stand.geladen.set(tenantId, db);
}

async function nutzungLesen(client, state, { tenantId }) {
  return inMandantTransaktion(client, tenantId, async () => {
    const { rows } = await client.query(LESEN_SQL, [tenantId]);
    dbStandUebernehmen(state, tenantId, { zeile: rows[0] });
  });
}

function binnenFrist(arbeit) {
  let uhr;
  const abgelaufen = new Promise((fertig) => {
    uhr = stelleWecker(() => {
      console.error("[nutzung] Auffrischung nicht binnen der Frist, Pruefung mit dem Stand des Prozesses");
      fertig(false);
    }, NUTZUNG_AUFFRISCHEN_FRIST_MS);
  });
  return Promise.race([arbeit, abgelaufen]).finally(() => loescheWecker(uhr));
}

export function nutzungAuffrischen({ einreihen, state, ...ziel }) {
  const gelesen = einreihen((client) => nutzungLesen(client, state, ziel)).then(
    () => true,
    (fehler) => {
      console.error("[nutzung] Auffrischung fehlgeschlagen, Pruefung mit dem Stand des Prozesses:", fehler.message);
      return false;
    },
  );
  return binnenFrist(gelesen);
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
  const { mikroCents = 0, cents = 0, calls = 0, kante = "buchen" } = zuwachs;
  try {
    const gesperrt = await runner.withClient((client) =>
      inMandantTransaktion(client, tenantId, async () => {
        const { rows } = await client.query(BUCHEN_SQL, [
          ...buchungsWerte(tenantId, zuwachs),
        ]);
        return rows[0]?.gesperrt === true;
      }),
    );
    if (gesperrt)
      console.error(
        `[nutzung] grund=${USAGE_CORRUPT_REASON} tenant=${tenantId} Lebenszeit-Kosten der Sperre verworfen (Betrag unbekannt)`,
      );
    return true;
  } catch (fehler) {
    console.error(
      `[nutzung] buchung verloren mandant=${tenantId} kante=${kante} betrag=${mikroCents || cents || calls}: ${fehler.message}`,
    );
    return false;
  }
}

export function turnBuchen(runner, { tenantId, tokens, cfg, nowIso }) {
  const mikroCents = tokenCostMicroCents(tokens, cfg);
  if (!turnIncrementsBookable(tokens, mikroCents)) {
    discardCorruptWrite(null, `trackUsage tenant:${tenantId}`, mikroCents);
    return Promise.resolve(false);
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
    return Promise.resolve(false);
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
