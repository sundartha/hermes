import assert from "node:assert/strict";
import { test } from "node:test";

import { drittEroeffnung } from "../../src/i18n/eroeffnung.ts";
import { LOCALES } from "../../src/i18n/locales.ts";


const WORTLAUT = {
  de: {
    offenlegung: "Guten Tag, hier spricht ein KI-Assistent im Auftrag von Anna. Das Gespräch wird für meinen Auftraggeber zusammengefasst.",
    ohneName: "Guten Tag, hier spricht ein KI-Assistent im Auftrag von meinem Auftraggeber. Das Gespräch wird für meinen Auftraggeber zusammengefasst.",
    ersatz: "meinem Auftraggeber",
    mailbox: "Ich hinterlasse diese Nachricht, weil niemand abgehoben hat. X. Ich versuche es später noch einmal. Auf Wiederhören.",
  },
  en: {
    offenlegung: "Hello, this is an AI assistant calling on behalf of Anna. This conversation will be summarised for the person I represent.",
    ohneName: "Hello, this is an AI assistant calling on behalf of its owner. This conversation will be summarised for the person I represent.",
    ersatz: "its owner",
    mailbox: "I am leaving this message because nobody picked up. X. I will try again later. Goodbye.",
  },
  fr: {
    offenlegung: "Bonjour, ceci est un assistant IA mandaté par Anna. Cette conversation sera résumée pour mon mandant.",
    ohneName: "Bonjour, ceci est un assistant IA mandaté par mon mandant. Cette conversation sera résumée pour mon mandant.",
    ersatz: "mon mandant",
    mailbox: "Je laisse ce message parce que personne n'a décroché. X. Je réessaierai plus tard. Au revoir.",
  },
};

for (const [sprache, erwartet] of Object.entries(WORTLAUT)) {
  test(`Begrüßung ${sprache}: Offenlegung und Mailbox klingen wortgleich wie bisher, Leerzeichen um den Namen ändern nichts`, () => {
    const locale = LOCALES[sprache];
    assert.deepEqual(
      {
        offenlegung: locale.disclosure("Anna"),
        ohneName: locale.disclosure(""),
        nameMitLeerzeichen: locale.disclosure("  Anna "),
        nurLeerzeichen: locale.disclosure("   "),
        ersatz: locale.disclosureOwnerFallback,
        mailbox: locale.voicemailBody("X."),
      },
      {
        ...erwartet,
        nameMitLeerzeichen: erwartet.offenlegung,
        nurLeerzeichen: erwartet.ohneName,
      },
    );
  });
}

const DRITT_ANLASS = "Termin vereinbaren.";
const DRITT_WORTLAUT = {
  de: {
    pflichtsatz: "Hallo, hier ist Hermes. Termin vereinbaren – ich bin der KI-Assistent von Max Mustermann",
    mitName: ", und ich fasse das Gespräch für Erika zusammen.",
    ohneName: ", und ich fasse das Gespräch für meinen Auftraggeber zusammen.",
  },
  en: {
    pflichtsatz: "Hello, this is Hermes. Termin vereinbaren – I am the AI assistant of Max Mustermann",
    mitName: ", and I will summarise this conversation for Erika.",
    ohneName: ", and I will summarise this conversation for the person I represent.",
  },
  fr: {
    pflichtsatz: "Bonjour, ici Hermes. Termin vereinbaren – je suis l'assistant IA de Max Mustermann",
    mitName: ", et je résume cette conversation pour Erika.",
    ohneName: ", et je résume cette conversation pour mon mandant.",
  },
};

for (const [sprache, erwartet] of Object.entries(DRITT_WORTLAUT)) {
  test(`Eröffnung an Dritte ${sprache}: erster Satz mit und ohne Vornamen des Auftraggebers klingt wortgleich wie bisher`, () => {
    const eroeffnung = (firstName) =>
      drittEroeffnung({ language: sprache, ownerName: "Max Mustermann", firstName, reason: DRITT_ANLASS });
    assert.deepEqual(
      { mitName: eroeffnung("Erika"), ohneName: eroeffnung("") },
      {
        mitName: { text: `${erwartet.pflichtsatz}${erwartet.mitName}`, pflichtsatz: erwartet.pflichtsatz },
        ohneName: { text: `${erwartet.pflichtsatz}${erwartet.ohneName}`, pflichtsatz: erwartet.pflichtsatz },
      },
    );
  });
}
