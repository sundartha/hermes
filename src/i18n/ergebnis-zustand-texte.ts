import { FAILURE_REASON_TEXTS, FEHLSCHLAG_ANFANG, makeFailureSentence } from "./failure-reason-texts.ts";
import { localeFor } from "./locales.ts";
import { sprachangabeOf, spracheVon } from "./sprache.ts";

type Sprache = "de" | "en" | "fr";

const GRUND_SAETZE: Readonly<Record<Sprache, ReadonlyMap<string, string>>> = Object.freeze({
  de: new Map([
    ["menu-only", "Nicht erledigt: Erreicht wurde nur eine Menü-Ansage, keine Person."],
    ["mailbox", "Nicht erledigt: Erreicht wurde nur eine Mailbox, keine Person."],
    ["declined", "Nicht erledigt: Die Gegenseite hat abgelehnt."],
    ["content-guardrail", "Nicht erledigt: Der Anruf wurde von der Inhaltsprüfung des Sprachdienstes beendet."],
    ["provider-error", "Nicht erledigt: Der Sprachdienst hat den Anruf wegen eines Fehlers beendet."],
  ]),
  fr: new Map([
    ["menu-only", "Non effectué : seul un menu vocal a été atteint, aucune personne."],
    ["mailbox", "Non effectué : seule une messagerie vocale a été atteinte, aucune personne."],
    ["declined", "Non effectué : votre interlocuteur a refusé."],
    ["content-guardrail", "Non effectué : l'appel a été interrompu par le contrôle de contenu du service vocal."],
    ["provider-error", "Non effectué : le service vocal a interrompu l'appel à cause d'une erreur."],
  ]),
  en: new Map([
    ["menu-only", "Not done: only an automated menu was reached, no person."],
    ["mailbox", "Not done: only a voicemail box was reached, no person."],
    ["declined", "Not done: the other side declined."],
    ["content-guardrail", "Not done: the call was ended by the voice service's content check."],
    ["provider-error", "Not done: the voice service ended the call because of an error."],
  ]),
});

export function ergebnisGrundSatz(sprache: Sprache, grund: string | null): string | null {
  return GRUND_SAETZE[sprache].get(String(grund)) ?? null;
}

interface TerminTexte {
  datumsForm: string;
  gegenseite: string;
  fehlt: string;
  offen: string;
  bestaetigt: (wer: string, datum: string, uhrzeit: string) => string;
}

const TERMIN_TEXTE: Readonly<Record<Sprache, TerminTexte>> = Object.freeze({
  de: {
    datumsForm: "$3.$2.$1",
    gegenseite: "der Gegenseite",
    fehlt: "nicht genannt",
    offen: "Zum Termin wurde nichts bestätigt. Nächster Schritt: den Stand direkt bei der Gegenseite klären.",
    bestaetigt: (wer, datum, uhrzeit) => `Bestätigt von ${wer}. Datum des Termins: ${datum}. Uhrzeit: ${uhrzeit}.`,
  },
  fr: {
    datumsForm: "$3/$2/$1",
    gegenseite: "votre interlocuteur",
    fehlt: "non précisée",
    offen:
      "Rien n'a été confirmé pour le rendez-vous. Prochaine étape : vérifier la situation directement auprès de votre interlocuteur.",
    bestaetigt: (wer, datum, uhrzeit) => `Confirmé par ${wer}. Date du rendez-vous : ${datum}. Heure : ${uhrzeit}.`,
  },
  en: {
    datumsForm: "$1-$2-$3",
    gegenseite: "the other side",
    fehlt: "not stated",
    offen: "Nothing was confirmed about the appointment. Next step: check the status directly with the other side.",
    bestaetigt: (wer, datum, uhrzeit) => `Confirmed by ${wer}. Appointment date: ${datum}. Time: ${uhrzeit}.`,
  },
});

const DATUM_TEILE = /(\d+)-(\d+)-(\d+)/;
const UHRZEIT_LAENGE = 5;

export function terminSatz(
  sprache: Sprache,
  lage: { bestaetigt: boolean; at: string | null; confirmedBy: string | null } | null,
): string | null {
  if (!lage) return null;
  const texte = TERMIN_TEXTE[sprache];
  if (!lage.bestaetigt) return texte.offen;
  const [tag, uhrzeit] = lage.at?.split("T") ?? [];
  return texte.bestaetigt(
    lage.confirmedBy ?? texte.gegenseite,
    tag?.replace(DATUM_TEILE, texte.datumsForm) ?? texte.fehlt,
    uhrzeit?.slice(0, UHRZEIT_LAENGE) ?? texte.fehlt,
  );
}

export type FremdTexte = Readonly<Record<string, string>>;

const FEHLSCHLAG_GRUENDE = FAILURE_REASON_TEXTS.en;
const TERMIN_BESTAETIGT_VORLAGE = "Confirmed by {who}. Appointment date: {date}. Time: {time}.";

export const ERGEBNIS_BESTAND = Object.freeze({
  name: "ergebnis",
  schluessel: Object.freeze([
    ...GRUND_SAETZE.en.values(),
    TERMIN_TEXTE.en.offen,
    TERMIN_TEXTE.en.gegenseite,
    TERMIN_TEXTE.en.fehlt,
    TERMIN_BESTAETIGT_VORLAGE,
    FEHLSCHLAG_ANFANG,
    FEHLSCHLAG_GRUENDE.reasonLabel,
    ...Object.values(FEHLSCHLAG_GRUENDE.phrases),
  ]),
});

const einsetzen = (vorlage: string, werte: Record<string, string>): string =>
  vorlage.replace(/\{(\w+)\}/g, (treffer, name: string) => werte[name] ?? treffer);

export function grundSatzAusTexten(texte: FremdTexte, grund: string | null): string | null {
  const original = GRUND_SAETZE.en.get(String(grund));
  return original === undefined ? null : (texte[original] ?? null);
}

function datumInSprache(tag: string, sprache: string): string {
  const [jahr, monat, tagImMonat] = tag.split("-").map(Number);
  if (!jahr || !monat || !tagImMonat) return tag;
  try {
    return new Intl.DateTimeFormat(sprache, { dateStyle: "medium" }).format(new Date(jahr, monat - 1, tagImMonat));
  } catch {
    return tag;
  }
}

interface TerminLage {
  bestaetigt: boolean;
  at: string | null;
  confirmedBy: string | null;
}

function bestaetigterTermin(texte: FremdTexte, sprache: string, lage: TerminLage): string | null {
  const vorlage = texte[TERMIN_BESTAETIGT_VORLAGE];
  const gegenseite = texte[TERMIN_TEXTE.en.gegenseite];
  const fehlt = texte[TERMIN_TEXTE.en.fehlt];
  if (vorlage === undefined || gegenseite === undefined || fehlt === undefined) return null;
  const [tag, uhrzeit] = lage.at?.split("T") ?? [];
  return einsetzen(vorlage, {
    who: lage.confirmedBy ?? gegenseite,
    date: tag ? datumInSprache(tag, sprache) : fehlt,
    time: uhrzeit?.slice(0, UHRZEIT_LAENGE) ?? fehlt,
  });
}

export function terminSatzAusTexten(texte: FremdTexte, sprache: string, lage: TerminLage | null): string | null {
  if (!lage) return null;
  return lage.bestaetigt ? bestaetigterTermin(texte, sprache, lage) : (texte[TERMIN_TEXTE.en.offen] ?? null);
}

export function fehlschlagSatzAusTexten(texte: FremdTexte, failureReason: string | null | undefined): string | null {
  const anfang = texte[FEHLSCHLAG_ANFANG];
  if (!failureReason || anfang === undefined) return null;
  const phrase = makeFailureSentence(FEHLSCHLAG_GRUENDE)(failureReason);
  const grund = phrase ? texte[phrase] : undefined;
  const marke = texte[FEHLSCHLAG_GRUENDE.reasonLabel];
  return grund !== undefined && marke !== undefined ? `${anfang} ${marke} ${grund}` : anfang;
}

export type Anrufsprache = { eigen: true; sprache: Sprache } | { eigen: false; code: string };

export function anrufsprache(call: { language?: string | undefined }): Anrufsprache {
  const { language } = call;
  const angabe = sprachangabeOf(language);
  if (!angabe.ok) return { eigen: true, sprache: localeFor(language).language };
  const haupt = spracheVon(angabe.wert);
  const paket = localeFor(haupt);
  return paket.language === haupt ? { eigen: true, sprache: paket.language } : { eigen: false, code: angabe.wert };
}
