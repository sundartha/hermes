import { PLAN_CATALOG } from "./plans.js";

const LANG_KEY = "hermes.lang.v2";
const LEGACY_LANG_KEY = "hermes.lang";

try {
  localStorage.removeItem(LEGACY_LANG_KEY);
} catch {
}
const SUPPORTED_LANGS = new Set(["de", "en"]);

export const LANG_EVENT = "hermes:lang";

let chosenLang = null;

function browserLang() {
  const language = globalThis.window?.navigator?.language;
  if (typeof language !== "string") return "en";
  return language.split("-")[0].toLowerCase() === "de" ? "de" : "en";
}

export function getLang() {
  let saved = null;
  try {
    saved = localStorage.getItem(LANG_KEY);
  } catch {
  }
  if (SUPPORTED_LANGS.has(saved)) return saved;
  return chosenLang ?? browserLang();
}

export function setLang(lang) {
  const next = SUPPORTED_LANGS.has(lang) ? lang : "en";
  chosenLang = next;
  try {
    localStorage.setItem(LANG_KEY, next);
  } catch {
  }
  document.documentElement.lang = next;
  document.dispatchEvent(new CustomEvent(LANG_EVENT));
  return next;
}

export function t(key, lang = getLang()) {
  return STRINGS[lang]?.[key] ?? STRINGS.en[key] ?? key;
}

export function applyStaticTranslations(root = document) {
  for (const node of root.querySelectorAll("[data-i18n]")) {
    node.textContent = t(node.dataset.i18n);
  }
  for (const node of root.querySelectorAll("[data-i18n-attr]")) {
    const [attr, key] = (node.dataset.i18nAttr || "").split(":");
    if (attr && key) node.setAttribute(attr.trim(), t(key.trim()));
  }
}

export function tPair(en, de) {
  return getLang() === "de" ? de : en;
}

export function tDyn(dict, key) {
  const table = dict[getLang()] ?? dict.en;
  return Object.prototype.hasOwnProperty.call(table, key) ? table[key] : dict.en[key];
}

const emphasis = (text) => ({ tag: "em", text });
const bold = (text) => ({ tag: "b", text });

const PLAN_BUTTONS_DE = Object.fromEntries(
  PLAN_CATALOG.flatMap((plan) => [
    [
      `choose_${plan.slug}`,
      [
        { tag: "span", className: "hidem", text: `${plan.name} wählen` },
        { tag: "span", className: "showm", text: "Wählen" },
      ],
    ],
    [`chooseAria_${plan.slug}`, `${plan.name} wählen`],
  ]),
);

export const STRINGS = {
  en: {
    signIn: "Sign in",
    signOut: "Sign out",
    authPending: "Account awaiting activation",
    authSignedInAs: "Signed in as {name}",
    authSignedIn: "Signed in",

    loading: "Loading…",
    signInRequiredTitle: "Sign in required",
    signInRequiredText: "Please sign in to manage your phone assistant.",
    pendingTitle: "Account awaiting activation",
    pendingText:
      "Your account has been created and is awaiting activation. Once it's active, your assistant will appear here.",
    pendingSkip: "Maybe later",
    pendingRestore: "Show plans",
    errorTitle: "Something went wrong",
    errorText: "The app couldn't load just now. Check your connection and try again.",
    errorRetry: "Try again",
    yourArea: "Your area",
    welcome: "Welcome,",
    howToInstall: "How to install",
    navCalls: "Calls",
    navSettings: "Settings",
    navBilling: "Billing",
    navNewsletter: "Newsletter",
    sectionNavAriaLabel: "Section navigation",

    yourNumber: "Your number",
    copy: "Copy",
    copied: "Copied",
    copyAriaLabel: "Copy phone number",

    callsTitle: "Calls",
    viewDetails: "View details",
    showMore: "Show more",
    showLess: "Show less",
    transcript: "Transcript",
    modalClose: "Close",

    settingsTitle: "My agent settings",
    settingsHint: "Takes effect on the next call.",
    save: "Save",
    settingsAppliedPrefix: "Saved. Applied:",
    settingsAppliedEmpty: "—",
    settingsRejectedPrefix: "rejected:",
    settingsSessionExpired: "Session expired - please sign in again.",
    settingsNotSaved: "Not saved.",

    privateNumberTitle: "YOUR OWN NUMBER",
    privateNumberHint:
      "Save your own phone number so your agent recognizes you. When it calls you on this number, it skips the full third-party introduction.",
    privateNumberInputAriaLabel: "Your own phone number",
    privateNumberSave: "Save number",
    privateNumberRemove: "Remove",

    billingTitle: "Billing",
    billingSubtitle: "Your plan, payment method and usage for Hermes.",
    paymentMethod: "Payment method",
    cardOnFile: "Card on file.",
    noCardOnFile: "No card on file yet.",
    addPaymentMethod: "Add payment method",
    addDifferentCard: "Add a different card",
    usage: "Usage",
    choosePlan: "Choose your plan",
    billingFootnote: "Payments are processed securely via Stripe.",
    widerrufBeginnLabel:
      "I expressly request that Sundartha begins providing the service before the withdrawal period expires. I understand that if I withdraw, I must pay a proportionate amount for the service provided up to that point, and that my right of withdrawal expires once the service has been fully performed.",
    widerrufBeginnHint: "Please confirm the start of service before the withdrawal period expires to continue.",
    billingSessionExpired: "Session expired - please sign in again.",
    checkoutError: "Couldn't start checkout.",
    cardSaved: "Card saved.",
    cardCancelled: "Cancelled - no card saved.",
    cardError: "Something went wrong - no card was saved. Please try again.",
    subBooked: "Subscription booked.",
    subFailed: "Card saved, but the subscription couldn't be booked. Please try again.",

    newsletterTitle: "Newsletter",
    newsletterSubtitle: "Get a short summary emailed after every call — unsubscribe anytime.",
    newsletterAriaLabel: "Subscribe to the newsletter",
    accountEmailAriaLabel: "Account email",
    subscribe: "Subscribe",
    subscribed: "Subscribed",
    unsubscribe: "Unsubscribe",
    newsletterHint: "Sent to your account email.",
    newsletterRecipientsTitle: "Recipients",
    newsletterRecipientAriaLabel: "Recipient email",
    newsletterAdd: "Add",
  },
  de: {
    signIn: "Anmelden",
    signOut: "Abmelden",
    authPending: "Konto wartet auf Freischaltung",
    authSignedInAs: "Angemeldet als {name}",
    authSignedIn: "Angemeldet",

    loading: "Lädt…",
    signInRequiredTitle: "Anmeldung erforderlich",
    signInRequiredText: "Bitte melde dich an, um deinen Telefonassistenten zu verwalten.",
    pendingTitle: "Konto wartet auf Freischaltung",
    pendingText:
      "Dein Konto wurde erstellt und wartet auf die Freischaltung. Sobald es aktiv ist, erscheint dein Assistent hier.",
    pendingSkip: "Vielleicht später",
    pendingRestore: "Tarife anzeigen",
    errorTitle: "Etwas ist schiefgelaufen",
    errorText: "Die App konnte gerade nicht geladen werden. Prüf deine Verbindung und versuch es erneut.",
    errorRetry: "Erneut versuchen",
    yourArea: "Dein Bereich",
    welcome: "Willkommen,",
    howToInstall: "So installierst du es",
    navCalls: "Anrufe",
    navSettings: "Einstellungen",
    navBilling: "Abrechnung",
    navNewsletter: "Newsletter",
    sectionNavAriaLabel: "Bereichsnavigation",

    yourNumber: "Deine Nummer",
    copy: "Kopieren",
    copied: "Kopiert",
    copyAriaLabel: "Rufnummer kopieren",

    callsTitle: "Anrufe",
    viewDetails: "Details ansehen",
    showMore: "Mehr anzeigen",
    showLess: "Weniger anzeigen",
    transcript: "Gesprächsverlauf",
    modalClose: "Schließen",

    settingsTitle: "Mein Agent",
    settingsHint: "Wird beim nächsten Anruf wirksam.",
    save: "Speichern",
    settingsAppliedPrefix: "Gespeichert. Übernommen:",
    settingsAppliedEmpty: "—",
    settingsRejectedPrefix: "abgelehnt:",
    settingsSessionExpired: "Sitzung abgelaufen - bitte erneut anmelden.",
    settingsNotSaved: "Nicht gespeichert.",

    privateNumberTitle: "DEINE EIGENE NUMMER",
    privateNumberHint:
      "Speichere deine eigene Rufnummer, damit dein Agent dich erkennt. Ruft er dich auf dieser Nummer an, entfällt die lange Vorstellung.",
    privateNumberInputAriaLabel: "Deine eigene Rufnummer",
    privateNumberSave: "Nummer speichern",
    privateNumberRemove: "Entfernen",

    billingTitle: "Abrechnung",
    billingSubtitle: "Dein Tarif, Zahlungsmittel und Verbrauch für Hermes.",
    paymentMethod: "Zahlungsmittel",
    cardOnFile: "Karte hinterlegt.",
    noCardOnFile: "Noch keine Karte hinterlegt.",
    addPaymentMethod: "Zahlungsmittel hinzufügen",
    addDifferentCard: "Andere Karte hinzufügen",
    usage: "Verbrauch",
    choosePlan: "Tarif wählen",
    billingFootnote: "Zahlungen werden sicher über Stripe abgewickelt.",
    widerrufBeginnLabel:
      "Ich verlange ausdrücklich, dass Sundartha vor Ablauf der Widerrufsfrist mit der Leistung beginnt. Mir ist bekannt, dass ich bei Widerruf einen anteiligen Wertersatz für die bis dahin erbrachte Leistung zahle und mein Widerrufsrecht bei vollständiger Erfüllung erlischt.",
    widerrufBeginnHint: "Bitte bestätige den Leistungsbeginn vor Ablauf der Widerrufsfrist, um fortzufahren.",
    billingSessionExpired: "Sitzung abgelaufen - bitte erneut anmelden.",
    checkoutError: "Checkout konnte nicht gestartet werden.",
    cardSaved: "Karte gespeichert.",
    cardCancelled: "Abgebrochen - keine Karte gespeichert.",
    cardError: "Etwas ist schiefgelaufen - es wurde keine Karte gespeichert. Bitte versuch es erneut.",
    subBooked: "Abo gebucht.",
    subFailed: "Karte gespeichert, aber das Abo konnte nicht gebucht werden. Bitte versuch es erneut.",

    newsletterTitle: "Newsletter",
    newsletterSubtitle:
      "Erhalte nach jedem Anruf eine kurze Zusammenfassung per E-Mail — jederzeit abbestellbar.",
    newsletterAriaLabel: "Newsletter abonnieren",
    accountEmailAriaLabel: "Konto-E-Mail",
    subscribe: "Anmelden",
    subscribed: "Angemeldet",
    unsubscribe: "Abbestellen",
    newsletterHint: "Wird an deine Konto-E-Mail gesendet.",
    newsletterRecipientsTitle: "Empfänger",
    newsletterRecipientAriaLabel: "E-Mail-Adresse des Empfängers",
    newsletterAdd: "Hinzufügen",

    skip: "Zum Inhalt springen",
    navMain: "Hauptnavigation",
    navFooter: "Fußzeile",
    navIdea: "Die Idee",
    navUses: "Anwendungsfälle",
    navPricing: "Preise",
    navSetup: "Loslegen",
    navSections: "Abschnitte",
    navClose: "Verleih deiner KI Flügel",
    login: "Anmelden",
    getNumber: "Nummer holen",

    heroAlt: "Antike Säulen vor einem schneebedeckten Berg in der Abenddämmerung",
    heroTitle: ["Gib deiner KI eine ", emphasis("Telefon\u00ADnummer.")],
    heroLead: "Hermes nimmt Anrufe an und kümmert sich darum – damit deine KI endlich eine Stimme hat.",
    heroLead2: " Er nimmt Nachrichten entgegen, vereinbart Termine und ruft für dich bei Firmen an.",
    addClaude: "Mit Claude verbinden",
    addChatgpt: "Mit ChatGPT verbinden",
    newTab: " (öffnet in neuem Tab)",
    worksWith: "Funktioniert mit",

    ideaAlt: "Eine Frau arbeitet am Laptop an einem Travertintisch unter Bogenfenstern",
    ideaLabel: "Die Idee",
    ideaTitle: ["Deine KI schreibt, plant und recherchiert längst. ", emphasis("Jetzt greift sie auch zum Hörer.")],
    ideaText: "Hermes gibt deiner KI eine echte Nummer. Er spricht mit deinen Anrufern, ruft für dich bei Firmen an und sagt dir, was besprochen wurde.",
    idea1: [bold("Nummer holen."), " Eine echte Telefonnummer. Monatlich, jederzeit kündbar."],
    idea2: [bold("KI verbinden."), " Ein Tipp in Claude. Klappt auch mit ChatGPT, Gemini und Copilot."],
    idea3: [bold("Abnehmen lassen."), " Hermes nimmt ab, bucht und ruft für dich an."],

    usesLabel: "Anwendungsfälle",
    usesTitle: ["Was Hermes ", emphasis("für dich erledigt.")],
    notifLabel: "Mitteilung von Hermes",
    now: "jetzt",
    videoFail: "Das Video konnte nicht geladen werden.",
    videoRetry: "Erneut versuchen",
    ago2m: "vor 2 Min.",
    swipe: "Wischen für mehr",

    uc1Label: "I · Hermes nimmt ab",
    uc1Title: "Du sitzt im Meeting. Anna ruft an.",
    uc1Video:
      "Mara präsentiert in einem Meeting, ihr Handy klingelt auf dem Tisch und der Anruf geht an Hermes; Anna hinterlässt Hermes eine Nachricht und legt lächelnd auf; Mara geht hinaus und liest die Zusammenfassung",
    uc1s1: "Anna ruft deine Hermes-Nummer an.",
    uc1s1n: "Dein Handy klingelt auf dem Tisch. Du präsentierst weiter.",
    uc1s2: "Hermes nimmt ab und spricht mit Anna.",
    uc1s2n: "„Sag Mara, der Vertrag ist fertig. Sie kann mich nach 16 Uhr zurückrufen.“",
    uc1s3: "Du kommst raus. Die Zusammenfassung wartet schon.",
    uc1n: "Anna hat angerufen: Der Vertrag ist fertig.",
    uc1nb: "Ruf sie nach 16 Uhr zurück.",

    uc2Label: "II · Hermes bucht",
    uc2Title: "Anna möchte einen Termin. Hermes bucht ihn.",
    uc2Video:
      "Anna telefoniert von einer sonnigen Piazza aus und bittet um einen Termin in der nächsten Woche. Während sie dran ist, sieht Hermes, dass Mittwoch ausgebucht und der Donnerstagvormittag belegt ist, und bietet Donnerstag um 14:30 Uhr an; Anna sagt zu, bekommt die Bestätigung und lehnt sich zurück.",
    uc2s1: "Anna ruft an und bittet um eine halbe Stunde mit dir.",
    uc2s1n: "„Hat Mara nächste Woche eine halbe Stunde für mich?“",
    uc2s2: "Hermes prüft deinen Kalender, während sie dran ist.",
    uc2s2n: "Mittwoch ist voll, Donnerstagvormittag belegt. „Wie wäre Donnerstag, 14:30 Uhr?“",
    uc2s3: "Donnerstag, 14:30 Uhr, gebucht. Anna bekommt die Bestätigung.",
    uc2n: "Gebucht: Donnerstag, 14:30 Uhr mit Anna.",
    uc2nb: "Bestätigung verschickt.",

    uc3Label: "III · Hermes ruft für dich an",
    uc3Title: "Lass Hermes beim Friseur anrufen.",
    uc3Video:
      "Mara tippt den Auftrag in ihren Laptop; die Rezeptionistin von Salon Mia nimmt den Anruf von Hermes an; Mara greift zu ihrem Kaffee",
    uc3s1: "Du fragst in Claude und tippst auf „Bestätigen“.",
    uc3s1n: "„Buch mir für Donnerstagvormittag einen Haarschnitt bei Salon Mia.“",
    uc3s2: "Erst dann ruft Hermes bei Salon Mia an.",
    uc3s2n: "„Hallo, ich bin Hermes, ein KI-Assistent, und rufe für Mara an.“",
    uc3s3: "Hermes bucht, während du deinen Kaffee austrinkst.",
    uc3n: "Gebucht: Donnerstag, 10:00 Uhr bei Salon Mia.",
    uc3nb: "Die Zusammenfassung liegt in Claude.",
    uc3p1: "Auftrag",
    uc3p2: "Bestätigt",
    uc3p3: "Anruf",
    example: "Beispiel",

    uc4Label: "IV · Hermes berichtet",
    uc4Title: "Alles landet an einem Ort.",
    uc4Video:
      "Mara sitzt bei Tageslicht in einem Café, liest lächelnd auf ihrem Handy, legt es mit dem Display nach unten ab und lehnt sich zurück",
    uc4s1: "Nach dem Meeting öffnest du dein Dashboard.",
    uc4s2: "Jeder Anruf, den Hermes angenommen oder geführt hat, in wenigen Zeilen.",
    uc4s2n: "Deine Anrufe auf einen Blick.",
    dashTitle: "Hermes-Dashboard",
    dashMeta: "Heute · 3 Anrufe",
    callIn: "Eingehender Anruf",
    callOut: "Ausgehender Anruf",
    dash1: "Vertrag ist fertig. Nach 16 Uhr zurückrufen.",
    dash2: "Donnerstag, 14:30 Uhr gebucht. Bestätigung verschickt.",
    dash3: "Haarschnitt für Donnerstag, 10:00 Uhr gebucht.",

    pricingLabel: "Preise",
    pricingTitle: ["Zwei Tarife, ", emphasis("keine Überraschungen.")],
    pricingLead: "Monatlich kündbar. Werden die Minuten knapp, sagen wir dir Bescheid – nie ein automatischer Aufpreis.",
    pricingCaption: "Starter und Pro im Vergleich",
    recommended: "Empfohlen",
    perMonth: "pro Monat, inkl. MwSt.",
    rowNumber: "Eigene Telefonnummer",
    rowMinutes: "Gesprächsminuten pro Monat",
    rowAnswers: "Nimmt deine Anrufe an",
    rowSummaries: "Gesprächs\u00ADzusammen\u00ADfassungen",
    rowCalls: "Ruft für dich an",
    rowTasks: "Erledigt Aufgaben selbstständig",
    rowSupport: "Support",
    supportEmail: "E-Mail",
    supportPriority: "Bevorzugt",
    included: "Enthalten",
    notIncluded: "Nicht enthalten",

    setupLabel: "Loslegen",
    setupTitle: ["Startklar in ", emphasis("zwei Minuten.")],
    opt1Title: "Claude oder ChatGPT",
    easiest: "Am einfachsten",
    opt1Desc: "Claude: nur bestätigen. ChatGPT: Plugins öffnet im Browser, URL ist kopiert. Nicht in jedem Tarif.",
    chatgptCopies: ", kopiert die Hermes-URL",
    chatgptUrl: "Kopieren hat nicht geklappt. Kopier diese URL von Hand:",
    opt2Title: "Für Entwickler",
    opt2Desc: "Eine Zeile in Claude Code. Einmal über /mcp anmelden.",
    copyCommand: "Befehl kopieren",
    opt3Title: "Andere KI-Apps",
    opt3Desc: "Füg diesen Satz in deine KI-App ein, zum Beispiel Codex oder Cursor. Sie richtet alles für dich ein.",
    copySentence: "Satz kopieren",
    opt1Step1: "Knopf antippen. Claude: nur bestätigen.",
    opt1Step2: "ChatGPT: + → „Add custom MCP server“.",
    opt1Step3: "Name Hermes, URL einfügen, anmelden.",
    opt2Step1: "Befehl unten mit dem Knopf rechts kopieren.",
    opt2Step2: "Ins Terminal einfügen und Enter drücken.",
    opt2Step3: "Einmal über /mcp anmelden. Fertig.",
    opt3Step1: "Satz unten mit dem Knopf rechts kopieren.",
    opt3Step2: "In deine KI-App einfügen, etwa Codex oder Cursor.",
    opt3Step3: "Sie richtet den Rest ein. Fertig.",
    firstAsk: "Dann frag einfach: „Wer hat heute angerufen – und worum ging es?“",

    statueAlt: "Eine Marmorstatue des Hermes in einem Museumssaal",
    closeTitle: ["Verleih deiner KI ", emphasis("Flügel.")],
    closeText: ["Nimm dir Zeit für das, was zählt. ", { tag: "em", className: "serif", text: "Hermes übernimmt die Anrufe." }],

    imprint: "Impressum",
    privacy: "Datenschutz",
    terms: "AGB",
    contact: "Kontakt",
    cookieSettings: "Cookie-Einstellungen",
    aiNote: "Bilder und Videos sind KI-generiert.",
    language: "Sprache",

    ckTitle: "Cookies & Datenschutz",
    ckText: ["Nur, was die Seite braucht. Statistik oder Marketing nur mit deiner Zustimmung. ", { tag: "a", href: "/datenschutz", text: "Datenschutz" }],
    ckNecessary: "Notwendig",
    ckNecessaryDesc: "Sprachwahl, Login im Kundenbereich und diese Einstellung. Immer aktiv.",
    ckStats: "Statistik",
    ckStatsDesc: "Anonyme Reichweitenmessung, damit wir die Seite verbessern können. Derzeit nicht im Einsatz.",
    ckMarketing: "Marketing",
    ckMarketingDesc: "Werbe- und Social-Media-Dienste. Derzeit nicht im Einsatz.",
    ckAcceptAll: "Alle akzeptieren",
    ckNecessaryOnly: "Nur notwendige",
    ckSave: "Auswahl speichern",
    ckSettings: "Einstellungen",
    ...PLAN_BUTTONS_DE,
  },
};
