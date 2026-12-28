import assert from "node:assert/strict";
import { test } from "node:test";

import { afterGreeting, LOCALES } from "../../src/i18n/locales.ts";
import { storeOpsFacade } from "../helpers.js";

const SPRACHEN = ["de", "en", "fr"];

const BESITZER = {
  de: ["Hey, hier ist Hermes, dein KI-Assistent.", "Wie kann ich dir helfen?"],
  en: ["Hey, it's Hermes, your AI assistant.", "How can I help you?"],
  fr: ["Salut, c'est Hermes, ton assistant IA.", "Comment je peux t'aider ?"],
};

for (const sprache of SPRACHEN) {
  test(`Eröffnung ${sprache}: Begrüßung des Besitzers steht wörtlich fest und braucht einen echten Vornamen`, () => {
    const [satz, frage] = BESITZER[sprache];
    const locale = LOCALES[sprache];
    assert.equal(locale.ownerOpening(" Jo "), satz);
    assert.equal(locale.ownerOpening("  "), "");
    assert.equal(locale.ownerOpening("{{vorname"), "");
    assert.equal(locale.inboundEroeffnungOwner("Jo"), `${satz} ${frage}`);
    assert.equal(locale.inboundEroeffnungOwner(""), "");
  });
}

test("Eröffnung: Anlass wird kleingeschrieben außer bei I", () => {
  assert.deepEqual(["", "Ich", "I am", "Idee", "Idea"].map(afterGreeting), ["", "ich", "I am", "idee", "idea"]);
});

const STATUS = {
  de: ["T (Status: failed, Grund: die Leitung war besetzt)", "T (Status: failed)", "T (Status: failed, Grund: die Verbindung kam nicht zustande)"],
  en: ["T (status: failed, reason: the line was busy)", "T (status: failed)", "T (status: failed, reason: the connection could not be established)"],
  fr: ["T (statut : failed, motif : la ligne était occupée)", "T (statut : failed)", "T (statut : failed, motif : la connexion n'a pas pu être établie)"],
};

for (const sprache of SPRACHEN) {
  test(`Statuszeile ${sprache}: bekannter Grund nennt den Satz, unbekannter und fehlender Grund bleiben ohne`, () => {
    const body = LOCALES[sprache].postCall.statusBody;
    assert.deepEqual(
      [body("T", "failed", "busy"), body("T", "failed", "zzz"), body("T", "failed", "failed:x")],
      STATUS[sprache],
    );
    assert.equal(body("T", "failed", null), STATUS[sprache][1]);
    assert.equal(body("T", "failed", "toString"), STATUS[sprache][1]);
  });
}

test("Transkript und Zusammenfassung speichern keine Klammer-Tags, ein Eintrag ohne Text bleibt leer", () => {
  const anruf = { id: "c1", transcript: [], summary: "" };
  const state = { calls: [anruf] };
  const speicher = storeOpsFacade(state);
  speicher.addTranscript("c1", "agent", " Hallo [warm] Welt [x]\n");
  speicher.addTranscript("c1", "agent", null);
  speicher.addTranscript("c1", "agent", undefined);
  speicher.addTranscript("c1", "agent", 5);
  assert.deepEqual(anruf.transcript.map((z) => z.text), ["Hallo Welt", "", "", "5"]);
  speicher.recordProviderCallResult("c1", { summary: "Termin [freundlich] steht" });
  assert.equal(anruf.summary, "Termin steht");
  speicher.recordProviderCallResult("c1", { summary: "" });
  assert.equal(anruf.summary, "");
});

const ERGEBNISFELDER = ["summary", "reached", "counterparty_answer", "kind", "text", "quote", "next_steps", "who", "what", "until"];

for (const sprache of SPRACHEN) {
  test(`Zusammenfassung ${sprache}: die Anweisung nennt dem Modell alle Felder, aus denen Hermes das Ergebnis liest`, () => {
    const anweisung = LOCALES[sprache].summarySystem("Jonas Beispiel");
    assert.deepEqual(ERGEBNISFELDER.filter((feld) => anweisung.includes(`"${feld}"`)), ERGEBNISFELDER);
  });
}
