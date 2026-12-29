import test from "node:test";
import assert from "node:assert/strict";
import privacy from "../../apps/web/src/data/legal/privacy.de.json" with { type: "json" };
import imprint from "../../apps/web/src/data/legal/imprint.de.json" with { type: "json" };
import terms from "../../apps/web/src/data/legal/terms.de.json" with { type: "json" };
import privacyEn from "../../apps/web/src/data/legal/privacy.en.json" with { type: "json" };

const PRIVACY_FILE = "privacy.de.json";
const IMPRINT_FILE = "imprint.de.json";
const TERMS_FILE = "terms.de.json";

const OFFEN_MARKER = "[OFFEN:";

const LEGAL_DOCUMENTS = Object.freeze({ [PRIVACY_FILE]: privacy, [IMPRINT_FILE]: imprint, [TERMS_FILE]: terms });

function legalDocument(fileName) {
  return LEGAL_DOCUMENTS[fileName];
}

function documentText(doc) {
  const abschnitte = doc.sections.map((section) => `${section.heading}\n${section.text}`);
  return [doc.note ?? "", ...abschnitte].join("\n");
}

function countOccurrences(haystack, needle) {
  return haystack.split(needle).length - 1;
}

function offenMarkerCount(fileName) {
  return countOccurrences(documentText(legalDocument(fileName)), OFFEN_MARKER);
}

test("Datenschutzerklaerung nennt beide E-Mail-Dienste: Brevo fuer den Versand, Zoho fuer das Postfach", () => {
  for (const [sprache, doc] of Object.entries({ de: privacy, en: privacyEn })) {
    for (const dienst of ["Brevo", "Zoho"]) {
      assert.ok(documentText(doc).includes(`- **${dienst}**`), `${dienst} fehlt unter den Empfaengern (${sprache})`);
    }
  }
});

test("Datenschutzerklaerung nennt Microsoft/Azure als Unterauftragsverarbeiter auf dem Telnyx-Weg", () => {
  const text = documentText(legalDocument(PRIVACY_FILE));
  assert.ok(text.includes("Microsoft"), "Microsoft/Azure fehlt als Unterauftragsverarbeiter der Telnyx-Sprachausgabe");
});

test("Impressum und AGB tragen keine [OFFEN]-Marke mehr", () => {
  assert.deepEqual(
    { imprint: offenMarkerCount(IMPRINT_FILE), terms: offenMarkerCount(TERMS_FILE) },
    { imprint: 0, terms: 0 },
  );
});

test("Datenschutzerklaerung traegt keine [OFFEN]-Marke mehr", () => {
  assert.equal(offenMarkerCount(PRIVACY_FILE), 0);
});

const NACHSCHLAGEN_ABSCHNITT = Object.freeze({
  de: { doc: privacy, anfang: "- **Exa**", nurAusgehend: /ausgehend/i },
  en: { doc: privacyEn, anfang: "- **Exa**", nurAusgehend: /outbound/i },
});

function exaPassage(doc, anfang) {
  const text = documentText(doc);
  const start = text.indexOf(anfang);
  if (start < 0) return null;
  const ende = text.indexOf("\n", start);
  return text.slice(start, ende < 0 ? undefined : ende);
}

for (const [sprache, { doc, anfang, nurAusgehend }] of Object.entries(NACHSCHLAGEN_ABSCHNITT)) {
  test(`Datenschutzerklaerung (${sprache}, #8549): der Abschnitt zu Exa beschraenkt das Nachschlagen nicht auf ausgehende Gespraeche`, () => {
    const passage = exaPassage(doc, anfang);
    assert.ok(passage, `Abschnitt "${anfang}" fehlt`);
    assert.doesNotMatch(passage, nurAusgehend, `Exa-Abschnitt nennt nur ausgehende Gespraeche: ${passage}`);
  });
}
