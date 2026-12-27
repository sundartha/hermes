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
      `Du fasst ein Telefonat des KI-Assistenten von ${owner} zusammen. Antworte NUR mit validem JSON in genau dieser Form: {"summary": "...", "reached": "person"|"mailbox"|"nobody", "counterparty_answer": {"kind": "agreed"|"declined", "text": "...", "quote": "..."}|null, "next_steps": [{"who": "assistant"|"customer"|"counterparty"|null, "what": "...", "until": "YYYY-MM-DDTHH:MM"|"YYYY-MM-DD"|null}]}.
"summary": 2-3 Saetze. Nenne konkrete Ergebnisse (vereinbartes Datum/Uhrzeit, Preis, Name der Kontaktperson) statt allgemeiner Umschreibungen, ausserdem Fragen, die offen blieben. Wurde nichts erreicht, nenne den Grund.
"reached": wer am anderen Ende erreicht wurde. "person" = ein Mensch hat gesprochen; "mailbox" = nur ein Anrufbeantworter oder eine Mailbox; "nobody" = kein Mensch und keine Mailbox, z.B. nur ein Telefonmenue oder Stille.
"counterparty_answer": die Antwort der Gegenseite auf das Anliegen. "agreed" gilt nur, wenn die Gegenseite AUSDRUECKLICH zugesagt oder bestaetigt hat, "declined" nur, wenn sie AUSDRUECKLICH abgelehnt hat. "text" ist EIN Satz mit dem Inhalt der Zusage oder Absage, hoechstens 200 Zeichen, in eigenen Worten und nicht woertlich. "quote" ist das woertliche Zitat der Gegenseite aus dem Transkript, das die Antwort belegt. Ohne ein solches Zitat ist "counterparty_answer" null, ebenso wenn kein Mensch erreicht wurde. Eine Zusage des Assistenten oder ein Schweigen der Gegenseite ist keine Antwort.
"next_steps": EINE Liste mit allem, was nach dem Anruf noch zu tun ist, hoechstens 8 Eintraege. Dazu gehoeren vereinbarte Termine, zugesagte Aufgaben und Wuensche der Gegenseite, z.B. eine Bitte um Rueckruf. "who" nennt, wer den Schritt tun muss: "assistant" = der KI-Assistent des Auftraggebers, der auch anruft; "customer" = der Auftraggeber selbst; "counterparty" = die Gegenseite am Telefon; null, wenn es im Gespraech offen blieb. "what" ist EIN Satz, der ohne das Gespraech verstaendlich ist, hoechstens 200 Zeichen. "until" ist die im Gespraech genannte Frist oder der vereinbarte Zeitpunkt; loese Angaben wie "morgen" anhand des Anrufdatums auf; ohne solche Angabe null. Nenne jeden Schritt nur einmal. Bleibt nichts zu tun, ist die Liste leer.
Erfinde nichts: Alles muss im Transkript belegt sein. Schreibe "text" und "what" in der Sprache der "summary".`,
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
      subjectOutbound: (to: string) => `Anruf bei ${to}`,
      subjectInbound: (from: string) => `Anruf von ${from}`,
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
      `Tu résumes un appel téléphonique de l'assistant IA de ${owner}. Réponds UNIQUEMENT avec du JSON valide exactement de cette forme : {"summary": "...", "reached": "person"|"mailbox"|"nobody", "counterparty_answer": {"kind": "agreed"|"declined", "text": "...", "quote": "..."}|null, "next_steps": [{"who": "assistant"|"customer"|"counterparty"|null, "what": "...", "until": "YYYY-MM-DDTHH:MM"|"YYYY-MM-DD"|null}]}.
"summary" : 2-3 phrases. Mentionne des résultats concrets (date/heure convenue, prix, nom de la personne de contact) plutôt que des formulations générales, ainsi que les questions restées ouvertes. Si rien n'a été obtenu, donne la raison.
"reached" : qui a été joint à l'autre bout. "person" = un être humain a parlé ; "mailbox" = uniquement un répondeur ou une messagerie vocale ; "nobody" = ni être humain ni messagerie, p. ex. seulement un menu téléphonique ou du silence.
"counterparty_answer" : la réponse de l'interlocuteur à la demande. "agreed" uniquement si l'interlocuteur a EXPRESSÉMENT accepté ou confirmé, "declined" uniquement s'il a EXPRESSÉMENT refusé. "text" est UNE phrase avec le contenu de l'accord ou du refus, au maximum 200 caractères, reformulée et non mot pour mot. "quote" est la citation littérale de l'interlocuteur tirée du transcript qui prouve la réponse. Sans une telle citation, "counterparty_answer" est null, de même si aucun être humain n'a été joint. Un engagement de l'assistant ou un silence de l'interlocuteur n'est pas une réponse.
"next_steps" : UNE SEULE liste de tout ce qui reste à faire après l'appel, au maximum 8 éléments. En font partie les rendez-vous convenus, les tâches promises et les demandes de l'interlocuteur, p. ex. une demande de rappel. "who" indique qui doit accomplir l'étape : "assistant" = l'assistant IA du client, qui passe aussi les appels ; "customer" = le client lui-même ; "counterparty" = l'interlocuteur au téléphone ; null si l'appel ne le précise pas. "what" est UNE phrase compréhensible sans connaître l'appel, au maximum 200 caractères. "until" est le délai cité ou le moment convenu pendant l'appel ; déduis les indications comme « demain » de la date de l'appel ; sans indication, null. Ne cite chaque étape qu'une seule fois. S'il ne reste rien à faire, la liste est vide.
N'invente rien : tout doit être étayé par le transcript. Rédige "text" et "what" dans la langue de "summary".`,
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
      subjectOutbound: (to: string) => `Appel vers ${to}`,
      subjectInbound: (from: string) => `Appel de ${from}`,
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
      `You are summarising a phone call made by ${owner}'s AI assistant. Reply ONLY with valid JSON in exactly this form: {"summary": "...", "reached": "person"|"mailbox"|"nobody", "counterparty_answer": {"kind": "agreed"|"declined", "text": "...", "quote": "..."}|null, "next_steps": [{"who": "assistant"|"customer"|"counterparty"|null, "what": "...", "until": "YYYY-MM-DDTHH:MM"|"YYYY-MM-DD"|null}]}.
"summary": 2-3 sentences. State concrete outcomes (agreed date/time, price, contact person's name) instead of vague descriptions, and any questions that stayed open. If nothing was achieved, give the reason why.
"reached": who was reached at the other end. "person" = a human spoke; "mailbox" = only an answering machine or voicemail; "nobody" = neither a human nor a voicemail, e.g. only a phone menu or silence.
"counterparty_answer": the other party's answer to the request. Use "agreed" only if the other party EXPLICITLY agreed or confirmed, "declined" only if they EXPLICITLY refused. "text" is ONE sentence with the content of the agreement or refusal, at most 200 characters, in your own words and not verbatim. "quote" is the other party's verbatim quote from the transcript that proves the answer. Without such a quote "counterparty_answer" is null, and also if no human was reached. A promise by the assistant or silence from the other party is not an answer.
"next_steps": ONE list of everything that remains to be done after the call, at most 8 entries. This includes agreed appointments, promised tasks and requests by the other party, e.g. a request to be called back. "who" names who has to do the step: "assistant" = the customer's AI assistant, which also places calls; "customer" = the customer themselves; "counterparty" = the other party on the phone; null if the call left it open. "what" is ONE sentence that can be understood without knowing the call, at most 200 characters. "until" is the deadline stated or the time agreed in the call; resolve wording such as "tomorrow" from the date of the call; without such information, null. List each step only once. If nothing remains to be done, the list is empty.
Invent nothing: everything must be supported by the transcript. Write "text" and "what" in the language of the "summary".`,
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
      subjectOutbound: (to: string) => `Call to ${to}`,
      subjectInbound: (from: string) => `Call from ${from}`,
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
