import { spracheVon } from "./sprache.ts";
import { INBOUND_NOTICES, withInboundNotice } from "./inbound-notice.ts";
import { PROMPT_DE } from "./prompts/de.ts";
import { PROMPT_FR } from "./prompts/fr.ts";
import { PROMPT_EN } from "./prompts/en.ts";
import { STATUS_ANSICHT_TEXTE } from "./mcp-texts.ts";
import { afterGreeting, BEGRUESSUNG_BESTAND, begruessungAus, besitzerEroeffnungFor, offenlegung, voicemail } from "./eroeffnung.ts";
import { FAILURE_REASON_TEXTS, makeStatusBody } from "./failure-reason-texts.ts";

type Sprache = "de" | "en" | "fr";

export const DEFAULT_GREETING = withInboundNotice(
  "Hallo, hier ist der KI-Assistent von {owner}. {owner} kann gerade nicht ans Telefon. Ich kann eine Nachricht für {owner} aufnehmen. Wie kann ich helfen?",
  INBOUND_NOTICES.de,
);

const VOICE_PROFILE_DE = "de-female-neural";
const VOICE_PROFILE_FR = "fr-female-neural";
const VOICE_PROFILE_EN = "en-female-neural";

export const PERSONA_STYLE_IDS = Object.freeze(["warm-persoenlich", "formell-professionell"]);

const NEUTRAL_ADDRESS_CLAUSE_DE = "Sieze fremde Anrufer.";
const NEUTRAL_ADDRESS_CLAUSE_FR = "Vouvoie les interlocuteurs que tu ne connais pas.";
const NEUTRAL_ADDRESS_CLAUSE_EN = "Address unfamiliar callers politely.";

const STYLE_CLAUSES_DE = Object.freeze({
  "warm-persoenlich": "Triff einen warmen, persönlichen Ton und duze den Anrufer.",
  "formell-professionell": "Triff einen formellen, sachlichen Ton und sieze den Anrufer.",
});
const STYLE_CLAUSES_FR = Object.freeze({
  "warm-persoenlich": "Adopte un ton chaleureux et personnel et tutoie ton interlocuteur.",
  "formell-professionell": "Adopte un ton formel et neutre et vouvoie ton interlocuteur.",
});
const STYLE_CLAUSES_EN = Object.freeze({
  "warm-persoenlich": "Use a warm, personal tone and address the other person informally.",
  "formell-professionell": "Use a formal, neutral tone and address the other person politely.",
});

function makeStyleClause(clauses: Readonly<Record<string, string>>, neutralClause: string) {
  return (styleId: string) => (Object.hasOwn(clauses, styleId) ? clauses[styleId] : neutralClause);
}

const BEGRUESSUNG = Object.freeze({
  de: begruessungAus(BEGRUESSUNG_BESTAND.vorbefuellt.de),
  en: begruessungAus(null),
  fr: begruessungAus(BEGRUESSUNG_BESTAND.vorbefuellt.fr),
});

const makeDisclosure = (sprache: Sprache) => (ownerName: unknown) =>
  offenlegung(BEGRUESSUNG[sprache], typeof ownerName === "string" ? ownerName.trim() : "");

const INBOUND_FRAGE_BESITZER = Object.freeze({
  de: "Wie kann ich dir helfen?",
  en: "How can I help you?",
  fr: "Comment je peux t'aider ?",
});

const INBOUND_SELBSTVORSTELLUNG = Object.freeze({
  de: Object.freeze({ mitName: (name: string) => `der KI-Assistent von ${name}`, ohneName: "ein KI-Assistent" }),
  en: Object.freeze({ mitName: (name: string) => `${name}'s AI assistant`, ohneName: "an AI assistant" }),
  fr: Object.freeze({ mitName: (name: string) => `l'assistant IA de ${name}`, ohneName: "un assistant IA" }),
});

const INBOUND_NAME_SATZ_RAHMEN = Object.freeze({
  de: (wer: string) => `Hier ist ${wer}.`,
  en: (wer: string) => `This is ${wer}.`,
  fr: (wer: string) => `Ici ${wer}.`,
});
const INBOUND_GRUSS_SATZ_RAHMEN = Object.freeze({
  de: (wer: string) => `Hallo, hier ist ${wer}.`,
  en: (wer: string) => `Hello, this is ${wer}.`,
  fr: (wer: string) => `Bonjour, ici ${wer}.`,
});
const INBOUND_FEHLERTEIL = Object.freeze({
  de: "Es ist ein technischer Fehler aufgetreten, bitte rufen Sie später noch einmal an.",
  en: "A technical error has occurred, please call again later.",
  fr: "Une erreur technique est survenue, veuillez rappeler plus tard.",
});

const INBOUND_HINWEIS_SATZ = Object.freeze({
  de: "Das Gespräch wird transkribiert und zusammengefasst.",
  en: "This call is transcribed and summarised.",
  fr: "Cet appel est transcrit et résumé.",
});

const INBOUND_FRAGE = Object.freeze({
  de: "Wie kann ich helfen?",
  en: "How can I help?",
  fr: "Comment puis-je aider ?",
});

function makeInboundSelbstvorstellungsSatz(sprache: Sprache, rahmen: Readonly<Record<Sprache, (wer: string) => string>>) {
  const { mitName, ohneName } = INBOUND_SELBSTVORSTELLUNG[sprache];
  return (ownerName: unknown) => {
    const name = typeof ownerName === "string" ? ownerName.trim() : "";
    return rahmen[sprache](name ? mitName(name) : ohneName);
  };
}
const makeInboundNameSatz = (sprache: Sprache) => makeInboundSelbstvorstellungsSatz(sprache, INBOUND_NAME_SATZ_RAHMEN);
const makeInboundGrussSatz = (sprache: Sprache) => makeInboundSelbstvorstellungsSatz(sprache, INBOUND_GRUSS_SATZ_RAHMEN);

const inboundEroeffnungsRest = (sprache: Sprache) => `${INBOUND_HINWEIS_SATZ[sprache]} ${INBOUND_FRAGE[sprache]}`;

function makeInboundEroeffnung(sprache: Sprache) {
  const gruss = makeInboundGrussSatz(sprache);
  return (ownerName: unknown) => `${gruss(ownerName)} ${inboundEroeffnungsRest(sprache)}`;
}

const makeOwnerOpening = (sprache: Sprache) => (firstName: string) => besitzerEroeffnungFor({ language: sprache, firstName });

function makeInboundGrussSatzOwner(sprache: Sprache) {
  const kopf = makeOwnerOpening(sprache);
  return (firstName: string) => kopf(firstName);
}

function makeInboundEroeffnungOwner(sprache: Sprache) {
  const kopf = makeInboundGrussSatzOwner(sprache);
  return (firstName: string) => {
    const satz = kopf(firstName);
    return satz ? `${satz} ${INBOUND_FRAGE_BESITZER[sprache]}` : "";
  };
}

function makeInboundFehlersatz(sprache: Sprache) {
  const nameSatz = makeInboundNameSatz(sprache);
  return (ownerName: unknown) => `${nameSatz(ownerName)} ${INBOUND_FEHLERTEIL[sprache]}`;
}

export const LOCALES = Object.freeze({
  de: Object.freeze({
    language: "de",
    dateLocale: "de-DE",
    sttLocale: "de-DE",
    voiceProfile: VOICE_PROFILE_DE,
    speechClause: "Nur natürlich gesprochenes Deutsch.",
    styleClause: makeStyleClause(STYLE_CLAUSES_DE, NEUTRAL_ADDRESS_CLAUSE_DE),
    disclosure: makeDisclosure("de"),
    disclosureOwnerFallback: BEGRUESSUNG.de.ersatz,
    voicemailBody: (openingLine: string) => voicemail(BEGRUESSUNG.de, openingLine),
    ownerOpening: makeOwnerOpening("de"),
    summarySystem: (owner: string) =>
      `Du fasst ein Telefonat zusammen, das ein KI-Assistent für seinen Auftraggeber ${owner} geführt hat. Der Auftraggeber liest dein Ergebnis statt des Gesprächs und soll sofort wissen, was herauskam und was er selbst noch tun muss. Antworte NUR mit validem JSON in genau dieser Form: {"summary": "...", "reached": "person"|"mailbox"|"nobody", "counterparty_answer": {"kind": "agreed"|"declined", "text": "...", "quote": "..."}|null, "next_steps": [{"who": "assistant"|"customer"|"counterparty"|null, "what": "...", "until": "YYYY-MM-DDTHH:MM"|"YYYY-MM-DD"|null}]}.
"summary": das Ergebnis in 2-3 Sätzen.
"reached": "person" = ein Mensch hat gesprochen; "mailbox" = nur ein Anrufbeantworter oder eine Mailbox; "nobody" = keines von beiden.
"counterparty_answer": die ausdrückliche Zusage ("agreed") oder Absage ("declined") der Gegenseite zum Anliegen, sonst null. "text" gibt sie in einem Satz wieder, "quote" belegt sie: wörtlich aus einer einzigen Zeile der Gegenseite im Transkript kopiert.
"next_steps": was nach dem Gespräch zu tun ist: was darin vereinbart, zugesagt oder erbeten wurde, auch einen Termin wahrzunehmen, und eine Antwort einzuholen, die noch aussteht; keine eigenen Vorschläge. Höchstens 8 Einträge; ist nichts zu tun, eine leere Liste. "who" muss es tun: "customer" = der Auftraggeber; "assistant" = der KI-Assistent, der auch weitere Anrufe übernimmt; "counterparty" = die Gegenseite, wenn sie es selbst übernommen hat; null = nicht erkennbar. "what" ist ein Satz, der ohne das Gespräch verständlich ist. "until" ist die Frist oder der Termin, sonst null.
"text" und "what" haben höchstens 200 Zeichen und stehen in der Sprache der "summary".`,
    llmDegradedSpeech:
      "Entschuldigung, ich kann Ihr Anliegen gerade nicht bearbeiten. Ich melde mich, sobald es wieder möglich ist. Auf Wiederhören.",
    turnErrorSpeech:
      "Entschuldigung, da ist ein technisches Problem aufgetreten. Bitte versuchen Sie es später erneut.",
    budgetExhaustedHangup: "Dieser Anschluss ist gerade nicht erreichbar. Auf Wiederhören.",
    nummerNichtErreichbar: "Diese Nummer ist nicht erreichbar. Auf Wiederhören.",
    greetingDefault: DEFAULT_GREETING,
    inboundNotice: INBOUND_NOTICES.de,
    inboundGrussSatz: makeInboundGrussSatz("de"),
    inboundGrussSatzOwner: makeInboundGrussSatzOwner("de"),
    inboundHinweisSatz: INBOUND_HINWEIS_SATZ.de,
    inboundEroeffnung: makeInboundEroeffnung("de"),
    inboundEroeffnungOwner: makeInboundEroeffnungOwner("de"),
    inboundFehlersatz: makeInboundFehlersatz("de"),
    statusAnsicht: STATUS_ANSICHT_TEXTE.de,
    greetingVariants: Object.freeze([
      "Guten Tag, Sie sprechen mit dem KI-Assistenten von {owner}. Ich nehme Ihre Nachricht für {owner} auf. Wie kann ich helfen?",
      "Hallo! Der KI-Assistent von {owner} hier. Wie kann ich Ihnen weiterhelfen?",
    ]),
    consultFillerSpeech: "Einen kleinen Moment, ich prüfe das kurz. Sind Sie noch dran?",
    prompt: PROMPT_DE,
    postCall: Object.freeze({
      cancelledTitle: "Anruf abgebrochen",
      failedTitle: "Anruf nicht zustande gekommen",
      statusBody: makeStatusBody("Status:", FAILURE_REASON_TEXTS.de),
      summaryTitle: "Neue Call Summary",
      subjectOutbound: (to: string | null) => `Anruf bei ${String(to)}`,
      subjectInbound: (from: string | null) => `Anruf von ${String(from)}`,
    }),
  }),
  fr: Object.freeze({
    language: "fr",
    dateLocale: "fr-FR",
    sttLocale: "fr-FR",
    voiceProfile: VOICE_PROFILE_FR,
    speechClause: "Réponds exclusivement en français parlé et naturel.",
    styleClause: makeStyleClause(STYLE_CLAUSES_FR, NEUTRAL_ADDRESS_CLAUSE_FR),
    disclosure: makeDisclosure("fr"),
    disclosureOwnerFallback: BEGRUESSUNG.fr.ersatz,
    voicemailBody: (openingLine: string) => voicemail(BEGRUESSUNG.fr, openingLine),
    ownerOpening: makeOwnerOpening("fr"),
    summarySystem: (owner: string) =>
      `Tu résumes un appel téléphonique mené par un assistant IA pour son client ${owner}. Le client lit ton résultat à la place de la conversation et doit savoir tout de suite ce qui en est ressorti et ce qui lui reste à faire. Réponds UNIQUEMENT avec du JSON valide exactement de cette forme : {"summary": "...", "reached": "person"|"mailbox"|"nobody", "counterparty_answer": {"kind": "agreed"|"declined", "text": "...", "quote": "..."}|null, "next_steps": [{"who": "assistant"|"customer"|"counterparty"|null, "what": "...", "until": "YYYY-MM-DDTHH:MM"|"YYYY-MM-DD"|null}]}.
"summary" : le résultat en 2-3 phrases.
"reached" : "person" = un être humain a parlé ; "mailbox" = uniquement un répondeur ou une messagerie vocale ; "nobody" = ni l'un ni l'autre.
"counterparty_answer" : l'accord ("agreed") ou le refus ("declined") exprès de l'interlocuteur à la demande, sinon null. "text" le restitue en une phrase, "quote" le prouve : copié mot pour mot d'une seule ligne de l'interlocuteur dans la transcription.
"next_steps" : ce qui est à faire après l'appel : ce qui y a été convenu, promis ou demandé, y compris se rendre à un rendez-vous, et obtenir une réponse encore attendue ; pas de suggestions de ta part. Au maximum 8 éléments ; s'il n'y a rien à faire, une liste vide. "who" doit le faire : "customer" = le client ; "assistant" = l'assistant IA, qui se charge aussi d'autres appels ; "counterparty" = l'interlocuteur, s'il s'y est engagé lui-même ; null = impossible à déterminer. "what" est une phrase compréhensible sans connaître l'appel. "until" est le délai ou le rendez-vous, sinon null.
"text" et "what" ont au maximum 200 caractères et sont dans la langue de "summary".`,
    llmDegradedSpeech:
      "Désolé, je ne peux pas traiter votre demande pour le moment. Je vous recontacte dès que possible. Au revoir.",
    turnErrorSpeech: "Désolé, un problème technique est survenu. Veuillez réessayer plus tard.",
    budgetExhaustedHangup: "Ce numéro n'est pas joignable pour le moment. Veuillez rappeler plus tard. Au revoir.",
    nummerNichtErreichbar: "Ce numéro n'est pas joignable. Au revoir.",
    greetingDefault:
      "Bonjour, vous êtes en relation avec l'assistant IA de {owner}. {owner} n'est pas disponible pour le moment. Je peux prendre un message pour {owner}. Comment puis-je vous aider ?",
    inboundNotice: INBOUND_NOTICES.fr,
    inboundGrussSatz: makeInboundGrussSatz("fr"),
    inboundGrussSatzOwner: makeInboundGrussSatzOwner("fr"),
    inboundHinweisSatz: INBOUND_HINWEIS_SATZ.fr,
    inboundEroeffnung: makeInboundEroeffnung("fr"),
    inboundEroeffnungOwner: makeInboundEroeffnungOwner("fr"),
    inboundFehlersatz: makeInboundFehlersatz("fr"),
    statusAnsicht: STATUS_ANSICHT_TEXTE.fr,
    greetingVariants: Object.freeze([
      "Bonjour, vous êtes bien en ligne avec l'assistant IA de {owner}. Je prends note de votre message pour {owner}. Comment puis-je vous aider ?",
      "Bonjour ! Ici l'assistant IA de {owner}. Comment puis-je vous aider ?",
    ]),
    consultFillerSpeech: "Un petit instant, je vérifie cela. Vous êtes toujours là ?",
    prompt: PROMPT_FR,
    postCall: Object.freeze({
      cancelledTitle: "Appel annulé",
      failedTitle: "Appel non abouti",
      statusBody: makeStatusBody("statut :", FAILURE_REASON_TEXTS.fr),
      summaryTitle: "Nouveau résumé d'appel",
      subjectOutbound: (to: string | null) => `Appel vers ${String(to)}`,
      subjectInbound: (from: string | null) => `Appel de ${String(from)}`,
    }),
  }),
  en: Object.freeze({
    language: "en",
    dateLocale: "en-GB",
    sttLocale: "en-GB",
    voiceProfile: VOICE_PROFILE_EN,
    speechClause: "Reply only in natural, spoken English.",
    styleClause: makeStyleClause(STYLE_CLAUSES_EN, NEUTRAL_ADDRESS_CLAUSE_EN),
    disclosure: makeDisclosure("en"),
    disclosureOwnerFallback: BEGRUESSUNG.en.ersatz,
    voicemailBody: (openingLine: string) => voicemail(BEGRUESSUNG.en, openingLine),
    ownerOpening: makeOwnerOpening("en"),
    summarySystem: (owner: string) =>
      `You are summarising a phone call that an AI assistant handled for its client ${owner}. The client reads your result instead of the conversation and should know at once what came of it and what is left for them to do. Reply ONLY with valid JSON in exactly this form: {"summary": "...", "reached": "person"|"mailbox"|"nobody", "counterparty_answer": {"kind": "agreed"|"declined", "text": "...", "quote": "..."}|null, "next_steps": [{"who": "assistant"|"customer"|"counterparty"|null, "what": "...", "until": "YYYY-MM-DDTHH:MM"|"YYYY-MM-DD"|null}]}.
"summary": the outcome in 2-3 sentences.
"reached": "person" = a human spoke; "mailbox" = only an answering machine or voicemail; "nobody" = neither.
"counterparty_answer": the other party's explicit agreement ("agreed") or refusal ("declined") to the request, otherwise null. "text" gives it in one sentence, "quote" proves it: copied verbatim from a single line of the other party in the transcript.
"next_steps": what has to be done after the call: what was agreed, promised or asked for in it, including attending an appointment, and getting an answer that is still outstanding; no suggestions of your own. At most 8 entries; if there is nothing to do, an empty list. "who" has to do it: "customer" = the client; "assistant" = the AI assistant, which also takes care of further calls; "counterparty" = the other party, if they took it on themselves; null = cannot be told. "what" is one sentence that can be understood without knowing the call. "until" is the deadline or appointment, otherwise null.
"text" and "what" have at most 200 characters and are in the language of the "summary".`,
    llmDegradedSpeech:
      "Sorry, I can't handle your request right now. I'll get back to you as soon as possible. Goodbye.",
    turnErrorSpeech: "Sorry, a technical problem occurred. Please try again later.",
    budgetExhaustedHangup: "This line is currently unavailable. Please try again later. Goodbye.",
    nummerNichtErreichbar: "This number is not available. Goodbye.",
    greetingDefault:
      "Hi, this is the AI assistant of {owner}. {owner} can't take the call right now. I can take a message for {owner}. How can I help?",
    inboundNotice: INBOUND_NOTICES.en,
    inboundGrussSatz: makeInboundGrussSatz("en"),
    inboundGrussSatzOwner: makeInboundGrussSatzOwner("en"),
    inboundHinweisSatz: INBOUND_HINWEIS_SATZ.en,
    inboundEroeffnung: makeInboundEroeffnung("en"),
    inboundEroeffnungOwner: makeInboundEroeffnungOwner("en"),
    inboundFehlersatz: makeInboundFehlersatz("en"),
    statusAnsicht: STATUS_ANSICHT_TEXTE.en,
    greetingVariants: Object.freeze([
      "Hello, you're through to {owner}'s AI assistant. I'll take a message for {owner}. How can I help?",
      "Hi there! This is {owner}'s AI assistant. How can I help you?",
    ]),
    consultFillerSpeech: "One moment, I'm just checking that. Are you still there?",
    prompt: PROMPT_EN,
    postCall: Object.freeze({
      cancelledTitle: "Call cancelled",
      failedTitle: "Call did not connect",
      statusBody: makeStatusBody("status:", FAILURE_REASON_TEXTS.en),
      summaryTitle: "New call summary",
      subjectOutbound: (to: string | null) => `Call to ${String(to)}`,
      subjectInbound: (from: string | null) => `Call from ${String(from)}`,
    }),
  }),
});

export const SUPPORTED_LANGUAGES = Object.freeze(Object.keys(LOCALES));

const DISCLOSURE_NAME_SENTINEL = "\u0000";
export function disclosurePrefixFor(language: string): string {
  return localeFor(language).disclosure(DISCLOSURE_NAME_SENTINEL).split(DISCLOSURE_NAME_SENTINEL, 1).join("");
}

export { afterGreeting, BEGRUESSUNG_BESTAND };

const LOCALE_BY_LANGUAGE = new Map<string | undefined, (typeof LOCALES)[Sprache]>(Object.entries(LOCALES));

export function localeFor(language: string | null | undefined): (typeof LOCALES)[Sprache] {
  if (!language) return LOCALES.en;
  return LOCALE_BY_LANGUAGE.get(spracheVon(language)) ?? LOCALES.en;
}
