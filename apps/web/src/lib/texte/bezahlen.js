const bold = (text) => ({ tag: "b", text });

function kurzsatz(lang, schluss) {
  const tarif = bold("Hermes {tarif}");
  const [preis, setup, heute] = [bold("{preis}"), bold("{setup}"), bold("{heute}")];
  const kern =
    lang === "de"
      ? [tarif, " für ", preis, " im Monat, dazu heute einmalig ", setup, " Setup-Gebühr. Heute ", heute, ", inklusive Mehrwertsteuer. Das Abo verlängert sich jeden Monat und ist monatlich kündbar. "]
      : [tarif, " for ", preis, " a month, plus a one-time ", setup, " setup fee today. Due today: ", heute, ", VAT included. The subscription renews every month and can be cancelled monthly. "];
  return [...kern, ...schluss];
}

const datenschutz = { en: { tag: "a", text: "privacy policy", href: "/legal/privacy" }, de: { tag: "a", text: "Datenschutzerklärung", href: "/datenschutz" } };

export default {
  en: {
    "buchen.seitentitel": "Hermes · Checkout",
    "buchen.beschreibung": "Your Hermes subscription.",
    "buchen.bestellungAria": "Your order",
    "buchen.zurueckPreise": "Back to pricing",
    "buchen.titel": "Sign up and subscribe",
    "buchen.schonKonto": "Already have an account?",
    "buchen.kurz": kurzsatz("en", ["Booking creates your Hermes account; the ", datenschutz.en, " applies."]),
    "buchen.kurzAngemeldet": kurzsatz("en", ["The ", datenschutz.en, " applies."]),
    "buchen.jedenMonat": "Every month",
    "buchen.setupZeile": "Setup fee, one-time",
    "buchen.heute": "Today",
    "buchen.name": "Name",
    "buchen.mail": "Email",
    "buchen.nameFehlt": "Please enter your name.",
    "buchen.mailFehlt": "Please check your email address.",
    "buchen.agb": ["I accept the ", { tag: "a", text: "terms", href: "/legal/terms" }, "."],
    "buchen.hakenFehlt": "Please tick the box to continue.",
    "buchen.kaufen": "Subscribe with obligation to pay",
    "buchen.betragGeaendert": "The amount has changed. Please check it and click again.",
    "buchen.nichtGeklappt": "That did not work. Please try again.",
    "buchen.laden": "One moment …",
    "buchen.nichtMoeglich": "Booking is not possible right now. Please write to us.",
    "buchen.unklar": "We cannot tell which subscription is yours. Please write to us. You can cancel at any time.",
    "buchen.standFehlt": "We could not load your subscription.",
    "buchen.erneut": "Try again",
    "buchen.schonAbo": "You already have a subscription.",
    "buchen.zumKonto": "Go to your account",
    "buchen.zustimmungNeu": "The consent text has changed. Please read it and tick the box again.",
    "buchen.sitzungAbgelaufen": "Your session had expired. Please enter your payment details again.",
    "buchen.kontoDa": "There is already an account for this email. Nothing was charged.",
    "buchen.anmeldenWeiter": "Sign in and continue",
    "buchen.zahlungGescheitert": "The payment did not go through. Please try again.",
    "buchen.zahlungLaedtNicht": "The payment field did not load.",
    "buchen.kontoNachZahlung": "There is already an account for this email. Please sign in or write to us.",
    "buchen.anmelden": "Sign in",
    "buchen.zahlungWirdGeprueft": "We are checking your payment. Please do not book again. Write to us if you have questions.",
  },
  de: {
    "buchen.seitentitel": "Hermes · Bezahlen",
    "buchen.beschreibung": "Dein Hermes-Abo.",
    "buchen.bestellungAria": "Deine Bestellung",
    "buchen.zurueckPreise": "Zurück zu den Preisen",
    "buchen.titel": "Konto anlegen und buchen",
    "buchen.schonKonto": "Schon ein Konto?",
    "buchen.kurz": kurzsatz("de", ["Mit der Buchung legst du dein Hermes-Konto an; es gilt die ", datenschutz.de, "."]),
    "buchen.kurzAngemeldet": kurzsatz("de", ["Es gilt die ", datenschutz.de, "."]),
    "buchen.jedenMonat": "Jeden Monat",
    "buchen.setupZeile": "Setup-Gebühr, einmalig",
    "buchen.heute": "Heute",
    "buchen.name": "Name",
    "buchen.mail": "E-Mail",
    "buchen.nameFehlt": "Bitte gib deinen Namen an.",
    "buchen.mailFehlt": "Bitte prüf deine E-Mail-Adresse.",
    "buchen.agb": ["Ich stimme den ", { tag: "a", text: "AGB", href: "/agb" }, " zu."],
    "buchen.hakenFehlt": "Bitte setz den Haken, dann geht es weiter.",
    "buchen.kaufen": "Zahlungspflichtig abonnieren",
    "buchen.betragGeaendert": "Der Betrag hat sich geändert. Bitte prüf ihn und klick noch einmal.",
    "buchen.nichtGeklappt": "Das hat nicht geklappt. Bitte versuch es noch einmal.",
    "buchen.laden": "Einen Moment …",
    "buchen.nichtMoeglich": "Das Buchen ist gerade nicht möglich. Bitte schreib uns.",
    "buchen.unklar": "Wir können dein Abo nicht eindeutig zuordnen. Bitte schreib uns. Kündigen kannst du jederzeit.",
    "buchen.standFehlt": "Wir konnten dein Abo nicht laden.",
    "buchen.erneut": "Erneut versuchen",
    "buchen.schonAbo": "Du hast schon ein Abo.",
    "buchen.zumKonto": "Zum Kundenbereich",
    "buchen.zustimmungNeu": "Der Zustimmungstext hat sich geändert. Bitte lies ihn und setz den Haken neu.",
    "buchen.sitzungAbgelaufen": "Deine Sitzung war abgelaufen. Bitte gib dein Zahlungsmittel noch einmal ein.",
    "buchen.kontoDa": "Zu dieser E-Mail gibt es schon ein Konto. Abgebucht wurde nichts.",
    "buchen.anmeldenWeiter": "Anmelden und weiter",
    "buchen.zahlungGescheitert": "Die Zahlung hat nicht geklappt. Bitte versuch es noch einmal.",
    "buchen.zahlungLaedtNicht": "Das Zahlungsfeld lädt nicht.",
    "buchen.kontoNachZahlung": "Zu dieser E-Mail gibt es schon ein Konto. Bitte melde dich an oder schreib uns.",
    "buchen.anmelden": "Anmelden",
    "buchen.zahlungWirdGeprueft": "Wir prüfen deine Zahlung. Bitte buch nicht noch einmal. Bei Fragen schreib uns.",
  },
};
