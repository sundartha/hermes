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
      `Du fasst ein Telefonat des KI-Assistenten von ${owner} zusammen. Antworte NUR mit validem JSON: {"summary": "2-3 Saetze auf Deutsch", "actionItems": ["..."], "objective_achieved": true|false|"unclear", "outcome": "1 Satz", "commitments": ["..."], "counterparty_commitments": ["..."], "open_points": ["..."], "facts": ["..."]}. Nenne in der summary konkrete Ergebnisse (vereinbartes Datum/Uhrzeit, Preis, Name der Kontaktperson), sofern im Transkript vorhanden, statt allgemeiner Umschreibungen. objective_achieved bewertet AUSSCHLIESSLICH den unter "Auftrag" genannten urspruenglichen Auftrag (bei Inbound-Calls: ob das Anliegen des Anrufers geloest wurde). Vom Assistenten oder Angerufenen selbst eroeffnete Nebenthemen (z.B. ein angebotener oder abgebrochener Termin-Folgeschritt) sind fuer diese Bewertung IRRELEVANT. true = der Auftrag wurde genug beantwortet, auch wenn der Anruf mitten in einem Folgeschritt endete; false = der Auftrag wurde klar nicht erreicht; "unclear" = aus dem Auftrag heraus echt nicht beurteilbar. Action Items nur, wenn ${owner} wirklich etwas tun muss (max. 3). Bereits fest gebuchte Termine sind KEIN Action Item. Ergebnis-Karte: outcome ist EIN Satz mit dem konkreten Ergebnis (vereinbartes Datum/Uhrzeit, Preis, Name) oder - wenn nichts erreicht wurde - woran es lag. commitments sind Zusagen, die der Assistent im Namen von ${owner} gemacht hat; counterparty_commitments sind Zusagen der Gegenstelle. open_points sind Fragen, die offen blieben. facts sind dauerhaft nuetzliche Angaben ueber die Gegenstelle (Oeffnungszeiten, Ansprechpartner, Preise). Jede dieser Listen hoechstens 3 Eintraege, jeder Eintrag hoechstens 200 Zeichen. Erfinde nichts: fehlt eine Angabe im Transkript, bleibt die Liste leer bzw. das Feld null.`,
    summaryEvidenceClause:
      ' Ergaenze ausserdem "evidence": hoechstens 2 kurze, WOERTLICHE Zitate aus dem Transkript, die das Ergebnis belegen. Nur woertlich Gesagtes, nichts Zusammengefasstes.',
    summaryNextStepsClause:
      ' Ergaenze ausserdem "next_steps": EINE Liste mit allem, was nach dem Anruf noch zu tun ist, hoechstens 8 Eintraege der Form {"who": "assistant"|"customer"|"counterparty"|null, "what": "...", "until": "YYYY-MM-DDTHH:MM"|"YYYY-MM-DD"|null}. Dazu gehoeren vereinbarte Termine, zugesagte Aufgaben und Wuensche der Gegenseite, z.B. eine Bitte um Rueckruf. "who" nennt, wer den Schritt tun muss: "assistant" = der KI-Assistent des Auftraggebers, der auch anruft; "customer" = der Auftraggeber selbst; "counterparty" = die Gegenseite am Telefon; null, wenn es im Gespraech offen blieb. "what" ist EIN Satz, der ohne das Gespraech verstaendlich ist. "until" ist die im Gespraech genannte Frist oder der vereinbarte Zeitpunkt; loese Angaben wie "morgen" anhand des Anrufdatums auf; ohne solche Angabe null. Nimm nur Schritte auf, die im Transkript belegt sind, jeden nur einmal. Bleibt nichts zu tun, ist die Liste leer.',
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
      `Tu résumes un appel téléphonique de l'assistant IA de ${owner}. Réponds UNIQUEMENT avec du JSON valide : {"summary": "2-3 phrases en français", "actionItems": ["..."], "objective_achieved": true|false|"unclear", "outcome": "1 phrase", "commitments": ["..."], "counterparty_commitments": ["..."], "open_points": ["..."], "facts": ["..."]}. Mentionne dans le résumé des résultats concrets (date/heure convenue, prix, nom de la personne de contact), si le transcript les contient, plutôt que des formulations générales. objective_achieved évalue EXCLUSIVEMENT la mission initiale (pour les appels entrants : si la demande de l'appelant a été résolue). Les sujets annexes ouverts par l'assistant ou l'interlocuteur lui-même (par ex. une prise de rendez-vous proposée ou interrompue) sont SANS PERTINENCE pour cette évaluation. true = la mission a été suffisamment traitée, même si l'appel s'est terminé au milieu d'une étape de suivi ; false = la mission n'a clairement pas été atteinte ; "unclear" = réellement impossible à juger à partir de la mission. N'ajoute des action items que si ${owner} doit réellement faire quelque chose (max. 3). Les rendez-vous déjà fermement réservés ne sont PAS un action item. Fiche de résultat : outcome est UNE phrase avec le résultat concret (date/heure convenue, prix, nom) ou - si rien n'a été obtenu - la raison. commitments sont les engagements pris par l'assistant au nom de ${owner} ; counterparty_commitments sont les engagements de l'interlocuteur. open_points sont les questions restées ouvertes. facts sont des informations durablement utiles sur l'interlocuteur (horaires, contact, prix). Chacune de ces listes contient au maximum 3 éléments, chaque élément au maximum 200 caractères. N'invente rien : si une information manque dans le transcript, la liste reste vide ou le champ reste null.`,
    summaryEvidenceClause:
      ' Ajoute aussi "evidence" : au maximum 2 courtes citations LITTÉRALES du transcript qui étayent le résultat. Uniquement des propos littéraux, rien de résumé.',
    summaryNextStepsClause:
      ' Ajoute aussi "next_steps" : UNE SEULE liste de tout ce qui reste à faire après l\'appel, au maximum 8 éléments de la forme {"who": "assistant"|"customer"|"counterparty"|null, "what": "...", "until": "YYYY-MM-DDTHH:MM"|"YYYY-MM-DD"|null}. En font partie les rendez-vous convenus, les tâches promises et les demandes de l\'interlocuteur, p. ex. une demande de rappel. "who" indique qui doit accomplir l\'étape : "assistant" = l\'assistant IA du client, qui passe aussi les appels ; "customer" = le client lui-même ; "counterparty" = l\'interlocuteur au téléphone ; null si l\'appel ne le précise pas. "what" est UNE phrase compréhensible sans connaître l\'appel. "until" est le délai cité ou le moment convenu pendant l\'appel ; déduis les indications comme « demain » de la date de l\'appel ; sans indication, null. Ne retiens que les étapes étayées par le transcript, chacune une seule fois. S\'il ne reste rien à faire, la liste est vide.',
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
      `You are summarising a phone call made by ${owner}'s AI assistant. Reply ONLY with valid JSON: {"summary": "2-3 sentences in English", "actionItems": ["..."], "objective_achieved": true|false|"unclear", "outcome": "1 sentence", "commitments": ["..."], "counterparty_commitments": ["..."], "open_points": ["..."], "facts": ["..."]}. State concrete outcomes in the summary (agreed date/time, price, contact person's name) if present in the transcript, instead of vague descriptions. objective_achieved judges ONLY the original objective (for inbound calls: whether the caller's request was resolved). Side topics opened by the assistant or the other party themselves (e.g. an offered or abandoned appointment follow-up) are IRRELEVANT to this judgement. true = the objective was answered well enough, even if the call ended in the middle of a follow-up step; false = the objective was clearly not achieved; "unclear" = genuinely impossible to judge from the objective. Only add action items if ${owner} really needs to do something (max. 3). Appointments that are already firmly booked are NOT an action item. Result card: outcome is ONE sentence with the concrete result (agreed date/time, price, name) or - if nothing was achieved - the reason why. commitments are promises the assistant made on behalf of ${owner}; counterparty_commitments are promises made by the other party. open_points are questions that stayed open. facts are durably useful details about the other party (opening hours, contact person, prices). Each of these lists holds at most 3 entries, each entry at most 200 characters. Invent nothing: if a detail is missing from the transcript, the list stays empty or the field stays null.`,
    summaryEvidenceClause:
      ' Also add "evidence": at most 2 short, VERBATIM quotes from the transcript that support the outcome. Only verbatim wording, nothing summarised.',
    summaryNextStepsClause:
      ' Also add "next_steps": ONE list of everything that remains to be done after the call, at most 8 entries of the form {"who": "assistant"|"customer"|"counterparty"|null, "what": "...", "until": "YYYY-MM-DDTHH:MM"|"YYYY-MM-DD"|null}. This includes agreed appointments, promised tasks and requests by the other party, e.g. a request to be called back. "who" names who has to do the step: "assistant" = the customer\'s AI assistant, which also places calls; "customer" = the customer themselves; "counterparty" = the other party on the phone; null if the call left it open. "what" is ONE sentence that can be understood without knowing the call. "until" is the deadline stated or the time agreed in the call; resolve wording such as "tomorrow" from the date of the call; without such information, null. Only include steps supported by the transcript, each only once. If nothing remains to be done, the list is empty.',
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
