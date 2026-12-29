import { addiereZeitanteil } from "./anfrage-zeitanteile.ts";
import { HTTP_TOO_MANY_REQUESTS } from "./http.ts";
import { anbieterMesser } from "./telemetrie.ts";
import { monotonNs } from "./zeitquelle.ts";

const NANOSEKUNDEN_JE_MS = 1_000_000;
const TELNYX_DROSSEL_CODE = "10011";
const BREVO_DROSSEL_CODE = "http_429";
const VORGANG_WIEDERHOLUNG = "wiederholung";
const FRIST_FEHLERNAME = "TimeoutError";

type Anbietername = "telnyx" | "brevo" | "stripe" | "workos";

interface Beschreibung {
  vorgaenge: Readonly<Record<string, string>>;
  istDrosselung: (fehler: unknown) => boolean;
}

interface Messpunkt {
  anbieter: Anbietername | "elevenlabs" | "anthropic" | "openai-kompatibel";
  vorgang: string;
}

interface Messung extends Messpunkt {
  ergebnis: string;
  dauerMs: number;
}

export const ERGEBNIS = Object.freeze({
  OK: "ok",
  FEHLER: "fehler",
  ZEITUEBERSCHREITUNG: "zeitueberschreitung",
  DROSSELUNG: "429",
  KANALGRENZE: "kanalgrenze",
});

const ANBIETER: Readonly<Record<Anbietername, Readonly<Beschreibung>>> = Object.freeze({
  telnyx: Object.freeze({
    vorgaenge: Object.freeze({
      dialCallControl: "anruf-waehlen",
      endCall: "anruf-beenden",
      endCallViaCallControl: "anruf-beenden-callcontrol",
      leitungsstand: "leitung-abfragen",
      texmlStand: "leitung-abfragen-texml",
      redirectCall: "anruf-umleiten",
      sendSms: "sms-senden",
      searchNumbers: "nummern-suchen",
      orderNumber: "nummer-kaufen",
      bestellungenZurReferenz: "bestellungen-nachfragen",
      releaseNumber: "nummer-freigeben",
      preislisteLink: "preisliste-abfragen",
    }),
    istDrosselung: (fehler: unknown) =>
      Reflect.get(Object(fehler), "providerStatus") === HTTP_TOO_MANY_REQUESTS ||
      Reflect.get(Object(fehler), "providerCode") === TELNYX_DROSSEL_CODE,
  }),
  brevo: Object.freeze({
    vorgaenge: Object.freeze({ sendMail: "mail-senden" }),
    istDrosselung: (fehler: unknown) => Reflect.get(Object(fehler), "code") === BREVO_DROSSEL_CODE,
  }),
  stripe: Object.freeze({
    vorgaenge: Object.freeze({
      createCustomer: "kunde-anlegen",
      updateCustomerEmail: "kunde-email-aendern",
      createSubscriptionCheckoutSession: "checkout-abo-anlegen",
      listOpenCheckoutSessions: "checkout-offene-lesen",
      listCompletedCheckoutSessions: "checkout-abgeschlossene-lesen",
      expireCheckoutSession: "checkout-ungueltig-machen",
      retrieveCheckoutSession: "checkout-sitzung-lesen",
      setCheckoutSessionMetadata: "checkout-sitzung-festhalten",
      retrieveSubscriptionDetails: "abo-stand-lesen",
      listCustomerInvoices: "rechnungen-lesen",
      previewNextInvoice: "rechnung-vorschau",
      previewPlanChange: "tarifwechsel-vorschau",
      setSubscriptionCancellation: "abo-kuendigung-aendern",
      releaseSubscriptionSchedule: "zeitplan-loesen",
      createSubscriptionSchedule: "zeitplan-anlegen",
      updateSubscriptionSchedule: "zeitplan-aendern",
      setSubscriptionMetadata: "abo-merkmal-setzen",
      voidInvoice: "rechnung-stornieren",
      createOneTimeInvoice: "einmalrechnung-anlegen",
      addInvoiceItem: "rechnungsposten-anlegen",
      finalizeInvoice: "rechnung-abschliessen",
      payInvoice: "rechnung-bezahlen",
      createSetupIntent: "zahlungsmittel-einrichtung-anlegen",
      retrieveSetupIntent: "zahlungsmittel-einrichtung-lesen",
      setSubscriptionPaymentMethod: "abo-zahlungsmittel-setzen",
      changeSubscriptionPlan: "tarifwechsel",
      retrieveInvoice: "rechnung-lesen",
      retrievePaymentMethodType: "zahlart-lesen",
      retrievePriceAmount: "preis-lesen",
    }),
    istDrosselung: (fehler: unknown) => Reflect.get(Object(fehler), "providerStatus") === HTTP_TOO_MANY_REQUESTS,
  }),
  workos: Object.freeze({
    vorgaenge: Object.freeze({
      exchange: "anmeldung-tauschen",
      userExists: "nutzer-pruefen",
      deleteUser: "nutzer-loeschen",
      createUser: "nutzer-anlegen",
      userByExternalId: "nutzer-nach-kennung-suchen",
      usersByEmail: "nutzer-nach-email-suchen",
      updateUserEmail: "nutzer-email-aendern",
    }),
    istDrosselung: () => false,
  }),
});

function beschreibungVon(anbieter: Anbietername): Readonly<Beschreibung> {
  return ANBIETER[anbieter];
}

function ergebnisVon(anbieter: Anbietername, fehler: unknown) {
  if (Reflect.get(Object(fehler), "name") === FRIST_FEHLERNAME) return ERGEBNIS.ZEITUEBERSCHREITUNG;
  if (beschreibungVon(anbieter).istDrosselung(fehler)) return ERGEBNIS.DROSSELUNG;
  return ERGEBNIS.FEHLER;
}

function schreibeMesswert(aufruf: Messung) {
  try {
    anbieterMesser.messeAnbieter(aufruf);
  } catch {
    console.warn(`[anbieter-messung] Erfassen fehlgeschlagen anbieter=${aufruf.anbieter} vorgang=${aufruf.vorgang}`);
  }
}

function erfasse(aufruf: Messung) {
  addiereZeitanteil("anbieterMs", aufruf.dauerMs);
  schreibeMesswert(aufruf);
}

export function messeWiederholung(anbieter: Anbietername, dauerMs: number): void {
  schreibeMesswert({ anbieter, vorgang: VORGANG_WIEDERHOLUNG, ergebnis: ERGEBNIS.DROSSELUNG, dauerMs });
}

export function beginneMessung(messpunkt: Messpunkt): (ergebnis: string) => void {
  const beginn = monotonNs();
  return (ergebnis) => {
    erfasse({ ...messpunkt, ergebnis, dauerMs: Number(monotonNs() - beginn) / NANOSEKUNDEN_JE_MS });
  };
}

function gemessen<F extends (...argumente: unknown[]) => unknown>(
  { anbieter, vorgang }: { anbieter: Anbietername; vorgang: string },
  objekt: object,
  original: F,
) {
  return async function gemessenerAufruf(...argumente: Parameters<F>) {
    const beende = beginneMessung({ anbieter, vorgang });
    let ergebnis;
    try {
      ergebnis = await Reflect.apply(original, objekt, argumente);
    } catch (fehler) {
      beende(ergebnisVon(anbieter, fehler));
      throw fehler;
    }
    beende(ERGEBNIS.OK);
    return ergebnis;
  };
}

export function umhuelleAnbieter<T extends object>(anbieter: Anbietername, objekt: T): T;
export function umhuelleAnbieter(anbieter: Anbietername, objekt: object): object {
  const ersetzt: Record<string, unknown> = {};
  for (const [methode, vorgang] of Object.entries(beschreibungVon(anbieter).vorgaenge)) {
    if (methode in objekt) ersetzt[methode] = gemessen({ anbieter, vorgang }, objekt, Reflect.get(objekt, methode));
  }
  return Object.assign(objekt, ersetzt);
}
