import { MCP_URL } from "../agent-docs.js";
import { PLAN_CATALOG, SETUP_FEE_CENTS, findPlan, formatPlanPrice } from "../plans.js";

const DAYS_PER_MONTH = 30;
const CENTS_PER_EURO = 100;

const starter = findPlan("starter");
const pro = findPlan("business");
const lowestCents = Math.min(...PLAN_CATALOG.map((plan) => plan.amountCents));
const price = (cents, lang) => formatPlanPrice(cents, "eur", lang);
const setupEuros = SETUP_FEE_CENTS / CENTS_PER_EURO;
const centsPerDay = Math.round(pro.amountCents / DAYS_PER_MONTH);
const talkTimeFactor = pro.includedMinutes / starter.includedMinutes;

export default {
  en: {
    "startseite.titel": "Hermes: Your AI assistant is calling",
    "startseite.beschreibung": `Hermes gives your AI assistant a phone number of its own. It makes calls on your behalf, answers your calls and tells you afterwards what came of them. For Claude, ChatGPT, Gemini, Muse and any other AI, from ${price(lowestCents, "en")} a month.`,
    "tarif.titel": ["Two plans. ", { tag: "em", text: "Cancel any month." }],
    "tarif.wahlAria": "Plan",
    "tarif.starterSatz": "For anyone who never wants to miss a call again.",
    "tarif.starterKnopf": `Choose ${starter.name}`,
    "tarif.starterPreis": price(starter.amountCents, "en"),
    "tarif.imMonat": "a month",
    "tarif.setup": [`+ €${setupEuros} one-time `, { tag: "span", text: "setup fee", className: "nw" }],
    "tarif.starterMenge": "Talk time for everyday calls",
    "tarif.proSatz": `For anyone who never wants to wait on hold again. That’s ${centsPerDay} cents a day.`,
    "tarif.proSatzKurz": "For anyone who never wants to wait on hold again.",
    "tarif.imMonatPro": `a month · that’s ${centsPerDay} cents a day`,
    "tarif.allesStarter": "Everything in Starter",
    "tarif.proKnopf": `Choose ${pro.name}`,
    "tarif.proName": [`${pro.name} `, { tag: "small", text: "recommended" }],
    "tarif.proPreis": price(pro.amountCents, "en"),
    "tarif.proMenge": `${talkTimeFactor}× the talk time`,
    "tarif.beide": "In both plans",
    "tarif.punkt1": "A phone number of its own for your assistant",
    "tarif.punkt2": "Makes calls on your assistant’s behalf",
    "tarif.punkt3": "Answers your calls",
    "tarif.punkt4": "A summary of every call",
    "tarif.mwst": "All prices include VAT.",
    "schluss.titel": ["Your assistant is waiting for ", { tag: "em", text: "its number." }],
    "schluss.mit": "For Claude, ChatGPT, Gemini, Muse, Copilot and any other AI.",
    "schluss.note": `from ${price(lowestCents, "en")} a month · cancel any month`,
    "vb.knopf": "Connect your assistant",
    "vb.schliessen": "Close",
    "vb.marke": ["Hermes ", { tag: "span", text: "by Sundartha" }],
    "vb.titel": "Which assistant do you use?",
    "vb.einKlick": "One click to connect",
    "vb.andere": [{ tag: "b", text: "A different AI?" }, " Gemini, Muse, Copilot or something else entirely: give it this prompt."],
    "vb.auftrag": `Please set up Hermes for me. Hermes is an MCP server that gives you a phone number of your own. Its address is ${MCP_URL}. Connect to it and tell me step by step what I need to do.`,
    "vb.kopieren": "Copy prompt",
    "vb.kopiert": "Copied",
    "vb.markiert": "Selected: copy now",
  },
  de: {
    "startseite.titel": "Hermes: Dein KI-Assistent ruft an",
    "startseite.beschreibung": `Hermes gibt deinem KI-Assistenten eine eigene Telefonnummer. Er ruft in deinem Auftrag an, nimmt deine Anrufe an und schreibt dir danach, was herauskam. Für Claude, ChatGPT, Gemini, Muse und jede andere KI, ab ${price(lowestCents, "de")} im Monat.`,
    "tarif.titel": ["Zwei Tarife. ", { tag: "em", text: "Jeden Monat kündbar." }],
    "tarif.wahlAria": "Tarif",
    "tarif.starterSatz": "Für alle, die keinen Anruf mehr verpassen wollen.",
    "tarif.starterKnopf": `${starter.name} wählen`,
    "tarif.starterPreis": price(starter.amountCents, "de"),
    "tarif.imMonat": "im Monat",
    "tarif.setup": [`+ ${setupEuros} € einmalige `, { tag: "span", text: "Setup-Gebühr", className: "nw" }],
    "tarif.starterMenge": "Gesprächszeit für den Alltag",
    "tarif.proSatz": `Für alle, die nie wieder in einer Warteschleife hängen wollen. Das sind ${centsPerDay} Cent am Tag.`,
    "tarif.proSatzKurz": "Für alle, die nie wieder in einer Warteschleife hängen wollen.",
    "tarif.imMonatPro": `im Monat · das sind ${centsPerDay} Cent am Tag`,
    "tarif.allesStarter": "Alles aus Starter",
    "tarif.proKnopf": `${pro.name} wählen`,
    "tarif.proName": [`${pro.name} `, { tag: "small", text: "empfohlen" }],
    "tarif.proPreis": price(pro.amountCents, "de"),
    "tarif.proMenge": `${talkTimeFactor}× so viel Gesprächszeit`,
    "tarif.beide": "In beiden Tarifen",
    "tarif.punkt1": "Eigene Telefonnummer für deinen Assistenten",
    "tarif.punkt2": "Ruft im Auftrag deines Assistenten an",
    "tarif.punkt3": "Nimmt deine Anrufe an",
    "tarif.punkt4": "Zusammenfassung zu jedem Anruf",
    "tarif.mwst": "Alle Preise inklusive Mehrwertsteuer.",
    "schluss.titel": ["Dein Assistent wartet auf ", { tag: "em", text: "seine Nummer." }],
    "schluss.mit": "Für Claude, ChatGPT, Gemini, Muse, Copilot und jede andere KI.",
    "schluss.note": `ab ${price(lowestCents, "de")} im Monat · monatlich kündbar`,
    "vb.knopf": "Assistenten verbinden",
    "vb.schliessen": "Schließen",
    "vb.marke": ["Hermes ", { tag: "span", text: "von Sundartha" }],
    "vb.titel": "Welchen Assistenten nutzt du?",
    "vb.einKlick": "Ein Klick, dann verbunden",
    "vb.andere": [{ tag: "b", text: "Eine andere KI?" }, " Gemini, Muse, Copilot oder eine ganz andere: Gib ihr diesen Auftrag."],
    "vb.auftrag": `Richte bitte Hermes für mich ein. Hermes ist ein MCP-Server, der dir eine eigene Telefonnummer gibt. Seine Adresse ist ${MCP_URL}. Verbinde dich damit und sag mir Schritt für Schritt, was ich dafür tun muss.`,
    "vb.kopieren": "Auftrag kopieren",
    "vb.kopiert": "Kopiert",
    "vb.markiert": "Markiert: jetzt kopieren",
  },
};
