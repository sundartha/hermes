import assert from "node:assert/strict";
import { test } from "node:test";

import privacyDe from "../../apps/web/src/data/legal/privacy.de.json" with { type: "json" };
import privacyEn from "../../apps/web/src/data/legal/privacy.en.json" with { type: "json" };


const RECHTSTEXTE = Object.freeze({
  de: {
    doc: privacyDe,
    speicherdauer: "Speicherdauer",
    rechte: "Deine Rechte",
    kundenbereich: /Kundenbereich/,
    verneint: /\b(nicht|kein\w*|nie)\b/i,
    frist: /24 Stunden/,
    diagnose: /Diagnose/i,
    sobaldGespeichert: /Zusammenfassung[^.;]*gespeichert|gespeichert[^.;]*Zusammenfassung/,
    geloescht: /gelöscht|löschen/,
    scheitertGleichAbschluss: /fehlschläg\w*[^.;]*beim Abschluss/,
    exportMitProtokoll: /Abruf umfasst[^.;]*Wortprotokoll/,
  },
  en: {
    doc: privacyEn,
    speicherdauer: "Retention period",
    rechte: "Your rights",
    kundenbereich: /customer area/,
    verneint: /\b(not|no|never)\b/i,
    frist: /24 hours/,
    diagnose: /diagnostic/i,
    sobaldGespeichert: /summary[^.;]*(saved|stored)|(saved|stored)[^.;]*summary/,
    geloescht: /deleted|delete/,
    scheitertGleichAbschluss: /fails[^.;]*deleted when the call is completed/,
    exportMitProtokoll: /retrieval covers[^.;]*verbatim record/,
  },
});

function abschnitt(doc, heading) {
  const gefunden = doc.sections.find((section) => section.heading === heading);
  assert.ok(gefunden, `Abschnitt "${heading}" fehlt in der Datenschutzerklaerung`);
  return gefunden.text;
}

function teilsaetze(text) {
  return text.split(/[.;]\s/).map((satz) => satz.trim()).filter(Boolean);
}

for (const [sprache, t] of Object.entries(RECHTSTEXTE)) {
  test(`#8555 K7.1 (${sprache}): Speicherdauer sagt, dass das Wortprotokoll mit dem Speichern der Zusammenfassung geloescht wird, spaetestens 24 Stunden nach Anrufende`, () => {
    const text = abschnitt(t.doc, t.speicherdauer);
    const loeschSatz = teilsaetze(text).find((satz) => t.sobaldGespeichert.test(satz) && t.geloescht.test(satz));
    assert.ok(loeschSatz, `kein Satz sagt, dass das Wortprotokoll geloescht wird, sobald die Zusammenfassung gespeichert ist: ${text}`);
    assert.match(text, t.frist, `die Hoechstfrist von 24 Stunden nach Anrufende fehlt: ${text}`);
  });

  test(`#8555 K7.1 (${sprache}): Speicherdauer verspricht kein Wortprotokoll im Kundenbereich mehr`, () => {
    const text = abschnitt(t.doc, t.speicherdauer);
    const zusagen = teilsaetze(text).filter((satz) => t.kundenbereich.test(satz) && !t.verneint.test(satz));
    assert.deepEqual(zusagen, [], "Satz zeigt das Wortprotokoll nach dem Ende noch im Kundenbereich, das tut Hermes nicht mehr");
  });

  test(`#8555 K7.1 (${sprache}): eine gescheiterte Zusammenfassung loescht das Wortprotokoll nicht beim Abschluss, Hermes holt sie nach`, () => {
    const text = abschnitt(t.doc, t.speicherdauer);
    assert.doesNotMatch(text, t.scheitertGleichAbschluss, "der Text sagt noch, eine gescheiterte Zusammenfassung loesche beim Abschluss");
  });

  test(`#8555 K7.1 (${sprache}): die Auskunft im Dienst wird nicht mehr mit Wortprotokollen beschrieben, der Export liefert keine`, () => {
    const text = abschnitt(t.doc, t.rechte);
    assert.doesNotMatch(text, t.exportMitProtokoll, "der Abruf im Dienst enthaelt fuer beendete Anrufe kein Wortprotokoll mehr");
  });

  test(`#8555 K7.1 (${sprache}): die ganze Datenschutzerklaerung nennt keine Diagnose-Aufbewahrung mehr`, () => {
    const texte = t.doc.sections.map((section) => section.text);
    const treffer = teilsaetze(texte.join("\n")).filter((satz) => t.diagnose.test(satz));
    assert.deepEqual(treffer, []);
  });
}
