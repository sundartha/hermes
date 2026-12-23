const SCHLUESSEL: readonly string[] = [
  "Hello, this is Hermes.",
  "I am the AI assistant of {owner}, and I will summarise this conversation for {name}.",
  "I am the AI assistant of {owner}, and I will summarise this conversation for the person I represent.",
  "Hey, it's Hermes, your AI assistant.",
  "Hello, this is an AI assistant calling on behalf of {owner}. This conversation will be summarised for the person I represent.",
  "I am leaving this message because nobody picked up. {reason} I will try again later. Goodbye.",
  "its owner",
];

const DE: readonly string[] = [
  "Hallo, hier ist Hermes.",
  "ich bin der KI-Assistent von {owner}, und ich fasse das Gespräch für {name} zusammen.",
  "ich bin der KI-Assistent von {owner}, und ich fasse das Gespräch für meinen Auftraggeber zusammen.",
  "Hey, hier ist Hermes, dein KI-Assistent.",
  "Guten Tag, hier spricht ein KI-Assistent im Auftrag von {owner}. Das Gespräch wird für meinen Auftraggeber zusammengefasst.",
  "Ich hinterlasse diese Nachricht, weil niemand abgehoben hat. {reason} Ich versuche es später noch einmal. Auf Wiederhören.",
  "meinem Auftraggeber",
];

const FR: readonly string[] = [
  "Bonjour, ici Hermes.",
  "je suis l'assistant IA de {owner}, et je résume cette conversation pour {name}.",
  "je suis l'assistant IA de {owner}, et je résume cette conversation pour mon mandant.",
  "Salut, c'est Hermes, ton assistant IA.",
  "Bonjour, ceci est un assistant IA mandaté par {owner}. Cette conversation sera résumée pour mon mandant.",
  "Je laisse ce message parce que personne n'a décroché. {reason} Je réessaierai plus tard. Au revoir.",
  "mon mandant",
];

function zuSchluesseln(saetze: readonly string[]): Readonly<Record<string, string>> {
  const nachSchluessel: Record<string, string> = {};
  SCHLUESSEL.forEach((schluessel, i) => {
    nachSchluessel[schluessel] = saetze[i] ?? schluessel;
  });
  return Object.freeze(nachSchluessel);
}

export const BEGRUESSUNG_BESTAND = Object.freeze({
  name: "begruessung",
  schluessel: Object.freeze([...SCHLUESSEL]),
  vorbefuellt: Object.freeze({ de: zuSchluesseln(DE), fr: zuSchluesseln(FR) }),
});

const VORBEFUELLT_NACH_SPRACHE = new Map(Object.entries(BEGRUESSUNG_BESTAND.vorbefuellt));

const GEDANKENSTRICH = "–";

function einsetzen(vorlage: string, werte: Readonly<Record<string, string>>): string {
  return vorlage.replace(/\{(owner|name|reason)\}/g, (platzhalter, schluessel: string) => werte[schluessel] ?? platzhalter);
}

export function begruessungAus(texte: Readonly<Record<string, string>> | null): {
  kopf: string; mitName: string; ohneName: string; besitzer: string; offenlegung: string; mailbox: string; ersatz: string;
} {
  const [kopf = "", mitName = "", ohneName = "", besitzer = "", offenlegung = "", mailbox = "", ersatz = ""] = SCHLUESSEL.map(
    (schluessel) => texte?.[schluessel] ?? schluessel,
  );
  return Object.freeze({ kopf, mitName, ohneName, besitzer, offenlegung, mailbox, ersatz });
}

type Begruessung = ReturnType<typeof begruessungAus>;

function kiHinweisRahmen(saetze: Begruessung): { pre: string; post: string } {
  const [pre = "", post = ""] = saetze.mitName.split("{owner}");
  return { pre, post: post.split("{name}")[0] ?? "" };
}

export function offenlegung(saetze: Begruessung, ownerName: string): string {
  return einsetzen(saetze.offenlegung, { owner: ownerName || saetze.ersatz });
}

export function voicemail(saetze: Begruessung, reason: string): string {
  return einsetzen(saetze.mailbox, { reason });
}

function besitzerEroeffnung(saetze: Begruessung, firstName: unknown): string {
  const vorname = typeof firstName === "string" ? firstName.trim() : "";
  if (!vorname || vorname.includes(PLACEHOLDER_OPENER)) return "";
  return saetze.besitzer;
}

function dritt(saetze: Begruessung, { ownerName, firstName, reason }: { ownerName: string; firstName: string; reason: string }): { text: string; pflichtsatz: string } {
  const anlass = reason.replace(/[.!]+$/, "");
  const vorlage = firstName ? saetze.mitName : saetze.ohneName;
  const [vorOwner = "", nachOwner = ""] = vorlage.split("{owner}");
  const kopf = `${saetze.kopf} ${anlass} ${GEDANKENSTRICH} `;
  const pflichtsatz = `${kopf}${vorOwner}${ownerName}`;
  return { text: `${pflichtsatz}${einsetzen(nachOwner, { name: firstName })}`, pflichtsatz };
}

function begruessungFor(language: string): Begruessung {
  if (language === "en") return begruessungAus(null);
  const texte = VORBEFUELLT_NACH_SPRACHE.get(language);
  if (texte === undefined) throw new TypeError(`Unbekannte Sprache: ${language}`);
  return begruessungAus(texte);
}

export function kiHinweisRahmenFor(language: string): { pre: string; post: string } {
  return kiHinweisRahmen(begruessungFor(language));
}

export function afterGreeting(reason: string): string {
  if (!reason) return reason;
  return /^I\b/.test(reason) ? reason : `${reason.charAt(0).toLowerCase()}${reason.slice(1)}`;
}

export const PLACEHOLDER_OPENER = "{{";

export function besitzerEroeffnungFor({ language, firstName }: { language: string; firstName?: unknown }): string {
  return besitzerEroeffnung(begruessungFor(language), firstName);
}

export function drittEroeffnung({ language, ownerName, firstName, reason }: { language: string; ownerName: string; firstName: string; reason: string }): { text: string; pflichtsatz: string } {
  return dritt(begruessungFor(language), { ownerName, firstName, reason });
}
