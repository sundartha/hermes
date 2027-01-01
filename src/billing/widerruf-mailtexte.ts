import type { KundenAbo } from "../begriffe/eingang.ts";
import { MS_PER_DAY } from "../utils/eingang.ts";
import { datumFormat } from "./mail-hilfen.ts";
import { absatz, gestalteKundenmail, type Mailtext } from "./kundenmail-gestaltung.ts";
import type { Widerruf } from "./widerruf-erklaerung.ts";

export function eingangsZeit({ eingegangenAt, sprache }: Pick<Widerruf, "eingegangenAt" | "sprache">): string {
  const zeit = datumFormat(sprache, true).format(eingegangenAt);
  return sprache === "en" ? `${zeit} (German time)` : `${zeit} Uhr (deutsche Zeit)`;
}

interface MailInhalt {
  subject: string;
  text: string;
}

export interface VertragsLage extends Pick<KundenAbo, "planSlug" | "subscriptionId" | "zustand"> {
  tenantId: string;
}

const ERSTATTUNG_TAGE = 14;
const RUECKGAENGIG_SEITE = "https://sundartha.com/widerruf/rueckgaengig";

const rueckgaengigLink = ({ id, rueckgaengigSchluessel }: Widerruf): string =>
  `${RUECKGAENGIG_SEITE}#schluessel=${id}.${rueckgaengigSchluessel}`;

const absaetze = (...bloecke: string[][]): string => bloecke.map((zeilen) => zeilen.join("\n")).join("\n\n");

function erstattungsDatum(eingegangenAt: Date): string {
  const datum = datumFormat("de", false);
  const tagZuerst = datum.format(eingegangenAt);
  const mittagAmEingangstag = Date.parse(`${tagZuerst.split(".").reverse().join("-")}T12:00:00Z`);
  return datum.format(mittagAmEingangstag + ERSTATTUNG_TAGE * MS_PER_DAY);
}

const WORTE = {
  de: {
    betreff: "Eingangsbestätigung deines Widerrufs",
    vorschau: "Wir haben deinen Widerruf erhalten.",
    titel: "Dein Widerruf ist\u00a0da.",
    anrede: "Hallo,",
    einleitung: "wir haben deinen Widerruf erhalten.",
    zeilen: ["Eingegangen", "Name", "Vertrag", "E-Mail-Adresse"],
    erklaerung: "Deine Erklärung: „Hiermit widerrufe ich den folgenden Vertrag mit der Sundartha UG (haftungsbeschränkt).“",
    rueckzahlung: `Steht dir eine Rückzahlung zu, bekommst du sie spätestens ${String(ERSTATTUNG_TAGE)} Tage nach diesem Eingang.`,
    hinweis: "Du hast das nicht abgeschickt? Dann mach den Widerruf hier rückgängig.",
    knopf: "Widerruf rückgängig machen",
  },
  en: {
    betreff: "We received your withdrawal",
    vorschau: "We have received your withdrawal.",
    titel: "We got your withdrawal.",
    anrede: "Hello,",
    einleitung: "we have received your withdrawal.",
    zeilen: ["Received", "Name", "Contract", "Email address"],
    erklaerung: "Your statement: “I hereby withdraw from the following contract with Sundartha UG (haftungsbeschränkt).”",
    rueckzahlung: `If you are due a refund, you will get it no later than ${String(ERSTATTUNG_TAGE)} days after we received your withdrawal.`,
    hinweis: "You did not send this? Then undo the withdrawal here.",
    knopf: "Undo withdrawal",
  },
} as const;

export function bestaetigungsMail(widerruf: Widerruf): Mailtext {
  const { sprache, name, vertrag, email } = widerruf;
  const worte = WORTE[sprache];
  const [eingegangen, nameZeile, vertragZeile, emailZeile] = worte.zeilen;
  return gestalteKundenmail({
    sprache,
    betreff: worte.betreff,
    vorschau: worte.vorschau,
    titel: worte.titel,
    bueste: "marcus",
    inhalt: [
      absatz(worte.anrede),
      absatz(worte.einleitung),
      {
        art: "daten",
        zeilen: [
          [eingegangen, eingangsZeit(widerruf)],
          [nameZeile, name],
          [vertragZeile, vertrag],
          [emailZeile, email],
        ],
      },
      absatz(worte.erklaerung),
      absatz(worte.rueckzahlung),
      absatz(worte.hinweis),
      { art: "knopf", text: worte.knopf, ziel: rueckgaengigLink(widerruf) },
    ],
  });
}

const KEIN_KONTO = "Zu dieser E-Mail-Adresse gibt es kein eindeutiges Konto.";

const angabenZeilen = ({ eingegangenAt, name, vertrag, email }: Widerruf): string[] => [
  `Eingegangen am ${eingangsZeit({ eingegangenAt, sprache: "de" })}`,
  `Name: ${name}`,
  `Vertrag: ${vertrag}`,
  `E-Mail-Adresse: ${email}`,
];

const kontoZeilen = (lage: VertragsLage | null, ohneKonto: string): string[] =>
  lage
    ? [
        `Konto zu dieser E-Mail-Adresse: ${lage.tenantId}`,
        `Tarif: ${lage.planSlug ?? "keiner"}, Zustand: ${lage.zustand ?? "unbekannt"}`,
        `Stripe-Abo: ${lage.subscriptionId ?? "keines"}`,
      ]
    : [ohneKonto];

export function meldungAnUns(
  widerruf: Widerruf,
  { lage, bestaetigt }: { lage: VertragsLage | null; bestaetigt: boolean },
): MailInhalt {
  const { id, eingegangenAt } = widerruf;
  const erstattenBis = erstattungsDatum(eingegangenAt);
  return {
    subject: `Widerruf ${id} eingegangen, zu erledigen bis ${erstattenBis}`,
    text: absaetze(
      angabenZeilen(widerruf),
      kontoZeilen(lage, `${KEIN_KONTO} Bitte beim Absender nachfragen.`),
      [
        bestaetigt
          ? "Die Eingangsbestätigung ist verschickt."
          : "Die Eingangsbestätigung ging noch nicht raus. Hermes versucht es bis 14 Tage nach Eingang weiter, bitte notfalls von Hand bestätigen.",
      ],
      [
        "Zu tun:",
        "1. Prüfen, ob zu diesem Widerruf schon eine Mail „rückgängig gemacht“ da ist.",
        "2. Prüfen, ob die Angaben zum Konto passen. Das Formular ist öffentlich, die Angaben sind nicht geprüft.",
        "3. Prüfen, ob der Widerruf rechtzeitig kam.",
        "4. Das Abo in Stripe sofort beenden, nicht erst zum Ende des Zeitraums.",
        `5. Bis ${erstattenBis} über dasselbe Zahlungsmittel erstatten. Hat der Kunde Hermes schon genutzt, darf der anteilige Betrag abgezogen werden.`,
      ],
    ),
  };
}

export function rueckgaengigMeldung(widerruf: Widerruf, lage: VertragsLage | null): MailInhalt {
  const { id } = widerruf;
  return {
    subject: `Widerruf ${id} rückgängig gemacht, Abo nicht beenden, nichts erstatten`,
    text: absaetze(
      angabenZeilen(widerruf),
      kontoZeilen(lage, KEIN_KONTO),
      [`Das gilt nur für Widerruf ${id}. Andere Widerrufe derselben Adresse bleiben bestehen.`],
    ),
  };
}
