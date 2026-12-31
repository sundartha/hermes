import assert from "node:assert/strict";
import { test } from "node:test";

import { hatLaufendesAbo, statuszeileAusKopie } from "../../src/billing/eingang.ts";

const NUMMER = "+4930123456";
const PERIODENENDE = Date.UTC(2027, 1, 28) / 1000;
const KUENDIGUNG_ZUM = Date.UTC(2027, 0, 31) / 1000;

const MIT_NUMMER = { number: NUMMER, numberStatus: "active" };
const OHNE_NUMMER = { number: null, numberStatus: "none" };
const NUMMER_FREIGEGEBEN = { number: null, numberStatus: "released" };
const NOCH_112_VON_120 = { includedMinutes: 120, remainingMinutes: 112 };
const ALLES_VERBRAUCHT = { includedMinutes: 120, remainingMinutes: 0 };
const OHNE_MINUTEN = { includedMinutes: 0, remainingMinutes: 0 };

const abo = (zustand, felder = {}) => ({ subscriptionId: "sub_statuszeile", zustand, cancelAtPeriodEnd: false, endetAm: null, currentPeriodEnd: PERIODENENDE, ...felder });

const LAGEN = [
  {
    fall: "aktiv mit 112 von 120 Minuten",
    konto: "active",
    abo: abo("aktiv"),
    agent: MIT_NUMMER,
    quota: NOCH_112_VON_120,
    en: "Active · Number +4930123456 · 93% of talk time left · Next: manage plan, card and invoices under “Your subscription” · Contact: kontakt@sundartha.com",
    de: "Aktiv · Nummer +4930123456 · 93 % der Gesprächszeit übrig · Nächster Schritt: Tarif, Karte und Rechnungen unter „Dein Abo“ verwalten · Kontakt: kontakt@sundartha.com",
  },
  {
    fall: "aktiv, alle Minuten verbraucht",
    konto: "active",
    abo: abo("aktiv"),
    agent: MIT_NUMMER,
    quota: ALLES_VERBRAUCHT,
    en: "Active · Number +4930123456 · 0% of talk time left · Next: manage plan, card and invoices under “Your subscription” · Contact: kontakt@sundartha.com",
    de: "Aktiv · Nummer +4930123456 · 0 % der Gesprächszeit übrig · Nächster Schritt: Tarif, Karte und Rechnungen unter „Dein Abo“ verwalten · Kontakt: kontakt@sundartha.com",
  },
  {
    fall: "aktiv, zum 31.01.2027 gekündigt",
    konto: "active",
    abo: abo("aktiv", { cancelAtPeriodEnd: true, endetAm: KUENDIGUNG_ZUM }),
    agent: MIT_NUMMER,
    quota: NOCH_112_VON_120,
    en: "Active until 2027-01-31 · Number +4930123456 · 93% of talk time left · Next: you can withdraw the cancellation under “Your subscription” · Contact: kontakt@sundartha.com",
    de: "Aktiv bis 2027-01-31 · Nummer +4930123456 · 93 % der Gesprächszeit übrig · Nächster Schritt: Kündigung unter „Dein Abo“ zurücknehmen · Kontakt: kontakt@sundartha.com",
  },
  {
    fall: "Zahlung offen",
    konto: "active",
    abo: abo("zahlung_offen"),
    agent: MIT_NUMMER,
    quota: NOCH_112_VON_120,
    en: "Payment due · Number +4930123456 · 93% of talk time left · Next: pay the open invoice under “Your subscription” · Contact: kontakt@sundartha.com",
    de: "Zahlung offen · Nummer +4930123456 · 93 % der Gesprächszeit übrig · Nächster Schritt: offene Rechnung unter „Dein Abo“ bezahlen · Kontakt: kontakt@sundartha.com",
  },
  {
    fall: "Zahlung offen, Konto gesperrt",
    konto: "suspended",
    abo: abo("zahlung_offen"),
    agent: MIT_NUMMER,
    quota: NOCH_112_VON_120,
    en: "Payment due · Number +4930123456 · 93% of talk time left · Next: pay the open invoice under “Your subscription” · Contact: kontakt@sundartha.com",
    de: "Zahlung offen · Nummer +4930123456 · 93 % der Gesprächszeit übrig · Nächster Schritt: offene Rechnung unter „Dein Abo“ bezahlen · Kontakt: kontakt@sundartha.com",
  },
  {
    fall: "beendet, Nummer freigegeben, Minuten noch in der Kopie",
    konto: "active",
    abo: abo("beendet"),
    agent: NUMMER_FREIGEGEBEN,
    quota: NOCH_112_VON_120,
    en: "Ended · No number · No minutes · Next: see the plans on the Hermes website · Contact: kontakt@sundartha.com",
    de: "Beendet · Keine Nummer · Keine Minuten · Nächster Schritt: die Tarife auf der Hermes-Website ansehen · Kontakt: kontakt@sundartha.com",
  },
  {
    fall: "beendet, Nummer noch nicht freigegeben",
    konto: "active",
    abo: abo("beendet"),
    agent: MIT_NUMMER,
    quota: NOCH_112_VON_120,
    en: "Ended · Number +4930123456 · No minutes · Next: see the plans on the Hermes website · Contact: kontakt@sundartha.com",
    de: "Beendet · Nummer +4930123456 · Keine Minuten · Nächster Schritt: die Tarife auf der Hermes-Website ansehen · Kontakt: kontakt@sundartha.com",
  },
  {
    fall: "beendet, Konto gesperrt",
    konto: "suspended",
    abo: abo("beendet"),
    agent: NUMMER_FREIGEGEBEN,
    quota: OHNE_MINUTEN,
    en: "Ended · No number · No minutes · Next: see the plans on the Hermes website · Contact: kontakt@sundartha.com",
    de: "Beendet · Keine Nummer · Keine Minuten · Nächster Schritt: die Tarife auf der Hermes-Website ansehen · Kontakt: kontakt@sundartha.com",
  },
  {
    fall: "ohne Abo",
    konto: "active",
    abo: { zustand: "ohne_abo" },
    agent: OHNE_NUMMER,
    quota: OHNE_MINUTEN,
    en: "No plan · No number · No minutes · Next: see the plans on the Hermes website · Contact: kontakt@sundartha.com",
    de: "Kein Tarif · Keine Nummer · Keine Minuten · Nächster Schritt: die Tarife auf der Hermes-Website ansehen · Kontakt: kontakt@sundartha.com",
  },
  {
    fall: "angemeldet oder Kasse geöffnet, nie bezahlt, Konto gesperrt",
    konto: "suspended",
    abo: { zustand: null },
    agent: OHNE_NUMMER,
    quota: OHNE_MINUTEN,
    en: "No plan · No number · No minutes · Next: see the plans on the Hermes website · Contact: kontakt@sundartha.com",
    de: "Kein Tarif · Keine Nummer · Keine Minuten · Nächster Schritt: die Tarife auf der Hermes-Website ansehen · Kontakt: kontakt@sundartha.com",
  },
  {
    fall: "vom Betreiber freigeschaltet, Zustand unbekannt",
    konto: "active",
    abo: { zustand: null },
    agent: OHNE_NUMMER,
    quota: OHNE_MINUTEN,
    en: "Status being checked · No number · No minutes · Next: reload this page in a few minutes · Contact: kontakt@sundartha.com",
    de: "Zustand wird geprüft · Keine Nummer · Keine Minuten · Nächster Schritt: diese Seite in einigen Minuten neu laden · Kontakt: kontakt@sundartha.com",
  },
  {
    fall: "gerade gekauft, Abo noch nicht abgeglichen, Konto gesperrt",
    konto: "suspended",
    abo: { subscriptionId: "sub_statuszeile", zustand: null },
    agent: OHNE_NUMMER,
    quota: OHNE_MINUTEN,
    en: "Status being checked · No number · No minutes · Next: reload this page in a few minutes · Contact: kontakt@sundartha.com",
    de: "Zustand wird geprüft · Keine Nummer · Keine Minuten · Nächster Schritt: diese Seite in einigen Minuten neu laden · Kontakt: kontakt@sundartha.com",
  },
];

for (const { fall, konto, abo: kopie, agent, quota, en, de } of LAGEN) {
  test(`Statuszeile, ${fall}: der Kunde liest auf Englisch und Deutsch, wie es steht und was er als Nächstes tun kann`, () => {
    const zeile = (sprache) => statuszeileAusKopie({ sprache, aboLesung: { abo: kopie, felder: { status: konto } }, agent, quota });

    assert.deepEqual({ en: zeile("en"), de: zeile("de") }, { en, de });
  });
}

const LAUFENDES_ABO = [
  { fall: "aktiv", kopie: { zustand: "aktiv", subscriptionId: "sub_1" }, laeuft: true },
  { fall: "Zahlung offen", kopie: { zustand: "zahlung_offen", subscriptionId: "sub_1" }, laeuft: true },
  { fall: "gerade gekauft, noch nicht abgeglichen", kopie: { zustand: null, subscriptionId: "sub_1" }, laeuft: true },
  { fall: "beendet", kopie: { zustand: "beendet", subscriptionId: "sub_1" }, laeuft: false },
  { fall: "ohne Abo", kopie: { zustand: "ohne_abo" }, laeuft: false },
  { fall: "nie gekauft", kopie: { zustand: null }, laeuft: false },
];

for (const { fall, kopie, laeuft } of LAUFENDES_ABO) {
  test(`Kann der Kunde ein Abo verwalten, ${fall}? ${laeuft ? "Ja" : "Nein"}`, () => {
    assert.equal(hatLaufendesAbo(kopie), laeuft);
  });
}
