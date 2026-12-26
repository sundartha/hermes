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
  minuten: (anzahl: number) => string;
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
    beendet: "choose a new plan under “Your subscription”",
    ohneAbo: "choose a plan under “Your subscription”",
    unbekannt: "reload this page in a few minutes",
  },
  nummer: (e164) => `Number ${e164}`,
  nummerWirdEingerichtet: "Number being set up",
  keineNummer: "No number",
  minuten: (anzahl) => `${String(anzahl)} minutes left`,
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
    beendet: "unter „Dein Abo“ einen neuen Tarif wählen",
    ohneAbo: "unter „Dein Abo“ einen Tarif wählen",
    unbekannt: "diese Seite in einigen Minuten neu laden",
  },
  nummer: (e164) => `Nummer ${e164}`,
  nummerWirdEingerichtet: "Nummer wird eingerichtet",
  keineNummer: "Keine Nummer",
  minuten: (anzahl) => `${String(anzahl)} Minuten übrig`,
  keineMinuten: "Keine Minuten",
  naechsterSchritt: (text) => `Nächster Schritt: ${text}`,
  kontakt: (adresse) => `Kontakt: ${adresse}`,
};

export const STATUSZEILE_TEXTE: Readonly<Record<"en" | "de", StatuszeilenTexte>> = Object.freeze({ en: EN, de: DE });
