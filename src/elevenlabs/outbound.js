import {
  MS_PER_SECOND,
  anfrage as anfrageNachAussen,
  jetztDatum,
  jetztMs,
} from "../utils/eingang.ts";
import {
  beendetMsAus,
  ersterAbrufMs,
  anrufStart,
  elevenLabsWaehlt,
  eroeffnungsVariablen,
  offenlegungssatz,
  providerVoicemailMessage,
  callLimitMs,
  openingLineHash,
  istKlingelRueckfrage,
  ELEVENLABS_HOECHSTDAUER_S,
  START_UNKLAR_REASON,
  resolveProfileFrom,
} from "../begriffe/eingang.ts";
import { ergebnisWartezeitMs } from "../config.ts";
import { callLocaleOf } from "./call-locale.ts";
import {
  BEGRUESSUNG_BESTAND,
  PLACEHOLDER_OPENER,
  begruessungAus,
  besitzerEroeffnung,
  sprachwahlAus,
  drittEroeffnung as drittEroeffnungText,
  RUECKFALL_SPRACHE,
  LOCALES,
  afterGreeting,
} from "../i18n/eingang.ts";
import { besitzerAnlassEroeffnung } from "./besitzer-anlass.ts";
import { tenantToolToken } from "./tenant-tool-token.ts";
import { assertEroeffnungGeprueft } from "./eroeffnungs-waechter.ts";
import { fetchConversation, listConversations } from "./convai.ts";
import { makeAnrufBeauftragung } from "./anruf-beauftragen.ts";
import { makeAnrufstartAuftrag } from "./anrufstart-auftrag.ts";
import { spokenTimezoneName } from "./nanp-area-codes.ts";
import { callTimeContext } from "./time-context.ts";
import { begruessungHinweis } from "./begruessung-hinweis.ts";
import { alsText, gespraechslage, mandatsRahmen, werkzeugTor } from "./gespraechslage.ts";
import { ABFRAGE_FRIST_FEHLER, macheGespraechAbfrage, macheGespraechAbruf } from "./gespraech-abrufen.ts";
import { macheGespraechBeenden } from "./gespraech-beenden.ts";
import { macheGespraechSichern } from "./gespraech-sichern.ts";
import { agentTtsModell } from "./agent-stimme.ts";
import { KlammerImSprechtext, sprechtext } from "./sprechtext.ts";
import { meldeBegruessung, meldeVorspannEroeffnung } from "./vorspann-erzeugen.ts";
import { ermittleStimmenAnzahl } from "./wirksame-stimme.ts";

const EN_PROMPT = LOCALES.en.prompt;

const KEY_FACT_SEPARATOR = "; ";

const CONSTRAINTS_PRECEDENCE = EN_PROMPT.mandate.constraintsPrecedence.trim();

const BRIEFING_LABEL = `${EN_PROMPT.briefingLabel} `;

const LIST_DASH = /^-\s+/;

export function auftraggeberAusdruck(ownerName, ersatz) {
  return alsText(ownerName) || ersatz;
}

const bookingBoundary = (spielraumGegeben) =>
  (spielraumGegeben
    ? EN_PROMPT.boundaries.noBookingWithMandate
    : EN_PROMPT.boundaries.noBooking
  ).replace(LIST_DASH, "");

function mandateText(mandate) {
  const rahmen = mandatsRahmen(mandate);
  const grenze = bookingBoundary(Boolean(alsText(mandate?.decide_freely)));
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

const ohneRueckfrageTor = () => false;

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
  environment,
}) {
  const gesagt = eroeffnungGesagt || eroeffnung;
  return {
    eroeffnung_gesagt: gesagt,
    begruessung_hinweis: begruessungHinweis({ umgebung: environment, agentBegruesst: elevenLabsWaehlt(call), gesagt }),
    consult_available: werkzeugTor(consultAllowed),
    lookup_available: werkzeugTor(lookupAllowed),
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

function ausgehendeLage({ call, owner, begruessung, time, consultAllowed, lookupAllowed }) {
  return gespraechslage({
    eingehend: false,
    owner,
    callee: alsText(call.to),
    ownerAmTelefon: call.calleeIsOwner === true,
    pflichtsatz: offenlegungssatz(sprachwahlAus(begruessung), owner),
    objective: alsText(call.goal),
    mandate: call.mandate,
    time,
    consultAllowed,
    lookupAllowed,
  });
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
  const hoechstdauerS = callLimitMs(call, ELEVENLABS_HOECHSTDAUER_S) / MS_PER_SECOND;
  const start = anrufStart({
    sprachen: locale,
    dritt: drittEroeffnung({ begruessung, owner, firstName, openingLine }).text,
    ownerEroeffnung: ownerFirstMessage({ call, begruessung, firstName, openingLine }),
    eroeffnungGesagt: Boolean(eroeffnungGesagt),
    elevenLabsWaehlt: elevenLabsWaehlt(call),
  });
  return nurSprechtext({
    dynamic_variables: {
      ...dynamicVariables({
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
        callLimitS: String(hoechstdauerS),
        environment,
      }),
      ...ausgehendeLage({ call, owner, begruessung, time, consultAllowed, lookupAllowed }),
    },
    conversation_config_override: {
      ...start.override,
      ...(elevenLabsWaehlt(call) ? { conversation: { max_duration_seconds: hoechstdauerS } } : {}),
    },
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
  if (ownerFirstMessage({ call, begruessung, firstName, openingLine: call.openingLine })) return besitzerEroeffnung(begruessung, firstName);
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
      elevenLabsWaehlt: elevenLabsWaehlt(call),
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

function makeHaltAnrufStartFest({ store, planeNaechsteAbfrage, wendeStartfehlerAn }) {
  async function speichereKennung(call, conversationId) {
    try {
      await store.recordElevenlabsConversationId(call.id, conversationId);
    } catch (fehler) {
      console.error(`[pg] Gespraechskennung nicht gespeichert call=${call.id} conversation=${conversationId}: ${fehler.message}`);
    }
  }

  async function stelleErgebnisFaellig(call) {
    try {
      const { endedAt } = (await store.leseCall(call.id)) ?? {};
      if (!endedAt) return;
      const faelligMs = ersterAbrufMs({ beendetMs: beendetMsAus(endedAt), wartezeitMs: ergebnisWartezeitMs });
      await store.ergebnisVerschieben(call, new Date(faelligMs).toISOString());
    } catch (fehler) {
      console.error(ABFRAGE_FRIST_FEHLER, call.id, String(fehler));
    }
  }

  async function wendeFruehenStartfehlerAn(call, conversationId) {
    try {
      await wendeStartfehlerAn(conversationId);
    } catch (fehler) {
      console.error(`[el-meldung] frueher Startfehler nicht angewendet call=${call.id}: ${fehler.message}`);
    }
  }

  return async function haltAnrufStartFest(call, conversationId) {
    await speichereKennung(call, conversationId);
    if (elevenLabsWaehlt(call)) await stelleErgebnisFaellig(call);
    else await planeNaechsteAbfrage(call);
    await wendeFruehenStartfehlerAn(call, conversationId);
  };
}

function macheAnrufstartAuftragMit(verbindung, { store, config, settings, haltAnrufStartFest, finishWithoutProviderResult }) {
  return makeAnrufstartAuftrag({
    ...verbindung,
    store,
    anbieterGespraeche: {
      liste: (query) => listConversations({ fetchImpl: anfrageNachAussen, account: settings(), query }),
      hole: (conversationId) => fetchConversation({ fetchImpl: anfrageNachAussen, account: settings(), conversationId }),
    },
    haltAnrufStartFest,
    beendeStartUnklar: (callId) =>
      finishWithoutProviderResult({ callId, nowMs: jetztMs(), failureReason: START_UNKLAR_REASON }),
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
  umhuelleAbschluss = (abschluss) => abschluss,
  wendeStartfehlerAn = async () => {},
  hatAusgang,
}) {
  for (const [name, funktion] of Object.entries({ beendeAnruf, ergebnisSchreiben }))
    if (typeof funktion !== "function") throw new TypeError(`makeElevenLabsOutbound: ${name} fehlt`);
  const settings = () => config.voice.elevenLabsOutbound;
  const initInhaltFor = makeInitInhalt(makeInhaltsAnfrage({ store, texte, config, consultAllowedForCall, lookupAvailableFor }));

  const stimmenAnzahlFuer = (callId) => ermittleStimmenAnzahl({ store, config, callId });
  const sichern = macheGespraechSichern(store);
  const abruf = macheGespraechAbruf(settings);
  const beenden = macheGespraechBeenden({
    store,
    konto: settings,
    beendeAnruf,
    finishCall,
    terminateAndBillCall,
    billThunk,
    endCarrierCall,
    persistProviderResult: sichern.persistProviderResult,
    stimmenAnzahlFuer,
    fetchConversationSoft: abruf.fetchConversationSoft,
  });
  const { planeNaechsteAbfrage, uebernimmGespraech, abfrageDurchLauf } = macheGespraechAbfrage({
    store,
    abfrageAbstandMs: () => settings().resultPollMs ?? 0,
    abruf,
    beenden,
    sichern,
    stimmenAnzahlFuer,
    ergebnisSchreiben,
    umhuelleAbschluss,
  });
  const haltAnrufStartFest = makeHaltAnrufStartFest({ store, planeNaechsteAbfrage, wendeStartfehlerAn });

  return {
    macheAnrufstartAuftrag: (verbindung) =>
      macheAnrufstartAuftragMit(verbindung, {
        store, config, settings, haltAnrufStartFest,
        finishWithoutProviderResult: beenden.finishWithoutProviderResult,
      }),
    anrufBeauftragung: makeAnrufBeauftragung({
      store,
      konto: settings,
      nurErfunden: () => config.safety.fakeOriginate,
      hatAusgang,
      initInhaltFor,
      haltAnrufStartFest,
    }),
    initInhaltFor,
    endActiveCall: beenden.endActiveCall,
    holeGespraech: abruf.holeGespraech,
    uebernimmGespraech,
    abfrageDurchLauf,
  };
}
