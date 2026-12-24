import { HTTP_NOT_FOUND, HTTP_UNAUTHORIZED } from "../utils/http.ts";
import { anrufStart, eroeffnungsVariablen, offenlegungssatz, providerVoicemailMessage } from "../begriffe/anrufstart.ts";
import { callLocaleOf } from "./call-locale.ts";
import { BEGRUESSUNG_BESTAND, PLACEHOLDER_OPENER, begruessungAus, besitzerEroeffnung, sprachwahlAus, drittEroeffnung as drittEroeffnungText } from "../i18n/eroeffnung.ts";
import { RUECKFALL_SPRACHE } from "../i18n/sprache.ts";
import { LOCALES, afterGreeting } from "../i18n/locales.ts";
import { callLimitMs, cappedEndedAtMs, carrierEndMsOf, classifyCallTime } from "../begriffe/anrufdauer.ts";
import { FROM_SOURCE, openingLineHash } from "../begriffe/ausgehender-anruf.ts";
import { istKlingelRueckfrage } from "../begriffe/rueckfrage.ts";
import { ELEVENLABS_HOECHSTDAUER_S } from "../begriffe/anrufe.ts";
import { BRIDGE_STATE, bridgeStateOf, istOutboundElProfil } from "../begriffe/inbound-bridge-state.ts";
import { BEENDE_VERSUCH, ENDE_ANKER, FRIST_ANKER, nachlaufPolitikFuer, pollDarfWirken } from "./nachlauf-politik.ts";
import { BUSY_INVITE_REASON, anbieterAbbruchGrund, POLL_TIMEOUT_REASON, START_UNKLAR_REASON, pollProviderErrorReason, providerErrorReason, reasonWithoutCarrier } from "../begriffe/failure-reason.ts";
import { besitzerAnlassEroeffnung } from "./besitzer-anlass.ts";
import { tenantToolToken } from "./tenant-tool-token.ts";
import { MS_PER_SECOND } from "../utils/timer.ts";
import { anfrage as anfrageNachAussen } from "../utils/anfrage.ts";
import { assertEroeffnungGeprueft } from "./eroeffnungs-waechter.ts";
import { REQUEST_TIMEOUT_MS, endConversation, fetchConversation, listConversations } from "./convai.ts";
import { makeAnrufstartAuftrag } from "./anrufstart-auftrag.ts";
import { AUDIO_TAG, findeB1Treffer } from "./b1-doppelankaendigung.ts";
import { medienwegZeilen } from "./medienweg.ts";
import { spokenTimezoneName } from "./nanp-area-codes.ts";
import { callTimeContext } from "./time-context.ts";
import { EL_TAGS_SCHWELLE, entferneKlammern } from "../i18n/audio-tags.ts";
import { permanentErrorStreakExceeded } from "./fehlerserie.ts";
import { NICHT_ANGENOMMEN_GRUND, nichtErreichtNachFrist } from "./nicht-erreicht-frist.ts";
import { meldeAgentErsteRede } from "./anrufstart-messung.ts";
import { agentAusdrucksmodus, agentTtsModell } from "./agent-stimme.ts";
import { KlammerImSprechtext, sprechtext } from "./sprechtext.ts";
import { meldeBegruessung, meldeVorspannEroeffnung } from "./vorspann-erzeugen.ts";
import { ermittleStimmenAnzahl } from "./wirksame-stimme.ts";
import { jetztDatum, jetztMs, schlafe } from "../utils/zeitquelle.ts";
import { resolveProfileFrom } from "../begriffe/profil.ts";

const PROVIDER_DONE = "done";
const PROVIDER_FAILED = "failed";
const FINISHED_PROVIDER_STATUS = Object.freeze([PROVIDER_DONE, PROVIDER_FAILED]);

function fertigesAnbieterErgebnis(conversation) {
  return conversation && FINISHED_PROVIDER_STATUS.includes(conversation.status) ? conversation : null;
}

const CALL_COMPLETED = "completed";
const CALL_FAILED = "failed";

const PROVIDER_IN_PROGRESS = "in-progress";

const ANSWERED_UNCLEAR_REASON = "call_duration_secs_unusable";

export const ANSWERED_REASON_NOT_ANSWERED = "call_duration_secs_zero_not_answered";
const ANSWERED_REASON_CONVERSATION_RUNNING = "call_duration_secs_unknown_conversation_in_progress";

const ANSWERED_UNCLEAR_REASON_PERMANENT_ERROR = "poll_permanent_provider_error";

const ANSWERED_REASON_PROVIDER_REJECTED = "provider_rejected_before_answer";

const PERMANENT_FETCH_STATUS = Object.freeze([HTTP_UNAUTHORIZED, HTTP_NOT_FOUND]);

export { PERMANENT_ERROR_STREAK_LIMIT } from "./fehlerserie.ts";

const INBOUND_NACHLAUF_FRIST_S = 600;

export const INBOUND_NACHLAUF_FRIST_MS = INBOUND_NACHLAUF_FRIST_S * MS_PER_SECOND;


const ABFRAGE_UEBERNAHME_MS = 30_000;
const ABFRAGE_FRIST_FEHLER = "[fristen] Abfrage-Frist schreiben fehlgeschlagen:";

export const EL_ABORT_PROVIDER_TIMEOUT_MS = 10000;

export const EL_TERMINATION_RESULT_ATTEMPTS = 3;

const AGENT_ROLE = "agent";
const CALLER_ROLE = "caller";

const OBJECTIVE_ACHIEVED_UNKNOWN = "unclear";

const DATA_COLLECTION_ID = Object.freeze({
  APPOINTMENT_DATE: "appointment_date",
  APPOINTMENT_TIME: "appointment_time",
  AMOUNT: "amount",
  CURRENCY: "currency",
  CONFIRMED_TIMEZONE: "confirmed_timezone",
  NEXT_STEPS: "next_steps",
});

const ACTION_ITEM_TYPE = Object.freeze({ TODO: "todo", APPOINTMENT: "appointment" });

const CALLEE_TIMEZONE_ORIGIN_ELEVENLABS = "elevenlabs_data_collection";

function collectedValue(dataCollectionResults, id) {
  const value = dataCollectionResults?.[id]?.value;
  if (value === null || value === undefined || value === "") return null;
  return String(value);
}

export function collectedFieldsOf(conversation) {
  const results = conversation.analysis?.data_collection_results;
  return {
    appointmentDate: collectedValue(results, DATA_COLLECTION_ID.APPOINTMENT_DATE),
    appointmentTime: collectedValue(results, DATA_COLLECTION_ID.APPOINTMENT_TIME),
    amount: collectedValue(results, DATA_COLLECTION_ID.AMOUNT),
    currency: collectedValue(results, DATA_COLLECTION_ID.CURRENCY),
    confirmedTimezone: collectedValue(results, DATA_COLLECTION_ID.CONFIRMED_TIMEZONE),
  };
}

async function persistCollectedFields({ store, callId, conversation, politik }) {
  const collected = collectedFieldsOf(conversation);
  await store.recordProviderCollectedFields(callId, collected);
  if (collected.confirmedTimezone) {
    await store.recordCalleeConfirmedTimezone(callId, {
      timezone: collected.confirmedTimezone,
      origin: CALLEE_TIMEZONE_ORIGIN_ELEVENLABS,
      confirmedAt: jetztDatum().toISOString(),
    });
  }
  const nextStep = politik.naechsteSchritteAlsAufgabe ? nextStepActionItemOf(conversation, collected) : null;
  if (nextStep) await store.addActionItem(callId, nextStep.text, nextStep.type);
}

function nextStepActionItemOf(conversation, collected) {
  const text = collectedValue(
    conversation.analysis?.data_collection_results,
    DATA_COLLECTION_ID.NEXT_STEPS,
  );
  if (!text) return null;
  const istTermin = Boolean(collected.appointmentDate) || Boolean(collected.appointmentTime);
  return { text, type: istTermin ? ACTION_ITEM_TYPE.APPOINTMENT : ACTION_ITEM_TYPE.TODO };
}

const EN_PROMPT = LOCALES.en.prompt;

const KEY_FACT_SEPARATOR = "; ";

const CONSTRAINTS_PRECEDENCE = EN_PROMPT.mandate.constraintsPrecedence.trim();

const BRIEFING_LABEL = `${EN_PROMPT.briefingLabel} `;

const LIST_DASH = /^-\s+/;

const alsText = (wert) => (typeof wert === "string" ? wert.trim() : "");

export function auftraggeberAusdruck(ownerName, ersatz) {
  return alsText(ownerName) || ersatz;
}

const roleOf = (role) => (role === AGENT_ROLE ? AGENT_ROLE : CALLER_ROLE);

const endStatusOf = (conversation) =>
  conversation.status === PROVIDER_DONE ? CALL_COMPLETED : CALL_FAILED;

const objectiveAchievedOf = () => OBJECTIVE_ACHIEVED_UNKNOWN;

const providerSummaryOf = (conversation, politik) => {
  if (!politik.anbieterZusammenfassung) return null;
  const zusammenfassung = conversation.analysis?.transcript_summary;
  if (zusammenfassung) return zusammenfassung;
  return null;
};

const anchorFromProviderDuration = (answeredAtIso) => ({
  answeredAtIso,
  unclearReason: null,
  keepExistingAnchor: false,
});
const clearAnchor = (unclearReason) => ({ answeredAtIso: null, unclearReason, keepExistingAnchor: false });
const keepAnchor = (unclearReason) => ({ answeredAtIso: null, unclearReason, keepExistingAnchor: true });

function usableProviderDuration(durationSecs, endedAtMs) {
  const durationUsable =
    typeof durationSecs === "number" && Number.isFinite(durationSecs) && durationSecs > 0;
  return durationUsable && Number.isFinite(endedAtMs);
}

export function answeredAnchorOutcome(endedAtIso, conversation) {
  const metadata = conversation?.metadata;
  const durationSecs = metadata?.call_duration_secs;
  const endedAtMs = Date.parse(String(endedAtIso));
  if (usableProviderDuration(durationSecs, endedAtMs))
    return anchorFromProviderDuration(new Date(endedAtMs - Number(durationSecs) * MS_PER_SECOND).toISOString());
  if (conversation?.status === PROVIDER_IN_PROGRESS) return keepAnchor(ANSWERED_REASON_CONVERSATION_RUNNING);
  if (metadata?.error) return clearAnchor(ANSWERED_REASON_PROVIDER_REJECTED);
  if (durationSecs === 0) return clearAnchor(ANSWERED_REASON_NOT_ANSWERED);
  return clearAnchor(ANSWERED_UNCLEAR_REASON);
}

const busyAware = (reason) => (reasonWithoutCarrier(reason) === BUSY_INVITE_REASON ? "busy" : reason);

function endeGrundFuer(anchor, conversation) {
  if (anchor.answeredAtIso || anchor.keepExistingAnchor) return null;
  if (anchor.unclearReason === ANSWERED_REASON_NOT_ANSWERED && spokenLines(conversation).length === 0) return NICHT_ANGENOMMEN_GRUND;
  return busyAware(providerErrorReason(conversation.metadata?.error));
}

const spokenLines = ({ transcript }) => {
  if (!transcript) return [];
  return transcript.flatMap((zeile) => (zeile?.message ? [{ ...zeile, message: zeile.message }] : []));
};

function reportAudioTags(callId, lines) {
  const marken = lines
    .filter((zeile) => roleOf(zeile.role) === AGENT_ROLE)
    .flatMap((zeile) => zeile.message.match(AUDIO_TAG) ?? []);
  if (marken.length < EL_TAGS_SCHWELLE || agentAusdrucksmodus()) return marken;
  console.error(
    `[el-tags] call=${callId} treffer=${String(marken.length)} marken=${[...new Set(marken)].join(",")} - ` +
      "der Agent hat Klammerausdruecke GESPROCHEN. Quellen pruefen: tts.suggested_audio_tags " +
      "und turn.soft_timeout_config am Agenten.",
  );
  return marken;
}

function reportDoubleAnnouncements(callId, lines) {
  const treffer = findeB1Treffer(lines);
  if (treffer.length === 0) return treffer;
  const cues = treffer.map((einTreffer) => einTreffer.cues.join("+")).join(",");
  const zeilen = [...new Set(treffer.map((einTreffer) => einTreffer.zeile))].join(",");
  console.error(
    `[el-b1] call=${callId} treffer=${String(treffer.length)} cues=${cues} zeilen=${zeilen} - ` +
      "der Agent hat denselben Inhalt doppelt angekuendigt (B1). Heuristik, NUR Diagnose.",
  );
  return treffer;
}

const bookingBoundary = (spielraumGegeben) =>
  (spielraumGegeben
    ? EN_PROMPT.boundaries.noBookingWithMandate
    : EN_PROMPT.boundaries.noBooking
  ).replace(LIST_DASH, "");

function mandateText(mandate) {
  const spielraum = alsText(mandate?.decide_freely);
  const rahmen = [spielraum, alsText(mandate?.fallback_order)].filter(Boolean).join(" ");
  const grenze = bookingBoundary(Boolean(spielraum));
  return rahmen ? `${rahmen}\n${grenze}` : grenze;
}

function constraintsText(constraints) {
  const verbote = alsText(constraints);
  if (!verbote) return "";
  return `\n${EN_PROMPT.constraintsLabel} ${verbote}\n${CONSTRAINTS_PRECEDENCE}`;
}

const OPEN_QUESTION_ASK_SENTENCE = "Before you say any content that depends on the answer, call get_consult once; if that brings nothing, say openly that this content is still missing and do not make anything up.";
const OPEN_QUESTION_MISSING_SENTENCE = "Your principal could not be asked this; say openly that this content is missing and do not make anything up.";

const istOffeneKlingelRueckfrage = (consult, grenzeMs) => consult.status === "open" && istKlingelRueckfrage(consult, grenzeMs);

function openingQuestionsLine({ call, consultAllowed }) {
  const grenzeMs = call.elBoundAt ? Date.parse(call.elBoundAt) : jetztMs();
  const offene = (call.consults ?? []).filter((consult) => istOffeneKlingelRueckfrage(consult, grenzeMs));
  const fragen = offene.flatMap((consult) => consult.questions ?? []).map(alsText).filter(Boolean);
  if (!fragen.length) return "";
  const satz = consultAllowed === true ? OPEN_QUESTION_ASK_SENTENCE : OPEN_QUESTION_MISSING_SENTENCE;
  return `Open question to your principal, still unanswered: ${fragen.join(KEY_FACT_SEPARATOR)}. ${satz}`;
}

function backgroundText({ context, briefing, openQuestions = "" }) {
  const label = EN_PROMPT.background;
  const lines = [
    contextLine(BRIEFING_LABEL, briefing),
    contextLine(label.summary, context?.summary),
    contextLine(label.relationship, context?.recipient_relationship),
    contextLine(label.outcome, context?.desired_outcome),
    contextLine(label.facts, keyFactsText(context?.key_facts)),
    openQuestions,
  ].filter(Boolean);
  if (!lines.length) return "";
  return `\n${label.heading}\n${lines.join("\n")}\n${label.guardrail}`;
}

export { PLACEHOLDER_OPENER };

function calleeRelationText({ call, owner, begruessung }) {
  if (call.calleeIsOwner !== true) return "";
  const block = `\n${EN_PROMPT.calleeRelation({ owner, disclosure: offenlegungssatz(sprachwahlAus(begruessung), owner) })}`;
  return block.includes(PLACEHOLDER_OPENER) ? "" : block;
}

function voicemailText({ owner, begruessung, openingLine }) {
  const text = providerVoicemailMessage({ locale: sprachwahlAus(begruessung), ownerName: owner, openingLine });
  return text.includes(PLACEHOLDER_OPENER) ? "" : text;
}

const calleeZoneFactSentence = (zone) =>
  `\nThe person you are calling is in the ${zone} time zone - convert every time you agree between those two zones and say which zone you mean.`;

const calleeZoneHypothesisSentence = (zone) =>
  `\nThe person you are calling is probably in the ${zone} time zone. That is an assumption derived from their area code, it is not confirmed, and it may be wrong. Before you name any specific time, confirm it in one short sentence, for example: "I have you down as ${spokenTimezoneName(zone)} - is that right?" Once they have confirmed it, convert every time you agree between those two zones and say which zone you mean.`;

const CALLEE_ZONE_UNKNOWN_SENTENCE = `\nYou do not know which time zone the person you are calling is in, and you must not guess one. Never name an absolute time while the zone is unknown - no specific time, no clock time. Stay vague instead ("tomorrow morning") and let them name the exact time; then repeat it back together with the time zone they used.`;

function calleeTimezoneText({ calleeZone, calleeZoneHypothesis }) {
  if (calleeZone) return calleeZoneFactSentence(calleeZone);
  if (calleeZoneHypothesis) return calleeZoneHypothesisSentence(calleeZoneHypothesis);
  return CALLEE_ZONE_UNKNOWN_SENTENCE;
}

function contextLine(label, wert) {
  const text = alsText(wert);
  return text ? `${label}${text}` : "";
}

function keyFactsText(keyFacts) {
  if (!Array.isArray(keyFacts)) return "";
  return keyFacts.map(alsText).filter(Boolean).join(KEY_FACT_SEPARATOR);
}

const GATE_AVAILABLE = "available";
const GATE_UNAVAILABLE = "unavailable";

const ohneRueckfrageTor = () => false;

function meldeZusammenfassungsfehler(err) {
  console.error("[summary]", Reflect.get(Object(err), "message"));
}

const BEWERTETE_ANRUFE_HOECHSTENS = 10_000;

function merkeBewertet(bewertet, callId) {
  if (bewertet.size >= BEWERTETE_ANRUFE_HOECHSTENS) {
    for (const aeltester of bewertet) {
      bewertet.delete(aeltester);
      break;
    }
  }
  bewertet.add(callId);
}

export function mitAuftragsurteil({ finishCall, summarizeCall, lieseKunde }) {
  const bewertet = new Set();
  return async (call) => {
    let kunde;
    if (istOutboundElProfil(call) && call.status === CALL_COMPLETED && !bewertet.has(call.id)) {
      merkeBewertet(bewertet, call.id);
      kunde = await lieseKunde?.(call.tenantId).catch(() => undefined);
      await summarizeCall(call, kunde).catch(meldeZusammenfassungsfehler);
    }
    return finishCall(call, kunde);
  };
}

const ohneRechercheTor = () => false;

export function dynamicVariables({
  call,
  owner,
  begruessung,
  openingLine,
  eroeffnung = "",
  time,
  consultAllowed,
  lookupAllowed,
  tenantToken,
  eroeffnungGesagt = "",
  callLimitS = "",
}) {
  return {
    eroeffnung_gesagt: eroeffnungGesagt || eroeffnung,
    consult_available: consultAllowed === true ? GATE_AVAILABLE : GATE_UNAVAILABLE,
    lookup_available: lookupAllowed === true ? GATE_AVAILABLE : GATE_UNAVAILABLE,
    ...eroeffnungsVariablen({ openingLine: afterGreeting(openingLine), eroeffnung }),
    owner_name: owner,
    callee: alsText(call.to),
    objective: alsText(call.goal),
    constraints: constraintsText(call.constraints),
    background: backgroundText({ context: call.context, briefing: call.briefing, openQuestions: openingQuestionsLine({ call, consultAllowed }) }),
    mandate: mandateText(call.mandate),
    owner_timezone: alsText(time.ownerZone),
    callee_timezone: calleeTimezoneText(time),
    today: alsText(time.today),
    callee_relation: calleeRelationText({ call, owner, begruessung }),
    voicemail_line: voicemailText({ owner, begruessung, openingLine }),
    call_limit_s: callLimitS,
    inbound_situation: "",
    tenant_token: tenantToken,
  };
}

function recordAbsenderMessung(store, callId, conversation) {
  return store.recordActualSender(callId, {
    e164: conversation.metadata?.phone_call?.agent_number,
    source: FROM_SOURCE.PROVIDER_MEASURED,
  });
}

function bereitsGespeicherteAnbieterZeilen(gespeichert, zeilen) {
  const gleich = (eintrag, zeile) => eintrag.role === roleOf(zeile?.role) && eintrag.text === entferneKlammern(zeile?.message);
  const hoechstens = Math.min(gespeichert.length, zeilen.length);
  const laengen = Array.from(Array(hoechstens).keys(), (index) => hoechstens - index);
  const treffer = laengen.find((anzahl) =>
    gespeichert.slice(gespeichert.length - anzahl).every((eintrag, index) => gleich(eintrag, zeilen[index])),
  );
  return treffer ?? 0;
}

async function schreibeNeueAnbieterZeilenOnce(store, callId, zeilen) {
  const call = await store.leseCall(callId);
  if (!call) return;
  for (const zeile of zeilen.slice(bereitsGespeicherteAnbieterZeilen(call.transcript ?? [], zeilen)))
    await store.addTranscript(callId, roleOf(zeile.role), zeile.message);
}

const anbieterZeilenSchreiber = new Map();

function schreibeNeueAnbieterZeilen(store, callId, zeilen) {
  const ergebnis = (anbieterZeilenSchreiber.get(callId) ?? Promise.resolve()).then(() =>
    schreibeNeueAnbieterZeilenOnce(store, callId, zeilen),
  );
  const ende = ergebnis.catch(() => undefined);
  anbieterZeilenSchreiber.set(callId, ende);
  const raeumeAuf = () => {
    if (anbieterZeilenSchreiber.get(callId) === ende) anbieterZeilenSchreiber.delete(callId);
  };
  ergebnis.then(raeumeAuf, raeumeAuf);
  return ergebnis;
}

async function sichereErgebnisUndFelder({ store, ergebnisSchreiben, callId, conversation, politik }) {
  try {
    const ergebnis = { summary: providerSummaryOf(conversation, politik), objectiveAchieved: objectiveAchievedOf() };
    await ergebnisSchreiben(callId, ergebnis, store);
    await persistCollectedFields({ store, callId, conversation, politik });
    return null;
  } catch (fehler) {
    return { fehler };
  }
}

async function sichereAnbieterKennungen({ store, callId, conversation, fuehrtTelnyxSip }) {
  try {
    if (fuehrtTelnyxSip) await store.recordSipCallId(callId, conversation.metadata?.phone_call?.call_id);
    await recordAbsenderMessung(store, callId, conversation);
    return null;
  } catch (fehler) {
    return { fehler };
  }
}

async function persistProviderResult({ store, ergebnisSchreiben, callId, conversation, belegNachreifbar, politik, stimmenAnzahlFuer }) {
  const zeilen = spokenLines(conversation);
  const audioTagMarken = reportAudioTags(callId, zeilen);
  const b1Treffer = reportDoubleAnnouncements(callId, zeilen);
  const stimmenAnzahl = await stimmenAnzahlFuer(callId);
  await store.recordElDetectorCounts(callId, {
    elTags: audioTagMarken.length,
    elB1: b1Treffer.length,
    ...(stimmenAnzahl === null ? {} : { stimmenAnzahl }),
  });
  await schreibeNeueAnbieterZeilen(store, callId, zeilen);
  const speicherFehler = await sichereErgebnisUndFelder({ store, ergebnisSchreiben, callId, conversation, politik });
  const call = await store.leseCall(callId);
  if (call) meldeAgentErsteRede({ call, conversation });
  const { anrufFuehrtTelnyxSip, recordElevenLabsKostenBelege } = await import("../billing/eingang.ts");
  const fuehrtTelnyxSip = anrufFuehrtTelnyxSip(call);
  const kennungFehler = await sichereAnbieterKennungen({ store, callId, conversation, fuehrtTelnyxSip });
  await recordElevenLabsKostenBelege({
    store,
    callId,
    conversation,
    belegNachreifbar,
    erwarteTelnyxSip: fuehrtTelnyxSip,
    jetzt: () => jetztDatum(),
  });
  if (speicherFehler ?? kennungFehler) throw (speicherFehler ?? kennungFehler).fehler;
}

function ownerFirstMessage({ call, begruessung, firstName, openingLine }) {
  if (call.calleeIsOwner !== true) return "";
  return sichereEroeffnung([besitzerAnlassEroeffnung({ ownerOpening: (vorname) => besitzerEroeffnung(begruessung, vorname), firstName, openingLine })]);
}

function sichereEroeffnung(teile) {
  const text = teile.filter(Boolean).join(" ").trim();
  return !text || text.includes(PLACEHOLDER_OPENER) ? "" : text;
}

function drittEroeffnung({ begruessung, owner, firstName, openingLine }) {
  const { text, pflichtsatz, kiSatz } = drittEroeffnungText(begruessung, {
    ownerName: owner,
    firstName: vornameOhnePlatzhalter(firstName),
    reason: openingLine,
  });
  return { text: sichereEroeffnung([text]), pflichtsatz, kiSatz };
}

function vornameOhnePlatzhalter(firstName) {
  const vorname = alsText(firstName);
  return vorname.includes(PLACEHOLDER_OPENER) ? "" : vorname;
}

function gespeicherteZeile(call) {
  const zeile = call.openingLine;
  return typeof zeile === "string" && call.openingLineSha256 === openingLineHash(zeile) ? zeile : null;
}

function gepruefteZeile(call) {
  const zeile = gespeicherteZeile(call);
  if (zeile === null) {
    throw new Error(`Begruessungszeile fehlt oder passt nicht zum Annahme-Hash, kein Anrufstart: call=${call.id}`);
  }
  return zeile;
}

async function begruessungFuer(texte, call) {
  return begruessungAus(await texte.texteFuer(BEGRUESSUNG_BESTAND, call.language ?? RUECKFALL_SPRACHE));
}

export async function eroeffnungFuerAnruf({ store, texte, call }) {
  const { ownerName, firstName } = await store.tenantContext(call.tenantId);
  const locale = callLocaleOf({ call });
  const begruessung = await begruessungFuer(texte, call);
  const owner = auftraggeberAusdruck(ownerName, begruessung.ersatz);
  const openingLine = gespeicherteZeile(call);
  if (openingLine === null) return { text: "", pflichtsatz: "", voiceId: locale.voiceId };
  const ownerEroeffnung = ownerFirstMessage({ call, begruessung, firstName, openingLine });
  if (ownerEroeffnung) {
    return { text: ownerEroeffnung, pflichtsatz: besitzerEroeffnung(begruessung, alsText(firstName)), voiceId: locale.voiceId };
  }
  const { text, pflichtsatz } = drittEroeffnung({ begruessung, owner, firstName, openingLine });
  return { text, pflichtsatz, voiceId: locale.voiceId };
}

function nurSprechtext(inhalt) {
  const { agent } = inhalt.conversation_config_override;
  const variablen = inhalt.dynamic_variables;
  const gesprochen = [agent.first_message, variablen.eroeffnung, variablen.opening_line, variablen.voicemail_line];
  for (const text of gesprochen.filter(Boolean)) sprechtext(String(text), agentTtsModell());
  return inhalt;
}

export function initiationContent({
  call,
  ownerName,
  firstName,
  time,
  locale,
  begruessung,
  consultAllowed,
  lookupAllowed,
  tenantToken,
  eroeffnungGesagt,
  environment,
}) {
  const openingLine = gepruefteZeile(call);
  const owner = auftraggeberAusdruck(ownerName, begruessung.ersatz);
  const start = anrufStart({
    sprachen: locale,
    dritt: drittEroeffnung({ begruessung, owner, firstName, openingLine }).text,
    ownerEroeffnung: ownerFirstMessage({ call, begruessung, firstName, openingLine }),
    eroeffnungGesagt: Boolean(eroeffnungGesagt),
  });
  return nurSprechtext({
    dynamic_variables: dynamicVariables({
      call,
      owner,
      begruessung,
      openingLine,
      eroeffnung: start.eroeffnung,
      time,
      consultAllowed,
      lookupAllowed,
      tenantToken,
      eroeffnungGesagt,
      callLimitS: String(callLimitMs(call, ELEVENLABS_HOECHSTDAUER_S) / MS_PER_SECOND),
    }),
    conversation_config_override: start.override,
    ...(environment === "production" ? {} : { environment }),
  });
}

const PRUEFZEILE = ".";

export function anrufSprechtextHatKlammer({ ownerName, firstName, language }) {
  try {
    const call = { language, openingLine: PRUEFZEILE, openingLineSha256: openingLineHash(PRUEFZEILE) };
    initiationContent({ call, ownerName, firstName, time: {}, locale: callLocaleOf({ call }), begruessung: begruessungAus(null) });
    return false;
  } catch (fehler) {
    return fehler instanceof KlammerImSprechtext;
  }
}

function carrierEndeIso(call, nowMs) {
  return new Date(cappedEndedAtMs(call, carrierEndMsOf(call, nowMs), ELEVENLABS_HOECHSTDAUER_S)).toISOString();
}

const TRAEGER_ANKER_BLEIBT = keepAnchor(null);
const ankerFuerPolitik = (politik, anbieterAnker) => (politik.ankerNachziehen ? anbieterAnker : TRAEGER_ANKER_BLEIBT);

function pollFristAbgelaufen(call, nowMs, politik) {
  if (politik.fristAnker === FRIST_ANKER.NACHLAUF_START) return nachlaufFristAbgelaufen(call, nowMs);
  return classifyCallTime(call, nowMs, ELEVENLABS_HOECHSTDAUER_S).expired;
}

async function fehlerserieBeendet({ store, call, permanent }) {
  const imGespraech = call.direction === "inbound" && !call.elNachlaufStartedAt;
  return !imGespraech && permanentErrorStreakExceeded({ store, call, permanent });
}

function nachlaufFristAbgelaufen(call, nowMs) {
  if (!call.elNachlaufStartedAt) return false;
  return nowMs - Date.parse(call.elNachlaufStartedAt) >= INBOUND_NACHLAUF_FRIST_MS;
}

export function endeZeitpunktFuer({ store, callId, politik, nowMs }) {
  if (politik.endeAnker !== ENDE_ANKER.CARRIER_ENDE) return undefined;
  return async () => carrierEndeIso(await store.leseCall(callId), nowMs);
}

function endeOhneErgebnisIso({ call, nowMs, politik }) {
  if (politik.endeAnker === ENDE_ANKER.CARRIER_ENDE) return carrierEndeIso(call, nowMs);
  return new Date(cappedEndedAtMs(call, nowMs, ELEVENLABS_HOECHSTDAUER_S)).toISOString();
}

async function finishWithoutProviderResult({
  store,
  beendeAnruf,
  terminateAndBillCall,
  billThunk,
  finishCall,
  endActiveCall,
  endCarrierCall,
  callId,
  nowMs,
  failureReason,
}) {
  const call = await store.leseCall(callId);
  if (!call) return;
  const politik = nachlaufPolitikFuer(call);
  const endedAtIso = endeOhneErgebnisIso({ call, nowMs, politik });
  const beenden = politik.beendeVersuch === BEENDE_VERSUCH.TRAEGER ? endCarrierCall : endActiveCall;
  await beendeAnruf(
    { id: callId },
    {
      ende: { endstatus: CALL_FAILED, zeitpunkt: endedAtIso, fehlergrund: failureReason },
      auflegen: () => beenden(callId),
    },
    { store, finishCall, terminateAndBillCall, billThunk },
  );
}

async function finishExpiredPoll(deps) {
  await finishWithoutProviderResult({ ...deps, failureReason: POLL_TIMEOUT_REASON });
}

async function finishNichtErreicht(deps) {
  await vermerkeAnkerGrund(deps.store, deps.callId, clearAnchor(ANSWERED_REASON_NOT_ANSWERED));
  await finishWithoutProviderResult({ ...deps, failureReason: NICHT_ANGENOMMEN_GRUND });
}

async function finishOnPermanentError(deps) {
  const politik = nachlaufPolitikFuer(await deps.store.leseCall(deps.callId));
  await vermerkeAnkerGrund(deps.store, deps.callId, ankerFuerPolitik(politik, clearAnchor(ANSWERED_UNCLEAR_REASON_PERMANENT_ERROR)));
  await finishWithoutProviderResult({ ...deps, failureReason: pollProviderErrorReason(deps.providerStatus) });
}

const wirksamerAnruf = (call) => (call && pollDarfWirken(call) ? call : null);

const ERGEBNIS_SICHERN_FEHLER = "[el-nachlauf] Anbieter-Ergebnis nicht gesichert, Anruf wird trotzdem beendet und abgerechnet:";
const abschluesseImGang = new Set();

async function finishFromConversation(deps) {
  if (abschluesseImGang.has(deps.callId)) return;
  abschluesseImGang.add(deps.callId);
  try {
    await finishFromConversationOnce(deps);
  } finally {
    abschluesseImGang.delete(deps.callId);
  }
}

function endeEntscheidung(call, vorlaeufig, conversation) {
  const endeGrund = endeGrundFuer(vorlaeufig, conversation);
  const abbruch = call?.direction === "outbound" && !endeGrund ? anbieterAbbruchGrund(conversation) : null;
  const grund = endeGrund ?? abbruch;
  return { grund, status: grund ? CALL_FAILED : endStatusOf(conversation) };
}

async function finishFromConversationOnce({ store, beendeAnruf, ergebnisSchreiben, terminateAndBillCall, billThunk, finishCall, stimmenAnzahlFuer, callId, nowMs, conversation }) {
  const call = await store.leseCall(callId);
  const politik = nachlaufPolitikFuer(call);
  try {
    await persistProviderResult({ store, ergebnisSchreiben, callId, conversation, belegNachreifbar: true, politik, stimmenAnzahlFuer });
  } catch (fehler) {
    if (Reflect.get(Object(fehler), "frist")) throw fehler;
    console.error(ERGEBNIS_SICHERN_FEHLER, `(call=${callId})`, String(fehler));
  }
  const vorlaeufig = ankerFuerPolitik(politik, answeredAnchorOutcome(new Date(nowMs).toISOString(), conversation));
  const { grund, status } = endeEntscheidung(call, vorlaeufig, conversation);
  await vermerkeAnkerGrund(store, callId, vorlaeufig);
  const ende = { endstatus: status, zeitpunkt: endeZeitpunktFuer({ store, callId, politik, nowMs }), fehlergrund: grund };
  await beendeAnruf({ id: callId }, { ende, auflegen: null }, { store, finishCall, terminateAndBillCall, billThunk });
  store.leitungsplaetze?.freigeben(callId);
}

function meldeErgebnisabrufFehler(callId) {
  return (fehler) => {
    console.error(`[el-outbound] Ergebnisabruf unerwartet gescheitert (call=${callId}):`, Reflect.get(Object(fehler), "message"));
  };
}

async function startInboundNachlauf({ store, laufendeInboundPolls, pollConversationResult, callId }) {
  const beanspruchen = store.beanspruecheInboundElNachlauf ?? store.markInboundElNachlaufStarted;
  const { call, changed } = await beanspruchen(callId, jetztDatum().toISOString());
  if (!changed) return;
  console.log(`[el-inbound] nachlauf gestartet (call=${callId})`);
  if (laufendeInboundPolls.has(callId)) return;
  laufendeInboundPolls.add(callId);
  pollConversationResult(callId, call.elevenlabsConversationId).catch(meldeErgebnisabrufFehler(callId));
}

async function awaitAndPersistInboundElResult({ store, ergebnisSchreiben, fetchConversationSoft, stimmenAnzahlFuer, pollMs, callId }) {
  const conversationId = (await store.leseCall(callId))?.elevenlabsConversationId;
  if (!conversationId) return;
  for (let versuch = 1; versuch <= EL_TERMINATION_RESULT_ATTEMPTS; versuch += 1) {
    const { conversation } = await fetchConversationSoft(conversationId, callId, EL_ABORT_PROVIDER_TIMEOUT_MS);
    const fertig = fertigesAnbieterErgebnis(conversation);
    if (fertig) {
      const politik = nachlaufPolitikFuer(await store.leseCall(callId));
      await persistProviderResult({ store, ergebnisSchreiben, callId, conversation: fertig, belegNachreifbar: true, politik, stimmenAnzahlFuer });
      return;
    }
    if (versuch < EL_TERMINATION_RESULT_ATTEMPTS) await schlafe(pollMs);
  }
  console.warn(`[el-inbound] Ergebnis beim Beenden nicht abrufbar (call=${callId})`);
}

async function vermerkeAnkerGrund(store, callId, anchor) {
  if (!anchor.unclearReason) return;
  await store.recordAnsweredUnclearReason(callId, anchor.unclearReason);
  console.error(`[el-outbound] Buchungsanker ohne Anbieter-Dauer (call=${callId}): ${anchor.unclearReason}`);
}

async function fetchConversationOutcome({ account, conversationId, callId, timeoutMs }) {
  try {
    const conversation = await fetchConversation({ fetchImpl: anfrageNachAussen, account, conversationId, timeoutMs });
    return { conversation, permanent: false, providerStatus: null };
  } catch (err) {
    console.error(`[el-outbound] Ergebnisabruf fehlgeschlagen (call=${callId}):`, Reflect.get(Object(err), "message"));
    const providerStatus = Reflect.get(Object(err), "providerStatus");
    return {
      conversation: null,
      permanent: PERMANENT_FETCH_STATUS.includes(providerStatus),
      providerStatus: providerStatus ?? null,
    };
  }
}

async function saveProviderResultIfFetched({ store, ergebnisSchreiben, fetchConversationSoft, stimmenAnzahlFuer, callId }) {
  const call = await store.leseCall(callId);
  const conversationId = call?.elevenlabsConversationId;
  if (!conversationId) return null;
  const { conversation } = await fetchConversationSoft(conversationId, callId, EL_ABORT_PROVIDER_TIMEOUT_MS);
  if (conversation) {
    const politik = nachlaufPolitikFuer(call);
    await persistProviderResult({ store, ergebnisSchreiben, callId, conversation, belegNachreifbar: false, politik, stimmenAnzahlFuer });
    await vermerkeAnkerGrund(store, callId, ankerFuerPolitik(politik, answeredAnchorOutcome(call.endedAt, conversation)));
  }
  return { callId, conversationId };
}

const MAX_GEMELDETE_GESPRAECHE = 1000;

function makeMedienwegWache(erwartetFn) {
  const gemeldet = new Set();
  return function meldeMedienweg({ conversation, callId, conversationId }) {
    try {
      if (gemeldet.has(conversationId)) return;
      const zeilen = medienwegZeilen({ conversation, callId, conversationId, erwartet: erwartetFn() });
      if (zeilen === null) return;
      if (gemeldet.size >= MAX_GEMELDETE_GESPRAECHE) gemeldet.delete(gemeldet.values().next().value);
      gemeldet.add(conversationId);
      console.log(zeilen.info);
      if (zeilen.abweichung) console.warn(zeilen.abweichung);
    } catch (err) {
      console.error(`[el-medienweg] Wache gescheitert (call=${callId}):`, Reflect.get(Object(err), "message"));
    }
  };
}

async function deleteConversationAtProvider({ account, callId, conversationId }) {
  const { accepted, status } = await endConversation({
    fetchImpl: anfrageNachAussen,
    account,
    conversationId,
    timeoutMs: EL_ABORT_PROVIDER_TIMEOUT_MS,
  });
  if (!accepted)
    console.warn(`[el-outbound] Loeschversuch beim Anbieter fehlgeschlagen (call=${callId}) status=${String(status)}`);
}

function makeInhaltsAnfrage({ store, texte, config, consultAllowedForCall, lookupAvailableFor }) {
  return async function inhaltsAnfrageFor(call, kunde) {
    const { ownerName, firstName, timezone, profile } = kunde ?? (await store.tenantContext(call.tenantId));
    const frischesProfil = resolveProfileFrom(call.tenantId, profile);
    const time = callTimeContext({
      tenantTimezone: timezone ?? null,
      callee: call.to,
      jetzt: () => jetztDatum(),
    });
    const locale = callLocaleOf({ call });
    const begruessung = await begruessungFuer(texte, call);
    const consultAllowed = consultAllowedForCall(call, frischesProfil);
    const lookupAllowed = await lookupAvailableFor(call);
    const tenantToken = tenantToolToken({
      secret: config.voice.elevenLabsToolToken,
      tenantId: call.tenantId,
    });
    const { environment } = config.voice.elevenLabsOutbound;
    return { call, ownerName, firstName, time, locale, begruessung, consultAllowed, lookupAllowed, tenantToken, environment };
  };
}

const uebergebeneEroeffnung = ({ conversation_config_override: override, dynamic_variables: variablen }) =>
  [override.agent.first_message, variablen.eroeffnung, variablen.eroeffnung_gesagt].find(Boolean) ?? "";

function begruessungsRahmen(call, ownerEroeffnung) {
  return call.calleeIsOwner === true && ownerEroeffnung ? "eigen" : "dritt";
}

function kiSatzDesAnrufs({ begruessung, ownerName, firstName }, call) {
  const owner = auftraggeberAusdruck(ownerName, begruessung.ersatz);
  return drittEroeffnung({ begruessung, owner, firstName, openingLine: call.openingLine }).kiSatz;
}

function makeInitInhalt(inhaltsAnfrageFor) {
  return async function initInhaltFor(call, eroeffnungGesagt, kunde) {
    const anfrage = await inhaltsAnfrageFor(call, kunde);
    const inhalt = initiationContent(anfrage);
    const pruefkoerper = {
      conversation_initiation_client_data: {
        dynamic_variables: inhalt.dynamic_variables,
        conversation_config_override: inhalt.conversation_config_override,
      },
    };
    assertEroeffnungGeprueft(pruefkoerper, call.id, {
      calleeIsOwner: call.calleeIsOwner === true,
      kiHinweis: kiSatzDesAnrufs(anfrage, call),
    });
    const gesendet = eroeffnungGesagt ? initiationContent({ ...anfrage, eroeffnungGesagt }) : inhalt;
    meldeVorspannEroeffnung({ callId: call.id, text: uebergebeneEroeffnung(gesendet) });
    meldeBegruessung({
      callId: call.id,
      weg: eroeffnungGesagt ? "vorspann" : "agent",
      rahmen: begruessungsRahmen(call, ownerFirstMessage({ call, begruessung: anfrage.begruessung, firstName: anfrage.firstName, openingLine: call.openingLine })),
      sprache: anfrage.locale.providerLanguage,
      satz: call.openingLine,
    });
    return gesendet;
  };
}

function macheAnrufstartAuftragMit(verbindung, { store, config, settings, schreibeAbfrageFrist, beende }) {
  async function haltAnrufStartFest(call, conversationId) {
    try {
      await store.recordElevenlabsConversationId(call.id, conversationId);
    } catch (fehler) {
      console.error("[pg] Flush fehlgeschlagen:", fehler.message);
    }
    await store.save();
    await schreibeAbfrageFrist(call, settings().resultPollMs ?? 0);
  }

  return makeAnrufstartAuftrag({
    ...verbindung,
    store,
    anbieterGespraeche: {
      liste: (query) => listConversations({ fetchImpl: anfrageNachAussen, account: settings(), query }),
      hole: (conversationId) => fetchConversation({ fetchImpl: anfrageNachAussen, account: settings(), conversationId }),
    },
    haltAnrufStartFest,
    beendeStartUnklar: (callId) =>
      finishWithoutProviderResult({ store, ...beende, callId, nowMs: jetztMs(), failureReason: START_UNKLAR_REASON }),
    mandantenToken: (tenantId) => tenantToolToken({ secret: config.voice.elevenLabsToolToken, tenantId }),
    wartefristMs: settings().anrufstartWartefristMs,
  });
}

export function makeElevenLabsOutbound({
  store,
  texte,
  config,
  beendeAnruf,
  ergebnisSchreiben,
  terminateAndBillCall,
  billThunk,
  finishCall,
  consultAllowedForCall = ohneRueckfrageTor,
  lookupAvailableFor = ohneRechercheTor,
  endCarrierCall,
}) {
  for (const [name, funktion] of Object.entries({ beendeAnruf, ergebnisSchreiben }))
    if (typeof funktion !== "function") throw new TypeError(`makeElevenLabsOutbound: ${name} fehlt`);
  const settings = () => config.voice.elevenLabsOutbound;
  const inhaltsAnfrageFor = makeInhaltsAnfrage({ store, texte, config, consultAllowedForCall, lookupAvailableFor });
  const initInhaltFor = makeInitInhalt(inhaltsAnfrageFor);

  const resultPollMs = () => settings().resultPollMs ?? 0;

  const meldeMedienweg = makeMedienwegWache(() => settings().erwarteterMedienweg);
  const stimmenAnzahlFuer = (callId) => ermittleStimmenAnzahl({ store, config, callId });

  async function fetchConversationSoft(conversationId, callId, timeoutMs) {
    const ausgang = await fetchConversationOutcome({ account: settings(), conversationId, callId, timeoutMs });
    meldeMedienweg({ conversation: ausgang.conversation, callId, conversationId });
    return ausgang;
  }

  const laufendeInboundPolls = new Set();
  const laufendeKetten = new Set();

  async function pollConversationResult(callId, conversationId) {
    laufendeKetten.add(callId);
    try {
      await pollTakt(callId, conversationId);
    } finally {
      laufendeInboundPolls.delete(callId);
      laufendeKetten.delete(callId);
    }
  }

  async function schreibeAbfrageFrist(call, abstandMs) {
    const faelligAt = new Date(jetztMs() + abstandMs).toISOString();
    try {
      await store.setzeAbfrageFrist({ callId: call.id, tenantId: call.tenantId, faelligAt });
    } catch (fehler) {
      console.error(ABFRAGE_FRIST_FEHLER, call.id, String(fehler));
    }
  }

  async function abfrageDurchLauf(callId) {
    const call = await store.leseCall(callId);
    const conversationId = call?.elevenlabsConversationId;
    if (!conversationId || laufendeKetten.has(callId)) return;
    if (bridgeStateOf(call) === BRIDGE_STATE.GEBUNDEN) laufendeInboundPolls.add(callId);
    pollConversationResult(callId, conversationId).catch(meldeErgebnisabrufFehler(callId));
  }

  async function pollTakt(callId, conversationId) {
    const call = wirksamerAnruf(await store.leseCall(callId));
    if (!call) return;
    const politik = nachlaufPolitikFuer(call);
    const nowMs = jetztMs();
    const finishDeps = { store, beendeAnruf, ergebnisSchreiben, terminateAndBillCall, billThunk, finishCall, stimmenAnzahlFuer, endActiveCall, endCarrierCall, callId, nowMs };
    if (pollFristAbgelaufen(call, nowMs, politik)) return finishExpiredPoll(finishDeps);
    await schreibeAbfrageFrist(call, REQUEST_TIMEOUT_MS + ABFRAGE_UEBERNAHME_MS);
    const { conversation, permanent, providerStatus } = await fetchConversationSoft(conversationId, callId);
    if (politik.frischPruefenNachAbruf && !pollDarfWirken(await store.leseCall(callId))) return;
    if (await fehlerserieBeendet({ store, call, permanent }))
      return finishOnPermanentError({ ...finishDeps, providerStatus });
    const fertig = fertigesAnbieterErgebnis(conversation);
    if (!fertig) {
      if (conversation && nichtErreichtNachFrist({ call, conversation, nowMs })) return finishNichtErreicht(finishDeps);
      if (conversation) await schreibeNeueAnbieterZeilen(store, callId, spokenLines(conversation));
      await schreibeAbfrageFrist(call, resultPollMs());
      return;
    }
    await finishFromConversation({ ...finishDeps, conversation: fertig });
  }

  async function endActiveCall(callId) {
    const conversationRef = await saveProviderResultIfFetched({
      store,
      ergebnisSchreiben,
      fetchConversationSoft,
      stimmenAnzahlFuer: () => Promise.resolve(null),
      callId,
    });
    if (!conversationRef) return;
    await deleteConversationAtProvider({ account: settings(), ...conversationRef });
  }

  return {
    macheAnrufstartAuftrag: (verbindung) =>
      macheAnrufstartAuftragMit(verbindung, {
        store, config, settings, schreibeAbfrageFrist,
        beende: { beendeAnruf, terminateAndBillCall, billThunk, finishCall, endActiveCall, endCarrierCall },
      }),
    initInhaltFor,
    endActiveCall,
    abfrageDurchLauf,
    startInboundNachlauf: (callId) => startInboundNachlauf({ store, laufendeInboundPolls, pollConversationResult, callId }),
    awaitAndPersistInboundElResult: (callId) =>
      awaitAndPersistInboundElResult({ store, ergebnisSchreiben, fetchConversationSoft, stimmenAnzahlFuer, pollMs: settings().resultPollMs, callId }),
  };
}
