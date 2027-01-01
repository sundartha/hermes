import { z } from "zod";

import type { Kundeneinstellungen } from "../begriffe/eingang.ts";
import { mitRueckfallHinweis } from "../i18n/eingang.ts";
import { defaultSettings } from "../store/eingang.js";
import type { Verbindung } from "./verbindung.ts";

const SPALTE_JE_SCHLUESSEL: Readonly<Record<string, string>> = Object.freeze({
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

const JA_NEIN = z.boolean();
const EINSTELLUNGSZEILE = z.object({
  agent_name: z.string(),
  greeting: z.string(),
  allow_calendar: JA_NEIN,
  allow_booking: JA_NEIN,
  allow_summaries: JA_NEIN,
  sms_summary_opt_in: JA_NEIN,
  allow_personal_data: JA_NEIN,
  allow_bank_data: JA_NEIN,
  allow_research: JA_NEIN,
  allow_call_memory: JA_NEIN,
  agent_style: z.string().nullable(),
});

const SCHLUESSEL_REIHE = Object.keys(SPALTE_JE_SCHLUESSEL);
const SPALTEN = SCHLUESSEL_REIHE.map((key) => SPALTE_JE_SCHLUESSEL[key]);
const ERSTER_WERT_PLATZHALTER = 2;

export function rowToSettings(gelesen: unknown): Kundeneinstellungen {
  const zeile = EINSTELLUNGSZEILE.parse(gelesen);
  return {
    agentName: zeile.agent_name,
    greeting: mitRueckfallHinweis(zeile.greeting),
    allowCalendar: zeile.allow_calendar,
    allowBooking: zeile.allow_booking,
    allowSummaries: zeile.allow_summaries,
    smsSummaryOptIn: zeile.sms_summary_opt_in,
    allowPersonalData: zeile.allow_personal_data,
    allowBankData: zeile.allow_bank_data,
    allowResearch: zeile.allow_research,
    allowCallMemory: zeile.allow_call_memory,
    agentStyle: zeile.agent_style,
  };
}

export async function einstellungenUpsert(
  client: Verbindung,
  tenantId: string,
  { settings, schluessel }: { settings: Record<string, unknown>; schluessel: readonly string[] },
): Promise<unknown> {
  const vorgaben: Record<string, unknown> = defaultSettings();
  const werte = SCHLUESSEL_REIHE.map((key) => settings[key] ?? vorgaben[key]);
  const platzhalter = SPALTEN.map((spalte, index) => `$${String(index + ERSTER_WERT_PLATZHALTER)}`);
  const setzen = schluessel.flatMap((key) => {
    const spalte = SPALTE_JE_SCHLUESSEL[key];
    return spalte === undefined ? [] : [`${spalte} = EXCLUDED.${spalte}`];
  });
  const { rows } = await client.query(
    `INSERT INTO settings (tenant_id, ${SPALTEN.join(", ")})
     VALUES ($1, ${platzhalter.join(", ")})
     ON CONFLICT (tenant_id) DO UPDATE SET ${setzen.join(", ")}
     RETURNING *`,
    [tenantId, ...werte],
  );
  return rows[0];
}
