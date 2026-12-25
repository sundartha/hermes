import { PLAN_CATALOG } from "./plans.js";
import rahmen from "./texte/rahmen.js";
import startseite from "./texte/startseite.js";
import geschichte from "./texte/geschichte.js";
import gespraech from "./texte/gespraech.js";
import unterseiten from "./texte/unterseiten.js";
import kundenbereich from "./texte/kundenbereich.js";
import bezahlen from "./texte/bezahlen.js";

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

const SVG_NAMESPACE = "http://www.w3.org/2000/svg";

function richNode(part, parent) {
  if (typeof part === "string") return document.createTextNode(part);
  const element =
    parent.namespaceURI === SVG_NAMESPACE
      ? document.createElementNS(SVG_NAMESPACE, part.tag)
      : document.createElement(part.tag);
  element.textContent = part.text;
  if (part.className) element.className = part.className;
  if (part.href) element.setAttribute("href", part.href);
  return element;
}

function showsChildren(node, children) {
  return (
    node.childNodes.length === children.length &&
    children.every((child, index) => child.isEqualNode(node.childNodes[index]))
  );
}

function plainText(value) {
  return typeof value === "string" ? value : value.map((part) => (typeof part === "string" ? part : part.text)).join("");
}

function applyContent(node, value) {
  const children = (typeof value === "string" ? [value] : value).map((part) => richNode(part, node));
  if (!showsChildren(node, children)) node.replaceChildren(...children);
}

export function fuelleText(node, key, werte) {
  const fuelle = (text) => text.replace(/\{(\w+)\}/g, (platzhalter, name) => werte[name] ?? platzhalter);
  const value = t(key);
  const parts = Array.isArray(value) ? value : [value];
  applyContent(node, parts.map((part) => (typeof part === "string" ? fuelle(part) : { ...part, text: fuelle(part.text) })));
}

function applyAttributes(node, lang) {
  for (const pair of (node.dataset.i18nAttr || "").split(";")) {
    const [attr, key] = pair.split(":").map((part) => (part || "").trim());
    const value = attr && key ? t(key, lang) : key;
    if (value !== key) node.setAttribute(attr, plainText(value));
  }
}

export function applyStaticTranslations(root = document, lang = getLang()) {
  for (const node of root.querySelectorAll("[data-i18n]")) {
    const key = node.dataset.i18n;
    const value = t(key, lang);
    if (value !== key) applyContent(node, value);
  }
  for (const node of root.querySelectorAll("[data-i18n-attr]")) applyAttributes(node, lang);
}

const emphasis = (text) => ({ tag: "em", text });
const bold = (text) => ({ tag: "b", text });

const WIDERRUF_CONTACT = "kontakt@sundartha.com";
const WIDERRUF_CONTACT_LINK = { tag: "a", text: WIDERRUF_CONTACT, href: `mailto:${WIDERRUF_CONTACT}` };

const PLAN_BUTTONS_EN = Object.fromEntries(
  PLAN_CATALOG.flatMap((plan) => [
    [
      `choose_${plan.slug}`,
      ["Choose", { tag: "span", className: "hidem", text: ` ${plan.name}` }],
    ],
    [`chooseAria_${plan.slug}`, `Choose ${plan.name}`],
  ]),
);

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

const PLAN_FEATURES_EN = Object.fromEntries(
  PLAN_CATALOG.map((plan) => [`planFeatures_${plan.slug}`, [...plan.features]]),
);

const PLAN_EXTRA_FEATURES_DE = {
  starter: ["Nimmt Anrufe an und fasst sie zusammen", "Anrufverlauf in deinem Bereich"],
  business: ["Ruft für dich an", "Bevorzugter Support"],
};

const PLAN_FEATURES_DE = Object.fromEntries(
  PLAN_CATALOG.map((plan) => [
    `planFeatures_${plan.slug}`,
    [
      `${plan.includedMinutes} Gesprächsminuten pro Monat`,
      `${plan.numberCount} ${plan.numberCount === 1 ? "Telefonnummer" : "Telefonnummern"}`,
      ...(PLAN_EXTRA_FEATURES_DE[plan.slug] ?? []),
    ],
  ]),
);

const NEUE_TEXTE = Object.fromEntries(
  ["en", "de"].map((lang) => [
    lang,
    Object.assign({}, ...[rahmen, startseite, geschichte, gespraech, unterseiten, kundenbereich, bezahlen].map((datei) => datei[lang])),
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
    usage: "Usage",
    choosePlan: "Choose your plan",
    billingFootnote: "Payments are processed securely via Stripe.",
    billingSessionExpired: "Session expired - please sign in again.",
    checkoutError: "Couldn't start checkout.",
    cardSaved: "Card saved.",
    cardCancelled: "Cancelled - no card saved.",
    cardError: "Something went wrong - no card was saved. Please try again.",
    subBooked: "Subscription booked.",
    subFailed: "Card saved, but the subscription couldn't be booked. Please try again.",
    subPending: "Your payment is still being processed. Please don't book again.",
    subAccountExists: "An account with this email already exists, so your purchase wasn't assigned. Please don't book again, contact support.",

    skip: "Skip to content",
    login: "Log in",
    getNumber: "Get a number",
    heroTitle: ["Give your AI a ", emphasis("phone\u00A0number.")],
    heroLead: "Hermes answers calls and handles them for you — so your AI finally has a voice.",
    heroLead2: " It takes messages, books appointments and calls businesses on your behalf.",
    addClaude: "Add to Claude",
    newTab: " (opens in new tab)",
    addChatgpt: "Add to ChatGPT",
    worksWith: "Works with",
    ideaLabel: "The idea",
    ideaTitle: ["Your AI already writes, plans and searches. ", emphasis("Now it can pick up the phone.")],
    ideaText:
      "Hermes gives your AI a real number. It answers your callers, calls businesses for you and tells you what was said.",
    idea1: [bold("Get a number."), " A real phone number. Monthly, cancel any time."],
    idea2: [bold("Connect your AI."), " One tap in Claude. Works with ChatGPT, Gemini and Copilot too."],
    idea3: [bold("Let it answer."), " It picks up, books and calls for you."],
    usesLabel: "Use cases",
    usesTitle: ["What Hermes ", emphasis("does for you.")],
    swipe: "Swipe for more",
    example: "Example",
    videoFail: "Video didn't load.",
    videoRetry: "Try again",
    dashTitle: "Hermes dashboard",
    dashMeta: "Today · 3 calls",
    pricingLabel: "Pricing",
    pricingTitle: ["Two plans, ", emphasis("no surprises.")],
    pricingLead:
      "Cancel any month. Running low on minutes? We'll let you know – never an automatic surcharge.",
    pricingCaption: "Starter and Pro compared",
    recommended: "Recommended",
    perMonth: "per month, incl. VAT",
    included: "Included",
    notIncluded: "Not included",
    setupLabel: "Get started",
    setupTitle: ["Set up in ", emphasis("two minutes.")],
    opt1Title: "Claude or ChatGPT",
    easiest: "Easiest",
    opt1Desc: "Claude: just confirm. ChatGPT: Plugins opens in your browser, URL copied. Not on every plan.",
    opt1Step1: "Tap a button. Claude: just confirm.",
    opt1Step2: "ChatGPT: + → “Add custom MCP server”.",
    opt1Step3: "Name it Hermes, paste the URL, sign in.",
    chatgptCopies: ", copies the Hermes URL",
    chatgptUrl: "Copying did not work. Copy this URL by hand:",
    opt2Title: "For developers",
    opt2Desc: "One line in Claude Code. Sign in once via /mcp.",
    opt2Step1: "Copy the command below with the button on the right.",
    opt2Step2: "Paste it into your terminal and press Enter.",
    opt2Step3: "Sign in once via /mcp. Done.",
    opt3Title: "Other AI apps",
    opt3Desc:
      "Paste this sentence into your AI app, for example Codex or Cursor. It sets everything up for you.",
    opt3Step1: "Copy the sentence below with the button on the right.",
    opt3Step2: "Paste it into your AI app, like Codex or Cursor.",
    opt3Step3: "It sets up the rest. Done.",
    firstAsk: "Then just ask: “Who called today, and what did they want?”",
    closeTitle: ["Give your AI ", emphasis("wings.")],
    closeText:
      ["Keep your time for what matters. ", { tag: "em", className: "serif", text: "Hermes takes the calls." }],
    navPricing: "Pricing",
    navSetup: "Get started",
    contact: "Contact",
    cookieSettings: "Cookie settings",
    aiNote: "Images and videos are AI-generated.",
    navMain: "Main",
    navSections: "Sections",
    heroAlt: "Ancient columns below a snow-capped mountain at dusk",
    ideaAlt: "A woman working on a laptop at a travertine table under arched windows",
    notifLabel: "Notification from Hermes",
    copyCommand: "Copy command",
    copySentence: "Copy sentence",
    statueAlt: "A marble statue of Hermes in a museum gallery",
    navFooter: "Footer",
    language: "Language",
    navIdea: "The idea",
    navUses: "Use cases",
    navClose: "Give your AI wings",
    imprint: "Imprint",
    privacy: "Privacy",
    terms: "Terms",
    rowNumber: "Your own phone number",
    rowMinutes: "Call minutes per month",
    rowAnswers: "Answers your calls",
    rowSummaries: "Call summaries",
    rowCalls: "Makes calls for you",
    rowTasks: "Takes care of tasks on its own",
    rowSupport: "Support",
    supportEmail: "Email",
    supportPriority: "Priority",
    uc1Label: "I · Hermes answers",
    uc1Title: "You're in a meeting. Anna calls.",
    uc1Video:
      "Mara presents in a meeting while her phone rings on the table and the call goes to Hermes; Anna leaves a message with Hermes and hangs up smiling; Mara steps out and reads the summary",
    uc1s1: "Anna calls your Hermes number.",
    uc1s1n: "Your phone rings on the table. You keep presenting.",
    uc1s2: "Hermes picks up and talks to Anna.",
    uc1s2n: "“Tell Mara the contract is ready. She can call me back after 4 pm.”",
    uc1s3: "You step out. The summary is waiting.",
    now: "now",
    uc1n: "Anna called: the contract is ready.",
    uc1nb: "Call her back after 4 pm.",
    uc2Label: "II · Hermes books",
    uc2Title: "Anna wants a meeting. Hermes books it.",
    uc2Video:
      "Anna phones from a sunny piazza and asks for a meeting next week. While she is on the line, Hermes finds Wednesday fully booked and Thursday morning taken, and offers Thursday at 14:30; Anna accepts, gets the confirmation and leans back.",
    uc2s1: "Anna calls and asks for half an hour with you.",
    uc2s1n: "“Does Mara have half an hour for me next week?”",
    uc2s2: "Hermes checks your calendar while she's on the line.",
    uc2s2n: "Wednesday is full, Thursday morning is taken. “Thursday 14:30 instead?”",
    uc2s3: "Thursday 14:30, booked. Anna gets the confirmation.",
    uc2n: "Booked: Thursday 14:30 with Anna.",
    uc2nb: "Confirmation sent.",
    uc3Label: "III · Hermes calls for you",
    uc3Title: "Let Hermes call the hairdresser.",
    uc3Video:
      "Mara types the request on her laptop; the receptionist at Salon Mia takes Hermes' call; Mara reaches for her coffee",
    uc3s1: "You ask in Claude and tap Confirm.",
    uc3s1n: "“Book me a haircut at Salon Mia on Thursday morning.”",
    uc3s2: "Only then does Hermes call Salon Mia.",
    uc3s2n: "“Hi, I'm Hermes, an AI assistant calling for Mara.”",
    uc3s3: "Hermes books it while you finish your coffee.",
    uc3p1: "Request",
    uc3p2: "Confirmed",
    uc3p3: "Call",
    ago2m: "2m ago",
    uc3n: "Booked: Thursday 10:00 at Salon Mia.",
    uc3nb: "The summary is in Claude.",
    uc4Label: "IV · Hermes reports back",
    uc4Title: "Everything lands in one place.",
    uc4Video:
      "Mara sits in a café in daylight, reads her phone with a smile, puts it face down and sits back",
    uc4s1: "After the meeting, open your dashboard.",
    uc4s2: "Every call Hermes took or made, in a few lines.",
    uc4s2n: "Your call summaries, at a glance.",
    dash1: "Contract is ready. Call back after 4 pm.",
    dash2: "Booked Thursday 14:30. Confirmation sent.",
    dash3: "Haircut booked for Thursday 10:00.",
    callIn: "Incoming call",
    callOut: "Outgoing call",
    ckTitle: "Cookies & privacy",
    ckText:
      ["Only what the site needs. Analytics or marketing only with your consent. ", { tag: "a", href: "/legal/privacy", text: "Privacy policy" }],
    ckNecessary: "Necessary",
    ckNecessaryDesc: "Language choice, login in the customer area and this setting. Always on.",
    ckNecessaryAria: "Necessary — always on",
    ckStats: "Analytics",
    ckStatsDesc: "Anonymous reach measurement so we can improve the site. Not in use yet.",
    ckMarketing: "Marketing",
    ckMarketingDesc: "Advertising and social media services. Not in use yet.",
    ckAcceptAll: "Accept all",
    ckNecessaryOnly: "Necessary only",
    ckSave: "Save selection",
    ckSettings: "Settings",
    openMenu: "Open menu",
    closeMenu: "Close menu",
    pause: "Pause video: ",
    play: "Play video: ",
    useCases: "Use cases",
    setupOptions: "Ways to set up",
    copyFailed: "Copy failed",
    selectCopy: "Select and copy",
    liveOk: "Copied to clipboard",
    liveFail: "Copy failed. Select the text and copy it manually.",
    pageTitle: "Hermes — Give your AI a phone number",
    soundLabel: "Sound",
    soundOff: "off",
    soundOn: "on",
    soundNote: "Audio in English",
    dashNumNone: "No number assigned yet",
    dashNumSettingUp: "Your number is being set up.",
    dashNumFailed: "We couldn't set up your number. We're on it and will get back to you.",
    dashNumBlocked: "Number setup delayed — capacity limit reached",
    dashCallInbound: "Inbound call",
    dashCallOutbound: "Outbound call",
    dashCallStatus_active: "Live",
    dashCallStatus_completed: "Completed",
    dashCallStatus_cancelled: "Cancelled",
    dashCallStatus_failed: "Failed",
    dashPill_active: "LIVE",
    dashPill_completed: "ENDED",
    dashPill_cancelled: "CANCELLED",
    dashPill_failed: "FAILED",
    dashRole_agent: "Hermes",
    dashRole_caller: "Other party",
    dashPermLabel_allowPersonalData: "Personal data",
    dashPermLabel_allowBankData: "Bank details",
    dashPermHint_allowPersonalData: "Share address, email, etc.",
    dashPermHint_allowBankData: "Share payment data (not recommended)",
    dashPrivNone: "No number saved yet.",
    dashPrivPrefix: "Currently saved: ",
    dashPrivMsg_saved: "Number saved.",
    dashPrivMsg_removed: "Number removed.",
    dashPrivMsg_missing: "Enter a number first, or use Remove.",
    dashPrivMsg_invalid: "That number isn't valid or isn't allowed. Use the international format, for example +49 151 23456789.",
    dashEmptyCalls: "No calls yet — connect your first agent!",
    dashLiveTranscript: "The call is still running. The conversation is visible only while the call is running.",
    dashSummary: "Summary",
    dashContact: "CONTACT",
    dashDirIn: "Incoming",
    dashDirOut: "Outgoing",
    dashToday: "Today",
    dashMonths: ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"],
    subPriceCadence: " /month",
    subSubscribe: "Subscribe",
    subPopular: "Popular",
    subFeeSuffix: " one-time number setup fee",
    subQuota: "{remaining} of {included} minutes remaining",
    subMsg_booked: "Subscription booked.",
    subMsg_alreadySubscribed: "You already have a subscription.",
    subMsg_sessionExpired: "Session expired - please sign in again.",
    subMsg_failed: "Subscription couldn't be booked.",
    subMsg_checkoutFailed: "Couldn't start checkout.",
    subChoice_title: "Choose your plan",
    subChoice_subtitle: "Pick a plan to activate your assistant and get your phone number.",
    subChoice_bannerTitle: "Account pending",
    subChoice_bannerText: "You can subscribe anytime to activate your assistant.",
    homeAria: "Hermes by Sundartha — Home",
    widerrufTitle: "Withdraw from contract — Hermes by Sundartha",
    widerrufIntro: "You hereby withdraw from your contract with Sundartha UG (haftungsbeschränkt).",
    widerrufName: "Name",
    widerrufContract: "Contract details (e.g. your plan)",
    widerrufEmail: "Email address",
    widerrufSending: "Your withdrawal is being sent …",
    widerrufReceived: "Your withdrawal has been received.",
    widerrufReceivedAt: "Time of receipt:",
    widerrufMailSent: "We have sent the confirmation to this address:",
    widerrufMailPending: "The confirmation email is still on its way.",
    widerrufRejected: "Your withdrawal was not accepted.",
    widerrufCheckInput: "Please check your details.",
    widerrufTryLater: "Please try again later.",
    widerrufUnclear: "We did not get a confirmation.",
    widerrufMayHaveArrived: "Your withdrawal may have arrived anyway. Check your inbox before you send it again.",
    widerrufContact: ["You can also reach us at ", WIDERRUF_CONTACT_LINK, "."],
    widerrufUndoTitle: "Undo withdrawal — Hermes by Sundartha",
    widerrufUndoButton: "Undo withdrawal",
    widerrufUndoIntro: "Use the button to undo your withdrawal.",
    widerrufUndoSending: "Your request is being sent …",
    widerrufUndone:
      "This withdrawal has been undone. If you sent more than one, undo each using the link in its email.",
    widerrufUndoEnded: "Your subscription has already ended. You can subscribe again.",
    widerrufUndoInvalid: "This link is not valid.",
    widerrufUndoUnavailable: "This is not possible right now.",
    ...PLAN_BUTTONS_EN,
    ...PLAN_FEATURES_EN,
    ...NEUE_TEXTE.en,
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
    usage: "Verbrauch",
    choosePlan: "Tarif wählen",
    billingFootnote: "Zahlungen werden sicher über Stripe abgewickelt.",
    billingSessionExpired: "Sitzung abgelaufen - bitte erneut anmelden.",
    checkoutError: "Checkout konnte nicht gestartet werden.",
    cardSaved: "Karte gespeichert.",
    cardCancelled: "Abgebrochen - keine Karte gespeichert.",
    cardError: "Etwas ist schiefgelaufen - es wurde keine Karte gespeichert. Bitte versuch es erneut.",
    subBooked: "Abo gebucht.",
    subFailed: "Karte gespeichert, aber das Abo konnte nicht gebucht werden. Bitte versuch es erneut.",
    subPending: "Deine Zahlung wird noch verarbeitet. Bitte buche nicht noch einmal.",
    subAccountExists: "Zu dieser E-Mail gibt es schon ein Konto, deshalb wurde dein Kauf nicht zugeordnet. Bitte buche nicht noch einmal und wende dich an den Support.",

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
    ckNecessaryAria: "Notwendig — immer aktiv",
    ckStats: "Statistik",
    ckStatsDesc: "Anonyme Reichweitenmessung, damit wir die Seite verbessern können. Derzeit nicht im Einsatz.",
    ckMarketing: "Marketing",
    ckMarketingDesc: "Werbe- und Social-Media-Dienste. Derzeit nicht im Einsatz.",
    ckAcceptAll: "Alle akzeptieren",
    ckNecessaryOnly: "Nur notwendige",
    ckSave: "Auswahl speichern",
    ckSettings: "Einstellungen",
    openMenu: "Menü öffnen",
    closeMenu: "Menü schließen",
    pause: "Video pausieren: ",
    play: "Video abspielen: ",
    useCases: "Anwendungsfälle",
    setupOptions: "Wege zur Einrichtung",
    copyFailed: "Kopieren fehlgeschlagen",
    selectCopy: "Markieren und kopieren",
    liveOk: "In die Zwischenablage kopiert",
    liveFail: "Kopieren hat nicht geklappt. Markier den Text und kopier ihn selbst.",
    pageTitle: "Hermes — Gib deiner KI eine Telefonnummer",
    soundLabel: "Ton",
    soundOff: "aus",
    soundOn: "an",
    soundNote: "Ton auf Englisch",
    dashNumNone: "Noch keine Nummer zugewiesen",
    dashNumSettingUp: "Deine Nummer wird eingerichtet.",
    dashNumFailed: "Wir konnten deine Nummer nicht einrichten. Wir kümmern uns darum und melden uns bei dir.",
    dashNumBlocked: "Einrichtung verzögert — Kapazitätsgrenze erreicht",
    dashCallInbound: "Eingehender Anruf",
    dashCallOutbound: "Ausgehender Anruf",
    dashCallStatus_active: "Live",
    dashCallStatus_completed: "Abgeschlossen",
    dashCallStatus_cancelled: "Abgebrochen",
    dashCallStatus_failed: "Fehlgeschlagen",
    dashPill_active: "LIVE",
    dashPill_completed: "BEENDET",
    dashPill_cancelled: "ABGEBROCHEN",
    dashPill_failed: "FEHLGESCHLAGEN",
    dashRole_agent: "Hermes",
    dashRole_caller: "Gegenüber",
    dashPermLabel_allowPersonalData: "Persönliche Daten",
    dashPermLabel_allowBankData: "Bankdaten",
    dashPermHint_allowPersonalData: "Adresse, E-Mail usw. weitergeben.",
    dashPermHint_allowBankData: "Zahlungsdaten weitergeben (nicht empfohlen).",
    dashPrivNone: "Noch keine Nummer gespeichert.",
    dashPrivPrefix: "Aktuell gespeichert: ",
    dashPrivMsg_saved: "Nummer gespeichert.",
    dashPrivMsg_removed: "Nummer entfernt.",
    dashPrivMsg_missing: "Gib zuerst eine Nummer ein, oder nutze Entfernen.",
    dashPrivMsg_invalid: "Diese Nummer ist ungültig oder gesperrt. Nutze das internationale Format, zum Beispiel +49 151 23456789.",
    dashEmptyCalls: "Noch keine Anrufe — verbinde deinen ersten Agenten!",
    dashLiveTranscript: "Das Gespräch läuft noch. Der Verlauf ist nur während des Gesprächs sichtbar.",
    dashSummary: "Zusammenfassung",
    dashContact: "KONTAKT",
    dashDirIn: "Eingehend",
    dashDirOut: "Ausgehend",
    dashToday: "Heute",
    dashMonths: ["Jan.","Feb.","März","Apr.","Mai","Jun.","Jul.","Aug.","Sep.","Okt.","Nov.","Dez."],
    subPriceCadence: " /Monat",
    subSubscribe: "Abonnieren",
    subPopular: "Beliebt",
    subFeeSuffix: " einmalige Einrichtungsgebühr für die Nummer",
    subQuota: "{remaining} von {included} Minuten übrig",
    subMsg_booked: "Abo gebucht.",
    subMsg_alreadySubscribed: "Du hast bereits ein Abo.",
    subMsg_sessionExpired: "Sitzung abgelaufen - bitte erneut anmelden.",
    subMsg_failed: "Das Abo konnte nicht gebucht werden.",
    subMsg_checkoutFailed: "Checkout konnte nicht gestartet werden.",
    subChoice_title: "Wähle deinen Tarif",
    subChoice_subtitle: "Wähle einen Tarif, um deinen Assistenten zu aktivieren und deine Rufnummer zu erhalten.",
    subChoice_bannerTitle: "Konto ausstehend",
    subChoice_bannerText: "Du kannst jederzeit abonnieren, um deinen Assistenten zu aktivieren.",
    homeAria: "Hermes by Sundartha — Startseite",
    widerrufTitle: "Vertrag widerrufen — Hermes von Sundartha",
    widerrufIntro: "Hiermit widerrufst du deinen Vertrag mit der Sundartha UG (haftungsbeschränkt).",
    widerrufName: "Name",
    widerrufContract: "Angabe zum Vertrag (z. B. dein Tarif)",
    widerrufEmail: "E-Mail-Adresse",
    widerrufSending: "Dein Widerruf wird gesendet …",
    widerrufReceived: "Dein Widerruf ist eingegangen.",
    widerrufReceivedAt: "Eingang:",
    widerrufMailSent: "Die Bestätigung haben wir an diese Adresse geschickt:",
    widerrufMailPending: "Die E-Mail mit der Bestätigung kommt noch.",
    widerrufRejected: "Dein Widerruf wurde nicht angenommen.",
    widerrufCheckInput: "Bitte prüfe deine Angaben.",
    widerrufTryLater: "Bitte versuche es später noch einmal.",
    widerrufUnclear: "Wir haben keine Bestätigung bekommen.",
    widerrufMayHaveArrived: "Dein Widerruf kann trotzdem angekommen sein. Schau zuerst in dein Postfach, bevor du noch einmal sendest.",
    widerrufContact: ["Du erreichst uns auch unter ", WIDERRUF_CONTACT_LINK, "."],
    widerrufUndoTitle: "Widerruf rückgängig machen — Hermes von Sundartha",
    widerrufUndoButton: "Widerruf rückgängig machen",
    widerrufUndoIntro: "Mit dem Knopf machst du deinen Widerruf rückgängig.",
    widerrufUndoSending: "Deine Anfrage wird gesendet …",
    widerrufUndone:
      "Dieser Widerruf ist rückgängig gemacht. Hast du mehrere abgeschickt, mach jeden über den Link in seiner E-Mail rückgängig.",
    widerrufUndoEnded: "Dein Abo ist schon beendet. Du kannst neu abschließen.",
    widerrufUndoInvalid: "Dieser Link ist ungültig.",
    widerrufUndoUnavailable: "Das ist gerade nicht möglich.",
    ...PLAN_BUTTONS_DE,
    ...PLAN_FEATURES_DE,
    ...NEUE_TEXTE.de,
  },
};
