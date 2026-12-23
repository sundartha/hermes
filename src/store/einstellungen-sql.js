import { defaultSettings } from "./leerzustaende.js";
import { mitRueckfallHinweis } from "../i18n/inbound-notice.ts";
import { loescheWecker, stelleWecker } from "../utils/zeitquelle.ts";

const SPALTE_JE_SCHLUESSEL = Object.freeze({
  agentName: "agent_name",
  greeting: "greeting",
  allowCalendar: "allow_calendar",
  allowBooking: "allow_booking",
  allowSummaries: "allow_summaries",
  allowPersonalData: "allow_personal_data",
  allowBankData: "allow_bank_data",
  smsSummaryOptIn: "sms_summary_opt_in",
  agentStyle: "agent_style",
  allowResearch: "allow_research",
  allowCallMemory: "allow_call_memory",
});

const SCHLUESSEL_REIHE = Object.keys(SPALTE_JE_SCHLUESSEL);
const SPALTEN = SCHLUESSEL_REIHE.map((key) => SPALTE_JE_SCHLUESSEL[key]);
const ERSTER_WERT_PLATZHALTER = 2;

function mitHinweis(greeting) {
  if (typeof greeting !== "string") return greeting;
  return mitRueckfallHinweis(greeting);
}

export function rowToSettings(zeile) {
  return {
    agentName: zeile.agent_name,
    greeting: mitHinweis(zeile.greeting),
    allowCalendar: zeile.allow_calendar,
    allowBooking: zeile.allow_booking,
    allowSummaries: zeile.allow_summaries,
    smsSummaryOptIn: zeile.sms_summary_opt_in ?? true,
    allowPersonalData: zeile.allow_personal_data,
    allowBankData: zeile.allow_bank_data,
    allowResearch: zeile.allow_research ?? false,
    allowCallMemory: zeile.allow_call_memory ?? false,
    agentStyle: zeile.agent_style ?? null,
  };
}

export async function einstellungenUpsert(client, tenantId, { settings, schluessel }) {
  const vorgaben = defaultSettings();
  const werte = SCHLUESSEL_REIHE.map((key) => settings[key] ?? vorgaben[key]);
  const platzhalter = SPALTEN.map((spalte, index) => "$" + (index + ERSTER_WERT_PLATZHALTER));
  const setzen = schluessel.map(
    (key) => `${SPALTE_JE_SCHLUESSEL[key]} = EXCLUDED.${SPALTE_JE_SCHLUESSEL[key]}`,
  );
  const { rows } = await client.query(
    `INSERT INTO settings (tenant_id, ${SPALTEN.join(", ")})
     VALUES ($1, ${platzhalter.join(", ")})
     ON CONFLICT (tenant_id) DO UPDATE SET ${setzen.join(", ")}
     RETURNING *`,
    [tenantId, ...werte],
  );
  return rows[0];
}

export function innerhalbFrist(versprechen, fristMs, beiAblauf) {
  let uhr;
  const abgelaufen = new Promise((resolve) => {
    uhr = stelleWecker(() => {
      beiAblauf();
      resolve(false);
    }, fristMs);
  });
  return Promise.race([versprechen, abgelaufen]).finally(() => loescheWecker(uhr));
}
