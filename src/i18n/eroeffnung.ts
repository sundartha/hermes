const ENGLISCH = {
  kopf: "Hello, this is Hermes.",
  mitName: "I am the AI assistant of {owner}, and I will summarise this conversation for {name}.",
  ohneName: "I am the AI assistant of {owner}, and I will summarise this conversation for the person I represent.",
  besitzer: "Hey, it's Hermes, your AI assistant.",
  offenlegung: "Hello, this is an AI assistant calling on behalf of {owner}. This conversation will be summarised for the person I represent.",
  mailbox: "I am leaving this message because nobody picked up. {reason} I will try again later. Goodbye.",
  ersatz: "its owner",
};

type Felder = Readonly<Record<keyof typeof ENGLISCH, string>>;

const DE: Felder = {
  kopf: "Hallo, hier ist Hermes.",
  mitName: "ich bin der KI-Assistent von {owner}, und ich fasse das Gespräch für {name} zusammen.",
  ohneName: "ich bin der KI-Assistent von {owner}, und ich fasse das Gespräch für meinen Auftraggeber zusammen.",
  besitzer: "Hey, hier ist Hermes, dein KI-Assistent.",
  offenlegung: "Guten Tag, hier spricht ein KI-Assistent im Auftrag von {owner}. Das Gespräch wird für meinen Auftraggeber zusammengefasst.",
  mailbox: "Ich hinterlasse diese Nachricht, weil niemand abgehoben hat. {reason} Ich versuche es später noch einmal. Auf Wiederhören.",
  ersatz: "meinem Auftraggeber",
};

const FR: Felder = {
  kopf: "Bonjour, ici Hermes.",
  mitName: "je suis l'assistant IA de {owner}, et je résume cette conversation pour {name}.",
  ohneName: "je suis l'assistant IA de {owner}, et je résume cette conversation pour mon mandant.",
  besitzer: "Salut, c'est Hermes, ton assistant IA.",
  offenlegung: "Bonjour, ceci est un assistant IA mandaté par {owner}. Cette conversation sera résumée pour mon mandant.",
  mailbox: "Je laisse ce message parce que personne n'a décroché. {reason} Je réessaierai plus tard. Au revoir.",
  ersatz: "mon mandant",
};

const SCHLUESSEL: readonly string[] = Object.values(ENGLISCH);

function zuSchluesseln(saetze: Felder): Readonly<Record<string, string>> {
  return Object.freeze({
    [ENGLISCH.kopf]: saetze.kopf,
    [ENGLISCH.mitName]: saetze.mitName,
    [ENGLISCH.ohneName]: saetze.ohneName,
    [ENGLISCH.besitzer]: saetze.besitzer,
    [ENGLISCH.offenlegung]: saetze.offenlegung,
    [ENGLISCH.mailbox]: saetze.mailbox,
    [ENGLISCH.ersatz]: saetze.ersatz,
  });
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

export function begruessungAus(texte: Readonly<Record<string, string>> | null): Readonly<Record<keyof typeof ENGLISCH, string>> {
  const satz = (feld: keyof typeof ENGLISCH): string => texte?.[ENGLISCH[feld]] ?? ENGLISCH[feld];
  return Object.freeze({
    kopf: satz("kopf"),
    mitName: satz("mitName"),
    ohneName: satz("ohneName"),
    besitzer: satz("besitzer"),
    offenlegung: satz("offenlegung"),
    mailbox: satz("mailbox"),
    ersatz: satz("ersatz"),
  });
}

type Begruessung = ReturnType<typeof begruessungAus>;

function umOwner(vorlage: string): [string, string] {
  const stelle = vorlage.indexOf("{owner}");
  return [vorlage.slice(0, stelle), vorlage.slice(stelle + "{owner}".length)];
}

function kiHinweisRahmen(saetze: Begruessung): { pre: string } {
  return { pre: umOwner(saetze.mitName)[0] };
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
  const [vorOwner, nachOwner] = umOwner(vorlage);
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

export function kiHinweisRahmenFor(language: string): { pre: string } {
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
