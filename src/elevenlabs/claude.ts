import { createSecondaryLlmClient } from "./llm/registry.ts";
import { config } from "../config.ts";
import { kundendaten } from "../kundendaten/eingang.ts";
import { posteingangsdaten } from "../posteingang/eingang.ts";
import {
  aufgabenText,
  resolveTimezone,
  normalizeCallResult,
  type AnrufErgebnis,
  type GespeicherterAnruf,
  type Kundenkontext,
} from "../begriffe/eingang.ts";
import { bookTokenUsage, kiAntwortErfassen } from "../billing/eingang.ts";
import { spracheVon, kundentext, type Textpaket } from "../i18n/eingang.ts";
import { fehlerText } from "../utils/eingang.ts";
import { metrics } from "./metrics.ts";
import { todayIn } from "./time-context.ts";
import { gegenseitenUrteil } from "./llm/gegenseiten-urteil.ts";

type Anruf = Pick<GespeicherterAnruf, "id" | "tenantId" | "language" | "direction" | "goal" | "startedAt" | "transcript">;
type Kunde = Pick<Kundenkontext, "settings" | "ownerName" | "timezone">;

interface Zeitzone {
  timezone: Kunde["timezone"] | undefined;
}

interface Modellantwort {
  summary?: unknown;
  reached?: unknown;
  counterparty_answer?: unknown;
  next_steps?: unknown;
}

const SUMMARY_MAX_TOKENS = 2000;

const SUMMARY_MAX_RETRIES = 0;

const summaryLlm = createSecondaryLlmClient({
  config,
  zweck: "zusammenfassung",
  requestTimeoutMs: config.llm.summaryTimeoutMs,
  maxRetries: SUMMARY_MAX_RETRIES,
  metrics,
});

function sprachKlausel(language: string): string {
  return ` Write the summary in the language with the BCP-47 code "${spracheVon(language)}".`;
}

function anrufDatumZeile({ startedAt }: Pick<Anruf, "startedAt">, { timezone, label }: Zeitzone & { label: string }): string {
  if (!startedAt) return "";
  const timeZone = resolveTimezone(timezone);
  const callDate = todayIn(timeZone, () => new Date(startedAt));
  return `\n${label} ${callDate} (${timeZone})`;
}

function eingabeText(call: Anruf, { loc, timezone }: Zeitzone & { loc: Textpaket }): string {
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

function systemPrompt({ loc, owner, language }: { loc: Textpaket; owner: string; language: string }): string {
  return loc.summarySystem(owner) + sprachKlausel(language);
}

const leseJson: (text: string) => Modellantwort = JSON.parse;

function modellAntwort(text: string): Modellantwort {
  try {
    return leseJson(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));
  } catch {
    return {};
  }
}

const EIGENE_SEITE: readonly unknown[] = ["assistant", "customer"];

const aufgabenAus = (ergebnis: AnrufErgebnis): string[] => (ergebnis.nextSteps ?? []).filter(({ who }) => EIGENE_SEITE.includes(who)).map(aufgabenText);

export async function summarizeCall(
  call: Anruf,
  kunde?: Kunde | null,
  { imPosteingang = false }: { imPosteingang?: boolean } = {},
): Promise<(Modellantwort & { summary: string; result: AnrufErgebnis }) | null> {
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
  bookTokenUsage({ tenantId: call.tenantId, callId: call.id, usage: turn.usage }).catch((fehler: unknown) => {
    console.error("[zusammenfassung] token-buchung abgebrochen", fehlerText(fehler));
  });
  await kiAntwortErfassen({ tenantId: call.tenantId, callId: call.id, zweck: "zusammenfassung", usage: turn.usage });

  const parsed = modellAntwort(turn.text);
  const { summary } = parsed;
  if (typeof summary !== "string" || !summary.trim()) throw new Error("Modellantwort ohne Zusammenfassung");

  const result = normalizeCallResult(parsed, gegenseitenUrteil(parsed, call.transcript));
  let gespeichert: boolean;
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
