const AGENT_NAME = "Hermes";

const TEXTE = Object.freeze({
  de: Object.freeze({
    kopf: `Hallo, hier ist ${AGENT_NAME}.`,
    kiHinweis: (name: string) => `ich bin der KI-Assistent von ${name}`,
    zusammenfassung: (fuer: string) => `ich fasse das Gespräch für ${fuer} zusammen`,
    auftraggeber: "meinen Auftraggeber",
    verbinder: "und",
    besitzer: `Hey, hier ist ${AGENT_NAME}, dein KI-Assistent.`,
    besitzerFrage: "Wie kann ich dir helfen?",
  }),
  en: Object.freeze({
    kopf: `Hello, this is ${AGENT_NAME}.`,
    kiHinweis: (name: string) => `I am the AI assistant of ${name}`,
    zusammenfassung: (fuer: string) => `I will summarise this conversation for ${fuer}`,
    auftraggeber: "the person I represent",
    verbinder: "and",
    besitzer: `Hey, it's ${AGENT_NAME}, your AI assistant.`,
    besitzerFrage: "How can I help you?",
  }),
  fr: Object.freeze({
    kopf: `Bonjour, ici ${AGENT_NAME}.`,
    kiHinweis: (name: string) => `je suis l'assistant IA de ${name}`,
    zusammenfassung: (fuer: string) => `je résume cette conversation pour ${fuer}`,
    auftraggeber: "mon mandant",
    verbinder: "et",
    besitzer: `Salut, c'est ${AGENT_NAME}, ton assistant IA.`,
    besitzerFrage: "Comment je peux t'aider ?",
  }),
});

const OWNER_PLATZHALTER = "{owner}";
const FUER_PLATZHALTER = "{fuer}";

function begruessungSaetze(texte: (typeof TEXTE)[keyof typeof TEXTE]): string[] {
  return [
    texte.kopf,
    texte.kiHinweis(OWNER_PLATZHALTER),
    texte.zusammenfassung(FUER_PLATZHALTER),
    texte.auftraggeber,
    texte.verbinder,
    texte.besitzer,
    texte.besitzerFrage,
  ];
}

const BEGRUESSUNG_SCHLUESSEL = begruessungSaetze(TEXTE.en);

function vorbefuellung(texte: (typeof TEXTE)[keyof typeof TEXTE]): Readonly<Record<string, string>> {
  const nachSchluessel: Record<string, string> = {};
  begruessungSaetze(texte).forEach((satz, i) => {
    nachSchluessel[BEGRUESSUNG_SCHLUESSEL[i] ?? satz] = satz;
  });
  return Object.freeze(nachSchluessel);
}

export const BEGRUESSUNG_BESTAND = Object.freeze({
  name: "begruessung",
  schluessel: Object.freeze(BEGRUESSUNG_SCHLUESSEL),
  vorbefuellt: Object.freeze({
    de: vorbefuellung(TEXTE.de),
    fr: vorbefuellung(TEXTE.fr),
  }),
});

const TEXTE_NACH_SPRACHE = new Map(Object.entries(TEXTE));

const GEDANKENSTRICH = "–";
const NAME_PLATZHALTER = "\u0000";

function texteFor(language: string) {
  const texte = TEXTE_NACH_SPRACHE.get(language);
  if (texte === undefined) throw new TypeError(`Unbekannte Sprache: ${language}`);
  return texte;
}

function kiHinweisFor(language: string, ownerName: string) {
  return texteFor(language).kiHinweis(ownerName);
}

export function kiHinweisRahmenFor(language: string): { pre: string; post: string } {
  const [pre = "", post = ""] = kiHinweisFor(language, NAME_PLATZHALTER).split(NAME_PLATZHALTER);
  return { pre, post };
}

export function afterGreeting(reason: string): string {
  if (!reason) return reason;
  return /^I\b/.test(reason) ? reason : `${reason.charAt(0).toLowerCase()}${reason.slice(1)}`;
}

export const PLACEHOLDER_OPENER = "{{";

export function besitzerEroeffnung({ language, firstName }: { language: string; firstName?: unknown }): string {
  const vorname = typeof firstName === "string" ? firstName.trim() : "";
  if (!vorname || vorname.includes(PLACEHOLDER_OPENER)) return "";
  return texteFor(language).besitzer;
}

export function besitzerFrage(language: string): string {
  return texteFor(language).besitzerFrage;
}

export function drittEroeffnung({ language, ownerName, firstName, reason }: { language: string; ownerName: string; firstName: string; reason: string }): { text: string; pflichtsatz: string } {
  const texte = texteFor(language);
  const anlass = reason.replace(/[.!]+$/, "");
  const kopf = `${texte.kopf} ${anlass} ${GEDANKENSTRICH} `;
  const pflichtsatz = `${kopf}${kiHinweisFor(language, ownerName)}`;
  const fuer = firstName || texte.auftraggeber;
  return { text: `${pflichtsatz}, ${texte.verbinder} ${texte.zusammenfassung(fuer)}.`, pflichtsatz };
}
