import { KONTAKT_ADRESSE } from "../begriffe/kontakt.ts";
import { MS_PER_DAY } from "../utils/timer.ts";
import { datumFormat } from "./cancellation-mail.ts";
import type { Widerruf } from "./widerruf-erklaerung.ts";

export function eingangsZeit({ eingegangenAt, sprache }: Pick<Widerruf, "eingegangenAt" | "sprache">): string {
  const zeit = datumFormat(sprache, true).format(eingegangenAt);
  return sprache === "en" ? `${zeit} (German time)` : `${zeit} Uhr (deutsche Zeit)`;
}

interface MailInhalt {
  subject: string;
  text: string;
}

export interface VertragsLage {
  tenantId: string;
  planSlug: string | null;
  subscriptionId: string | null;
  zustand: string | null;
}

const ERSTATTUNG_TAGE = 14;

const absaetze = (...bloecke: string[][]): string => bloecke.map((zeilen) => zeilen.join("\n")).join("\n\n");

function erstattungsDatum(eingegangenAt: Date): string {
  const datum = datumFormat("de", false);
  const tagZuerst = datum.format(eingegangenAt);
  const mittagAmEingangstag = Date.parse(`${tagZuerst.split(".").reverse().join("-")}T12:00:00Z`);
  return datum.format(mittagAmEingangstag + ERSTATTUNG_TAGE * MS_PER_DAY);
}

function bestaetigungDeutsch(widerruf: Widerruf, impressumUrl: string): MailInhalt {
  const { name, vertrag, email } = widerruf;
  return {
    subject: "Eingangsbestätigung deines Widerrufs",
    text: absaetze(
      ["Hallo,"],
      ["wir haben deinen Widerruf erhalten."],
      [`Eingegangen am ${eingangsZeit(widerruf)}`],
      [
        "Inhalt deiner Erklärung:",
        "Hiermit widerrufe ich den folgenden Vertrag mit der Sundartha UG (haftungsbeschränkt).",
        `Name: ${name}`,
        `Vertrag: ${vertrag}`,
        `E-Mail-Adresse: ${email}`,
      ],
      ["Steht dir eine Rückzahlung zu, bekommst du sie spätestens 14 Tage nach diesem Eingang."],
      [`Hast du diesen Widerruf nicht abgeschickt oder eine Frage dazu? Dann schreib uns an ${KONTAKT_ADRESSE}.`],
      ["Viele Grüße", "Sundartha, Anbieter des Telefon-Assistenten Hermes", `Anbieterangaben: ${impressumUrl}`],
    ),
  };
}

function bestaetigungEnglisch(widerruf: Widerruf, impressumUrl: string): MailInhalt {
  const { name, vertrag, email } = widerruf;
  return {
    subject: "We received your withdrawal",
    text: absaetze(
      ["Hello,"],
      ["we have received your withdrawal."],
      [`Received on ${eingangsZeit(widerruf)}`],
      [
        "Content of your statement:",
        "I hereby withdraw from the following contract with Sundartha UG (haftungsbeschränkt).",
        `Name: ${name}`,
        `Contract: ${vertrag}`,
        `Email address: ${email}`,
      ],
      ["If you are due a refund, you will get it no later than 14 days after we received your withdrawal."],
      [`You did not send this withdrawal, or you have a question about it? Write to us at ${KONTAKT_ADRESSE}.`],
      ["Kind regards", "Sundartha, provider of the phone assistant Hermes", `Provider information: ${impressumUrl}`],
    ),
  };
}

export function bestaetigungsMail(widerruf: Widerruf, publicUrl: string): MailInhalt {
  const impressumUrl = `${publicUrl}/impressum`;
  return widerruf.sprache === "en"
    ? bestaetigungEnglisch(widerruf, impressumUrl)
    : bestaetigungDeutsch(widerruf, impressumUrl);
}

const kontoZeilen = (lage: VertragsLage | null): string[] =>
  lage
    ? [
        `Konto zu dieser E-Mail-Adresse: ${lage.tenantId}`,
        `Tarif: ${lage.planSlug ?? "keiner"}, Zustand: ${lage.zustand ?? "unbekannt"}`,
        `Stripe-Abo: ${lage.subscriptionId ?? "keines"}`,
      ]
    : ["Zu dieser E-Mail-Adresse gibt es kein eindeutiges Konto. Bitte beim Absender nachfragen."];

export function meldungAnUns(
  widerruf: Widerruf,
  { lage, bestaetigt }: { lage: VertragsLage | null; bestaetigt: boolean },
): MailInhalt {
  const { id, eingegangenAt, name, vertrag, email } = widerruf;
  const erstattenBis = erstattungsDatum(eingegangenAt);
  return {
    subject: `Widerruf ${id} eingegangen, zu erledigen bis ${erstattenBis}`,
    text: absaetze(
      [
        `Eingegangen am ${eingangsZeit({ eingegangenAt, sprache: "de" })}`,
        `Name: ${name}`,
        `Vertrag: ${vertrag}`,
        `E-Mail-Adresse: ${email}`,
      ],
      kontoZeilen(lage),
      [
        bestaetigt
          ? "Die Eingangsbestätigung ist verschickt."
          : "Die Eingangsbestätigung ging noch nicht raus. Hermes versucht es bis 14 Tage nach Eingang weiter, bitte notfalls von Hand bestätigen.",
      ],
      [
        "Zu tun:",
        "1. Prüfen, ob die Angaben zum Konto passen. Das Formular ist öffentlich, die Angaben sind nicht geprüft.",
        "2. Prüfen, ob der Widerruf rechtzeitig kam.",
        "3. Das Abo in Stripe sofort beenden, nicht erst zum Ende des Zeitraums.",
        `4. Bis ${erstattenBis} über dasselbe Zahlungsmittel erstatten. Hat der Kunde Hermes schon genutzt, darf der anteilige Betrag abgezogen werden.`,
      ],
    ),
  };
}
