import { findPlan, formatPlanPrice, formatSetupFee } from "../plans.js";

const DAYS_PER_MONTH = 30;
const starter = findPlan("starter");
const pro = findPlan("business");
const price = (plan, lang) => formatPlanPrice(plan.amountCents, plan.currency, lang);
const proCentsPerDay = Math.round(pro.amountCents / DAYS_PER_MONTH);
const talkTimeFactor = pro.includedMinutes / starter.includedMinutes;
const setup = (text) => ({ tag: "strong", text });

export default {
  en: {
    "startseite.titel": "Hermes: Your AI assistant is calling",
    "startseite.beschreibung": `Hermes gives your AI assistant a phone number of its own. It makes calls on your behalf, answers your calls and tells you afterwards what came of them. For Claude, ChatGPT, Gemini, Muse and any other AI, from ${price(starter, "en")} a month.`,
    "tarif.titel": ["Two plans. ", { tag: "em", text: "Cancel any month." }],
    "tarif.mwst": "All prices include VAT.",
    "tarif.starterSatz": "For anyone who never wants to miss a call again.",
    "tarif.starterPreis": price(starter, "en"),
    "tarif.imMonatSetup": ["a month", setup(`+ ${formatSetupFee("en")} one-time setup fee`)],
    "tarif.starterMenge": "Talk time for everyday calls",
    "tarif.starterKnopf": "Choose Starter",
    "tarif.proName": ["Pro ", { tag: "small", text: "recommended" }],
    "tarif.proSatzKurz": "For anyone who never wants to wait on hold again.",
    "tarif.proPreis": price(pro, "en"),
    "tarif.imMonatProSetup": [`a month · that’s ${proCentsPerDay} cents a day`, setup(`+ ${formatSetupFee("en")} one-time setup fee`)],
    "tarif.proMenge": `${talkTimeFactor}× the talk time`,
    "tarif.allesStarter": "Everything in Starter",
    "tarif.punkt1": "A phone number of its own for your assistant",
    "tarif.punkt2": "Makes calls on your assistant’s behalf",
    "tarif.punkt3": "Answers your calls",
    "tarif.punkt4": "A summary of every call",
    "tarif.proKnopf": "Choose Pro",
  },
  de: {
    "startseite.titel": "Hermes: Dein KI-Assistent ruft an",
    "startseite.beschreibung": `Hermes gibt deinem KI-Assistenten eine eigene Telefonnummer. Er ruft in deinem Auftrag an, nimmt deine Anrufe an und schreibt dir danach, was herauskam. Für Claude, ChatGPT, Gemini, Muse und jede andere KI, ab ${price(starter, "de")} im Monat.`,
    "tarif.titel": ["Zwei Tarife. ", { tag: "em", text: "Jeden Monat kündbar." }],
    "tarif.mwst": "Alle Preise inklusive Mehrwertsteuer.",
    "tarif.starterSatz": "Für alle, die keinen Anruf mehr verpassen wollen.",
    "tarif.starterPreis": price(starter, "de"),
    "tarif.imMonatSetup": ["im Monat", setup(`+ ${formatSetupFee("de")} einmalige Setup-Gebühr`)],
    "tarif.starterMenge": "Gesprächszeit für den Alltag",
    "tarif.starterKnopf": "Starter wählen",
    "tarif.proName": ["Pro ", { tag: "small", text: "empfohlen" }],
    "tarif.proSatzKurz": "Für alle, die nie wieder in einer Warteschleife hängen wollen.",
    "tarif.proPreis": price(pro, "de"),
    "tarif.imMonatProSetup": [`im Monat · das sind ${proCentsPerDay} Cent am Tag`, setup(`+ ${formatSetupFee("de")} einmalige Setup-Gebühr`)],
    "tarif.proMenge": `${talkTimeFactor}× so viel Gesprächszeit`,
    "tarif.allesStarter": "Alles aus Starter",
    "tarif.punkt1": "Eigene Telefonnummer für deinen Assistenten",
    "tarif.punkt2": "Ruft im Auftrag deines Assistenten an",
    "tarif.punkt3": "Nimmt deine Anrufe an",
    "tarif.punkt4": "Zusammenfassung zu jedem Anruf",
    "tarif.proKnopf": "Pro wählen",
  },
};
