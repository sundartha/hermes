import assert from "node:assert/strict";
import { test } from "node:test";

import { BEGRUESSUNG_BESTAND, LOCALES } from "../../src/i18n/locales.ts";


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

const KOPF_EN = "Hello, this is Hermes.";
const MIT_NAME_EN = "I am the AI assistant of {owner}, and I will summarise this conversation for {name}.";
const OHNE_NAME_EN = "I am the AI assistant of {owner}, and I will summarise this conversation for the person I represent.";
const mitSaetzen = (texte, ersetzt) => ({ ...texte, ...ersetzt });
const { de: DE, fr: FR } = BEGRUESSUNG_BESTAND.vorbefuellt;

const BRAUCHBAR = [
  ["vorbefuelltes Deutsch", DE, true],
  ["vorbefuelltes Franzoesisch", FR, true],
  ["Satz 1 fragt vor dem KI-Satz", mitSaetzen(DE, { [KOPF_EN]: "Hallo, hier ist Hermes, haben Sie kurz Zeit?" }), false],
  [
    "KI-Satz beginnt mit dem Auftraggeber (ja)",
    mitSaetzen(DE, {
      [KOPF_EN]: "こんにちは、Hermesです。",
      [MIT_NAME_EN]: "{owner}のAIアシスタントです。{name}さんのためにこの会話を要約します。",
      [OHNE_NAME_EN]: "{owner}のAIアシスタントです。依頼人のためにこの会話を要約します。",
    }),
    true,
  ],
  [
    "Vorname steht vor dem Auftraggeber (ja)",
    mitSaetzen(DE, {
      [KOPF_EN]: "こんにちは、Hermesです。",
      [MIT_NAME_EN]: "{name}さんのために、{owner}のAIアシスタントがこの会話を要約します。",
      [OHNE_NAME_EN]: "{owner}のAIアシスタントです。依頼人のためにこの会話を要約します。",
    }),
    true,
  ],
];

for (const [fall, texte, erwartet] of BRAUCHBAR) {
  test(`Begrüßungstexte ${fall}: ${erwartet ? "brauchbar" : "unbrauchbar"} für den KI-Hinweis vor der ersten Frage`, () => {
    assert.equal(BEGRUESSUNG_BESTAND.brauchbar(texte), erwartet);
  });
}
