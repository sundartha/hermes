import { type GespeicherterAnruf, istKlingelRueckfrage, offenlegungssatz, providerVoicemailMessage } from "../begriffe/eingang.ts";
import { type Begruessung, LOCALES, PLACEHOLDER_OPENER, sprachwahlAus } from "../i18n/eingang.ts";
import { alsText, mandatsRahmen } from "./gespraechslage.ts";

type Auftrag = Partial<Pick<GespeicherterAnruf, "constraints" | "context" | "briefing" | "mandate" | "consults" | "elBoundAt" | "calleeIsOwner">>;

interface Auftraggeber {
  owner: string;
  begruessung: Begruessung;
}

const EN_PROMPT = LOCALES.en.prompt;

const KEY_FACT_SEPARATOR = "; ";

const CONSTRAINTS_PRECEDENCE = EN_PROMPT.mandate.constraintsPrecedence.trim();

const BRIEFING_LABEL = `${EN_PROMPT.briefingLabel} `;

const LIST_DASH = /^-\s+/;

const OPEN_QUESTION_ASK_SENTENCE = "Before you say any content that depends on the answer, call get_consult once; if that brings nothing, say openly that this content is still missing and do not make anything up.";
const OPEN_QUESTION_MISSING_SENTENCE = "Your principal could not be asked this; say openly that this content is missing and do not make anything up.";

export function auftraggeberAusdruck(ownerName: string, ersatz: string): string {
  return alsText(ownerName) || ersatz;
}

const bookingBoundary = (spielraumGegeben: boolean): string =>
  (spielraumGegeben
    ? EN_PROMPT.boundaries.noBookingWithMandate
    : EN_PROMPT.boundaries.noBooking
  ).replace(LIST_DASH, "");

export function mandateText(mandate: Auftrag["mandate"]): string {
  const rahmen = mandatsRahmen(mandate);
  const grenze = bookingBoundary(Boolean(alsText(mandate?.decide_freely)));
  return rahmen ? `${rahmen}\n${grenze}` : grenze;
}

export function constraintsText(constraints: Auftrag["constraints"]): string {
  const verbote = alsText(constraints);
  if (!verbote) return "";
  return `\n${EN_PROMPT.constraintsLabel} ${verbote}\n${CONSTRAINTS_PRECEDENCE}`;
}

function openingQuestionsLine({ call, consultAllowed, nowMs }: { call: Auftrag; consultAllowed: unknown; nowMs: number }): string {
  const grenzeMs = call.elBoundAt ? Date.parse(call.elBoundAt) : nowMs;
  const offene = (call.consults ?? []).filter((consult) => consult.status === "open" && istKlingelRueckfrage(consult, grenzeMs));
  const fragen = offene.flatMap((consult) => consult.questions).map(alsText).filter(Boolean);
  if (!fragen.length) return "";
  const satz = consultAllowed === true ? OPEN_QUESTION_ASK_SENTENCE : OPEN_QUESTION_MISSING_SENTENCE;
  return `Open question to your principal, still unanswered: ${fragen.join(KEY_FACT_SEPARATOR)}. ${satz}`;
}

function contextLine(label: string, wert: unknown): string {
  const text = alsText(wert);
  return text ? `${label}${text}` : "";
}

function keyFactsText(keyFacts: unknown): string {
  if (!Array.isArray(keyFacts)) return "";
  return keyFacts.map(alsText).filter(Boolean).join(KEY_FACT_SEPARATOR);
}

export function backgroundText({ call, consultAllowed, nowMs }: { call: Auftrag; consultAllowed: unknown; nowMs: number }): string {
  const label = EN_PROMPT.background;
  const { briefing, context } = call;
  const lines = [
    contextLine(BRIEFING_LABEL, briefing),
    contextLine(label.summary, context?.summary),
    contextLine(label.relationship, context?.recipient_relationship),
    contextLine(label.outcome, context?.desired_outcome),
    contextLine(label.facts, keyFactsText(context?.key_facts)),
    openingQuestionsLine({ call, consultAllowed, nowMs }),
  ].filter(Boolean);
  if (!lines.length) return "";
  return `\n${label.heading}\n${lines.join("\n")}\n${label.guardrail}`;
}

export function calleeRelationText({ call, owner, begruessung }: Auftraggeber & { call: Auftrag }): string {
  if (call.calleeIsOwner !== true) return "";
  const block = `\n${EN_PROMPT.calleeRelation({ owner, disclosure: offenlegungssatz(sprachwahlAus(begruessung), owner) })}`;
  return block.includes(PLACEHOLDER_OPENER) ? "" : block;
}

export function voicemailText({ owner, begruessung, openingLine }: Auftraggeber & { openingLine: string }): string {
  const text = providerVoicemailMessage({ locale: sprachwahlAus(begruessung), ownerName: owner, openingLine });
  return text.includes(PLACEHOLDER_OPENER) ? "" : text;
}
