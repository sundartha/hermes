import { USAGE_EVENT_KIND } from "../begriffe/abrechnung.ts";

interface LedgerRow {
  kind: string | null;
  ledger: boolean;
  gate: boolean;
  preisquelle: string;
}

const USAGE_KINDS: readonly string[] = Object.values(USAGE_EVENT_KIND);

function assertRow(name: string, row: LedgerRow): void {
  if (typeof row.ledger !== "boolean")
    throw new Error(`cost-ledger-map: '${name}'.ledger fehlt oder ist kein Boolean`);
  if (typeof row.gate !== "boolean")
    throw new Error(`cost-ledger-map: '${name}'.gate fehlt oder ist kein Boolean`);
  if (typeof row.preisquelle !== "string" || !row.preisquelle.trim())
    throw new Error(`cost-ledger-map: '${name}'.preisquelle fehlt oder ist leer`);
  if (row.kind !== null && !USAGE_KINDS.includes(row.kind))
    throw new Error(`cost-ledger-map: '${name}'.kind ist weder null noch ein USAGE_EVENT_KIND`);
}

export const COST_LEDGER_MAP: Readonly<Record<string, LedgerRow>> = Object.freeze({
  voice_minute_outbound: {
    kind: USAGE_EVENT_KIND.VOICE_MINUTE,
    ledger: true,
    gate: false,
    preisquelle:
      "Der Ledger (call-finish.ts) traegt die Menge der angefangenen Minuten ab dem Abheben; " +
      "eine Cent-Schaetzung gibt es nicht, die Grenze eines Kunden sind seine Restminuten.",
  },
  voice_minute_inbound: {
    kind: USAGE_EVENT_KIND.VOICE_MINUTE,
    ledger: true,
    gate: false,
    preisquelle:
      "Der Ledger (call-finish.ts) traegt die Menge der angefangenen Minuten ab dem Abheben, " +
      "ohne Richtungsfilter; eine Cent-Schaetzung gibt es nicht.",
  },
  ai_token: {
    kind: USAGE_EVENT_KIND.AI_TOKEN,
    ledger: true,
    gate: true,
    preisquelle:
      "tokenCostUsd (state-ops.js) ueber config.llm.modelPricesUsd; unbekannte Modell-ID " +
      "faellt fail-closed auf die punktweise Obergrenze ueber alle Staffeln " +
      "(priceForModel/worstCasePrice, B4a); der Preis entsteht seit B4a je Token-Sorte " +
      "(vier Raten), bei Modellen mit Langprompt-Stufe nach der Laenge des ganzen Prompts " +
      "(ratenFuerPrompt). " +
      "Ledger rundet pro Buchung auf volle EUR-Cent (aiCostCents, Math.round) - ein " +
      "einzelner kleiner Turn kann als 0-Cent-Event erscheinen. Gate (trackUsage) " +
      "akkumuliert denselben Betrag in Mikro-Cent (costMicroCentsRem) und verliert den " +
      "Rest NIE - die zwei Achsen divergieren dadurch schon bei GLEICHER Preisquelle. " +
      "Seit KV-P6 traegt derselbe Ledger-Beleg zusaetzlich cost_micro_cents (ungerundet, " +
      "tokenCostMicroCents - dieselbe Formel wie das Gate-Carry); cost_cents selbst " +
      "bleibt gerundet und damit bei kleinen Turns weiterhin 0 (kein Backfill).",
  },
  research_fee: {
    kind: null,
    ledger: false,
    gate: true,
    preisquelle:
      "config.research.researchSearchFeeCents (Vorab-Recherche) bzw. " +
      "lookupSearchFeeCents (In-Call-Suche), feste ENV-Werte. usage_event kennt kein " +
      "research-kind - der Ledger-Pfad existiert fuer diese Kosten-Art STRUKTURELL " +
      "nicht (bewusste Entscheidung AL-P10, s. Kommentar in llm-usage.js). Je In-Call-Suche " +
      "steht zusaetzlich der Exa-Ist-Betrag (costDollars.total) in Mikro-USD am Anruf in " +
      "anruf_suche_kosten (src/billing/suche-kosten.ts). Kein Gate, kein Ledger.",
  },
  sms: {
    kind: USAGE_EVENT_KIND.SMS,
    ledger: true,
    gate: false,
    preisquelle:
      "Kein Preis und kein Versandpfad mehr; die Zeile deckt nur noch USAGE_EVENT_KIND.SMS " +
      "fuer bestehende Ereignisse. Gate: kein addUsageCostCents/trackUsage-Aufruf, strukturell nie vorgesehen.",
  },
  number_month: {
    kind: USAGE_EVENT_KIND.NUMBER_MONTH,
    ledger: true,
    gate: false,
    preisquelle:
      "number.monthlyCostCents, NUR der beim Kauf gelernte Provider-Preis (Owner- " +
      "Entscheidung 2026-07-27, KEIN Fallback). Fehlt er, bucht recordNumberMonthMeter " +
      "fail-closed NICHTS (monthlyRentCents liefert null). Heute (KV-M2) hat KEINE " +
      "reale Nummer einen gelernten Preis - die Zeile beschreibt die STRUKTUR (mit " +
      "Preis-Fixture feuert der Ledger), nicht den aktuellen Bestand. Gate: kein " +
      "addUsageCostCents-Aufruf, unabhaengig vom Preis - strukturell nie vorgesehen.",
  },
  play_tts_characters: {
    kind: null,
    ledger: false,
    gate: false,
    preisquelle:
      "KEIN Preis-Parameter existiert repo-weit fuer die vom PLAY-TTS-PFAD selbst " +
      "synthetisierten Zeichen (recordTtsCharacters in tts-zaehler-sql.js zaehlt NUR " +
      "Zeichen, nie Cents) - unser Server erzeugt die Audiodatei selbst, Telnyx stellt " +
      "dafuer keinen Beleg aus. Weder Ledger noch Gate sind fuer DIESEN Pfad erreichbar; " +
      "gedeckt ist nur die ElevenLabs-Monatsgebuehr als Fixkosten-ANZEIGE " +
      "(PLATFORM_FIXED_COST_CENTS_PER_MONTH), kein Betrag pro Anruf (KV-P7-Klaerung, " +
      "tasks/kv-p7-tts-klaerung.md). KORREKTUR (KV-P7, C2): das gilt NUR fuer diese Zeile - " +
      "von TELNYX selbst berechnetes TTS-Geld ist eine ANDERE Kostenart und erreicht die " +
      "Gate-Achse sehr wohl, weil text-to-speech ein ASSIGNABLE_COST_RECORD_TYPES-Beleg ist " +
      "(sumRecordMicroCents ist typ-blind).",
  },
});

for (const [name, row] of Object.entries(COST_LEDGER_MAP)) assertRow(name, row);
