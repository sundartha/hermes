export interface StatuszeilenTexte {
  zustand: {
    aktiv: string;
    aktivBis: (datum: string) => string;
    zahlungOffen: string;
    beendet: string;
    ohneAbo: string;
    unbekannt: string;
  };
  naechster: {
    aktiv: string;
    aktivGekuendigt: string;
    zahlungOffen: string;
    beendet: string;
    ohneAbo: string;
    unbekannt: string;
  };
  nummer: (e164: string) => string;
  nummerWirdEingerichtet: string;
  keineNummer: string;
  gespraechszeit: (prozent: number) => string;
  keineMinuten: string;
  naechsterSchritt: (text: string) => string;
  kontakt: (adresse: string) => string;
}

const EN: StatuszeilenTexte = {
  zustand: {
    aktiv: "Active",
    aktivBis: (datum) => `Active until ${datum}`,
    zahlungOffen: "Payment due",
    beendet: "Ended",
    ohneAbo: "No plan",
    unbekannt: "Status being checked",
  },
  naechster: {
    aktiv: "manage plan, card and invoices under “Your subscription”",
    aktivGekuendigt: "you can withdraw the cancellation under “Your subscription”",
    zahlungOffen: "pay the open invoice under “Your subscription”",
    beendet: "see the plans on the Hermes website",
    ohneAbo: "see the plans on the Hermes website",
    unbekannt: "reload this page in a few minutes",
  },
  nummer: (e164) => `Number ${e164}`,
  nummerWirdEingerichtet: "Number being set up",
  keineNummer: "No number",
  gespraechszeit: (prozent) => `${String(prozent)}% of talk time left`,
  keineMinuten: "No minutes",
  naechsterSchritt: (text) => `Next: ${text}`,
  kontakt: (adresse) => `Contact: ${adresse}`,
};

const DE: StatuszeilenTexte = {
  zustand: {
    aktiv: "Aktiv",
    aktivBis: (datum) => `Aktiv bis ${datum}`,
    zahlungOffen: "Zahlung offen",
    beendet: "Beendet",
    ohneAbo: "Kein Tarif",
    unbekannt: "Zustand wird geprüft",
  },
  naechster: {
    aktiv: "Tarif, Karte und Rechnungen unter „Dein Abo“ verwalten",
    aktivGekuendigt: "Kündigung unter „Dein Abo“ zurücknehmen",
    zahlungOffen: "offene Rechnung unter „Dein Abo“ bezahlen",
    beendet: "die Tarife auf der Hermes-Website ansehen",
    ohneAbo: "die Tarife auf der Hermes-Website ansehen",
    unbekannt: "diese Seite in einigen Minuten neu laden",
  },
  nummer: (e164) => `Nummer ${e164}`,
  nummerWirdEingerichtet: "Nummer wird eingerichtet",
  keineNummer: "Keine Nummer",
  gespraechszeit: (prozent) => `${String(prozent)} % der Gesprächszeit übrig`,
  keineMinuten: "Keine Minuten",
  naechsterSchritt: (text) => `Nächster Schritt: ${text}`,
  kontakt: (adresse) => `Kontakt: ${adresse}`,
};

export const STATUSZEILE_TEXTE: Readonly<Record<"en" | "de", StatuszeilenTexte>> = Object.freeze({ en: EN, de: DE });
