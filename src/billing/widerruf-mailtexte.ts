import { KONTAKT_ADRESSE } from "../begriffe/kontakt.ts";
import { escapeXml } from "../utils/text.ts";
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
  html?: string;
}

interface Knopf {
  beschriftung: string;
  ziel: string;
}

type Zeile = string | Knopf;

const KNOPF_STIL =
  "display:inline-block;margin-top:8px;padding:12px 20px;border-radius:6px;background:#111111;color:#ffffff;text-decoration:none";

export interface VertragsLage {
  tenantId: string;
  planSlug: string | null;
  subscriptionId: string | null;
  zustand: string | null;
}

const ERSTATTUNG_TAGE = 14;
const RUECKGAENGIG_SEITE = "https://sundartha.com/widerruf/rueckgaengig";

const rueckgaengigLink = ({ id, rueckgaengigSchluessel }: Widerruf): string =>
  `${RUECKGAENGIG_SEITE}#schluessel=${id}.${rueckgaengigSchluessel}`;

const absaetze = (...bloecke: string[][]): string => bloecke.map((zeilen) => zeilen.join("\n")).join("\n\n");

const alsText = (zeile: Zeile): string => (typeof zeile === "string" ? zeile : zeile.ziel);

const alsHtml = (zeile: Zeile): string =>
  typeof zeile === "string"
    ? escapeXml(zeile)
    : `<a href="${escapeXml(zeile.ziel)}" style="${KNOPF_STIL}">${escapeXml(zeile.beschriftung)}</a>`;

function textUndHtml(sprache: Widerruf["sprache"], bloecke: Zeile[][]): Pick<MailInhalt, "text" | "html"> {
  const inhalt = bloecke.map((zeilen) => `<p>${zeilen.map(alsHtml).join("<br>")}</p>`).join("");
  return {
    text: absaetze(...bloecke.map((zeilen) => zeilen.map(alsText))),
    html: `<html lang="${sprache}"><body style="font-family:sans-serif;line-height:1.5">${inhalt}</body></html>`,
  };
}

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
    ...textUndHtml("de", [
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
      [
        "Du hast das nicht abgeschickt? Dann mach den Widerruf hier rückgängig.",
        { beschriftung: "Widerruf rückgängig machen", ziel: rueckgaengigLink(widerruf) },
      ],
      [`Hast du eine Frage dazu? Dann schreib uns an ${KONTAKT_ADRESSE}.`],
      ["Viele Grüße", "Sundartha, Anbieter des Telefon-Assistenten Hermes", `Anbieterangaben: ${impressumUrl}`],
    ]),
  };
}

function bestaetigungEnglisch(widerruf: Widerruf, impressumUrl: string): MailInhalt {
  const { name, vertrag, email } = widerruf;
  return {
    subject: "We received your withdrawal",
    ...textUndHtml("en", [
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
      [
        "You did not send this? Then undo the withdrawal here.",
        { beschriftung: "Undo withdrawal", ziel: rueckgaengigLink(widerruf) },
      ],
      [`Do you have a question about it? Write to us at ${KONTAKT_ADRESSE}.`],
      ["Kind regards", "Sundartha, provider of the phone assistant Hermes", `Provider information: ${impressumUrl}`],
    ]),
  };
}

export function bestaetigungsMail(widerruf: Widerruf, publicUrl: string): MailInhalt {
  const impressumUrl = `${publicUrl}/impressum`;
  return widerruf.sprache === "en"
    ? bestaetigungEnglisch(widerruf, impressumUrl)
    : bestaetigungDeutsch(widerruf, impressumUrl);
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
