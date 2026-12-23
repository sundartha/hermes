import test from "node:test";
import assert from "node:assert/strict";
import privacy from "../../apps/web/src/data/legal/privacy.de.json" with { type: "json" };
import imprint from "../../apps/web/src/data/legal/imprint.de.json" with { type: "json" };
import terms from "../../apps/web/src/data/legal/terms.de.json" with { type: "json" };

const PRIVACY_FILE = "privacy.de.json";
const IMPRINT_FILE = "imprint.de.json";
const TERMS_FILE = "terms.de.json";

const OFFEN_MARKER = "[OFFEN:";
const ASSISTENT_HEADING = "Anbindung an einen KI-Assistenten";
const KEIN_AUDIO_SATZ = "Audio wird über diese Anbindung nie übertragen";

const WIDERLEGTE_AUSSAGEN = Object.freeze([
  "kein Audio der Gesprächspartner",
  "nicht aktiv",
  "vollständige Löschung",
]);

const LEGAL_DOCUMENTS = Object.freeze({
  [PRIVACY_FILE]: privacy,
  [IMPRINT_FILE]: imprint,
  [TERMS_FILE]: terms,
});

function legalDocument(fileName) {
  return LEGAL_DOCUMENTS[fileName];
}

function documentText(doc) {
  const abschnitte = doc.sections.map((section) => `${section.heading}\n${section.text}`);
  return [doc.note ?? "", ...abschnitte].join("\n");
}

function sectionByHeading(doc, heading) {
  return doc.sections.find((section) => section.heading === heading) ?? null;
}

function countOccurrences(haystack, needle) {
  return haystack.split(needle).length - 1;
}

function offenMarkerCount(fileName) {
  return countOccurrences(documentText(legalDocument(fileName)), OFFEN_MARKER);
}

test("Datenschutzerklaerung traegt keine der vor E9 widerlegten Aussagen mehr", () => {
  const text = documentText(legalDocument(PRIVACY_FILE));
  const treffer = WIDERLEGTE_AUSSAGEN.filter((satz) => text.includes(satz));
  assert.deepEqual(treffer, [], `widerlegte Aussage(n) wieder im Text: ${treffer.join(" | ")}`);
});

test("Assistenten-Anbindung hat einen eigenen Abschnitt - mit Wortprotokoll und ohne Audio", () => {
  const abschnitt = sectionByHeading(legalDocument(PRIVACY_FILE), ASSISTENT_HEADING);
  assert.ok(abschnitt, `Abschnitt "${ASSISTENT_HEADING}" fehlt in ${PRIVACY_FILE}`);
  assert.ok(abschnitt.text.includes("Wortprotokoll"), "Abschnitt nennt das Wortprotokoll nicht");
  assert.ok(abschnitt.text.includes(KEIN_AUDIO_SATZ), "Abschnitt sagt nicht, dass kein Audio geht");
});

test("Datenschutzerklaerung nennt beide E-Mail-Dienste: Brevo fuer den Versand, Zoho fuer das Postfach", () => {
  const text = documentText(legalDocument(PRIVACY_FILE));
  assert.deepEqual(
    { brevo: text.includes("Brevo"), zoho: text.includes("Zoho") },
    { brevo: true, zoho: true },
  );
});

test("Datenschutzerklaerung nennt Microsoft/Azure als Unterauftragsverarbeiter auf dem Telnyx-Weg", () => {
  const text = documentText(legalDocument(PRIVACY_FILE));
  assert.ok(
    text.includes("Microsoft"),
    "Microsoft/Azure fehlt als Unterauftragsverarbeiter der Telnyx-Sprachausgabe",
  );
});

test("[abgenommen E9-1] Impressum und AGB tragen keine [OFFEN]-Marke mehr", () => {
  assert.deepEqual(
    { imprint: offenMarkerCount(IMPRINT_FILE), terms: offenMarkerCount(TERMS_FILE) },
    { imprint: 0, terms: 0 },
  );
});

test("[abgenommen E9-2] Datenschutzerklaerung traegt keine [OFFEN]-Marke mehr", () => {
  assert.equal(offenMarkerCount(PRIVACY_FILE), 0);
});
