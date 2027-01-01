import { createSecondaryLlmClient } from "./llm/registry.ts";
import { config } from "../config.ts";
import { kundendaten } from "../kundendaten/eingang.ts";
import { posteingangsdaten } from "../posteingang/eingang.ts";
import {
  aufgabenText,
  resolveTimezone,
  normalizeCallResult,
} from "../begriffe/eingang.ts";
import { bookTokenUsage, kiAntwortErfassen } from "../billing/eingang.ts";
import { spracheVon, kundentext } from "../i18n/eingang.ts";
import { fehlerText } from "../utils/eingang.ts";
import { metrics } from "./metrics.ts";
import { todayIn } from "./time-context.ts";
import { gegenseitenUrteil } from "./llm/gegenseiten-urteil.ts";

const SUMMARY_MAX_TOKENS = 2000;

const SUMMARY_MAX_RETRIES = 0;

const summaryLlm = createSecondaryLlmClient({
  config,
  zweck: "zusammenfassung",
  requestTimeoutMs: config.llm.summaryTimeoutMs,
  maxRetries: SUMMARY_MAX_RETRIES,
  metrics,
});

function sprachKlausel(language) {
  return ` Write the summary in the language with the BCP-47 code "${spracheVon(language)}".`;
}

function anrufDatumZeile({ startedAt }, { timezone, label }) {
  if (!startedAt) return "";
  const timeZone = resolveTimezone(timezone);
  const callDate = todayIn(timeZone, () => new Date(startedAt));
  return `\n${label} ${callDate} (${timeZone})`;
}

function eingabeText(call, { loc, timezone }) {
  const si = loc.prompt.summaryInput;
  const convo = call.transcript
    .map((turn) => `${turn.role === "agent" ? si.agentRole : si.callerRole}: ${turn.text}`)
    .join("\n");

  return (
    `${si.directionLabel} ${call.direction}` +
    (call.goal ? `\n${si.goalLabel} ${call.goal}` : "") +
    anrufDatumZeile(call, { timezone, label: si.callDateLabel }) +
    `\n\n${si.transcriptLabel}\n${convo}`
  );
}

function systemPrompt({ loc, owner, language }) {
  return loc.summarySystem(owner) + sprachKlausel(language);
}

const leseJson = JSON.parse;

function modellAntwort(text) {
  try {
    return leseJson(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));
  } catch {
    return {};
  }
}

const EIGENE_SEITE = ["assistant", "customer"];

const aufgabenAus = (ergebnis) => (ergebnis.nextSteps ?? []).filter(({ who }) => EIGENE_SEITE.includes(who)).map(aufgabenText);

export async function summarizeCall(call, kunde, { imPosteingang = false } = {}) {
  const ctx = kunde ?? (await kundendaten.tenantContext(call.tenantId));
  const settings = ctx.settings;
  const owner = ctx.ownerName;
  if (!settings.allowSummaries) return null;
  if (!call.transcript.length) return null;

  const loc = kundentext(call.language, (paket) => paket);
  const summaryInputText = eingabeText(call, { loc, timezone: ctx.timezone });

  const model = config.llm.llmModel;
  const turn = await summaryLlm.complete({
    model,
    maxTokens: SUMMARY_MAX_TOKENS,
    system: systemPrompt({ loc, owner, language: call.language }),
    messages: [
      {
        role: "user",
        content: summaryInputText,
      },
    ],
    callId: call.id,
  });
  bookTokenUsage({ tenantId: call.tenantId, callId: call.id, usage: turn.usage }).catch((fehler) => {
    console.error("[zusammenfassung] token-buchung abgebrochen", fehlerText(fehler));
  });
  await kiAntwortErfassen({ tenantId: call.tenantId, callId: call.id, zweck: "zusammenfassung", usage: turn.usage });

  const parsed = modellAntwort(turn.text);
  const { summary } = parsed;
  if (typeof summary !== "string" || !summary.trim()) throw new Error("Modellantwort ohne Zusammenfassung");

  const result = normalizeCallResult(parsed, gegenseitenUrteil(parsed, call.transcript));
  let gespeichert;
  try {
    gespeichert = await posteingangsdaten.zusammenfassungAbschliessen(call.id, {
      summary,
      result,
      actionItems: aufgabenAus(result),
      imPosteingang,
    });
  } catch (fehler) {
    throw new Error(`Zusammenfassung und Ergebnis speichern fehlgeschlagen: ${fehlerText(fehler)}`, { cause: fehler });
  }
  return gespeichert ? { ...parsed, summary, result } : null;
}
