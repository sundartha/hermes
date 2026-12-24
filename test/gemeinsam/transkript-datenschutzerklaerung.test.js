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

const BEIM_ANBIETER = Object.freeze({
  de: {
    ...RECHTSTEXTE.de,
    anbieter: /Anbieter der Gesprächs-Plattform/,
    loeschen: /lösch/i,
    wenigeMinuten: /wenige\w* Minuten/i,
    inDerRegel: /in der Regel|normalerweise|üblicherweise/i,
    kosten: /Kosten/,
    einTag: /\b(ein(en|em|es)?|1) Tag(es)?\b/i,
    aeltere: /Umstellung|älter|früher/i,
    nochDort: /\bnoch\b/i,
    anfrage: /Anfrage/,
    alterStand: /unbegrenzt|Wert -1|keine automatische Löschung|automatische Löschung findet[^.;]*nicht statt|nicht automatisch gelöscht/i,
    messungAufbewahrung: /(Aufbewahrung|Speicherdauer)[^.;]*20\. September|20\. September[^.;]*(Aufbewahrung|Speicherdauer)/,
  },
  en: {
    ...RECHTSTEXTE.en,
    anbieter: /provider of the conversation platform/,
    loeschen: /delet/i,
    wenigeMinuten: /(a )?few minutes/i,
    inDerRegel: /usually|generally|normally|typically|as a rule/i,
    kosten: /\bcosts?\b/i,
    einTag: /\b(one|1|a)[ -]day\b/i,
    aeltere: /change|switch|older|earlier/i,
    nochDort: /\bstill\b|\bremain/i,
    anfrage: /request/i,
    alterStand: /unlimited|value -1|no automatic deletion|not (currently )?(automatically )?deleted? (them )?automatically/i,
    messungAufbewahrung: /retention[^.;]*20 September|20 September[^.;]*retention/i,
  },
});

const SATZENDE = /(?<!\b\d{1,2})\.\s/;
const saetze = (text) => text.split(SATZENDE).map((satz) => satz.trim()).filter(Boolean);

function anbieterTeil(t) {
  const text = abschnitt(t.doc, t.speicherdauer);
  const start = text.search(t.anbieter);
  assert.ok(start >= 0, `"${t.speicherdauer}" nennt den Anbieter der Gespraechs-Plattform nicht: ${text}`);
  return text.slice(start);
}

for (const [sprache, t] of Object.entries(BEIM_ANBIETER)) {
  test(`#8556 (${sprache}): Speicherdauer sagt, dass Hermes das Gespraech beim Anbieter der Gespraechs-Plattform nach dem Lesen der Kosten loescht, in der Regel wenige Minuten nach dem Ende`, () => {
    const teil = anbieterTeil(t);
    const loeschSatz = saetze(teil).find((satz) => t.loeschen.test(satz) && t.wenigeMinuten.test(satz));
    assert.ok(loeschSatz, `kein Satz sagt, dass das Gespraech beim Anbieter wenige Minuten nach dem Ende geloescht wird: ${teil}`);
    assert.match(loeschSatz, t.inDerRegel, "die Frist gilt nur in der Regel, ein gescheitertes Loeschen wird spaeter wiederholt");
    assert.match(teil, t.kosten, "es fehlt, dass erst nach dem Lesen der Kosten geloescht wird");
  });

  test(`#8556 (${sprache}): Speicherdauer nennt die Aufbewahrung von einem Tag beim Anbieter der Gespraechs-Plattform`, () => {
    assert.match(anbieterTeil(t), t.einTag);
  });

  test(`#8556 (${sprache}): Speicherdauer sagt, dass aeltere Gespraeche beim Anbieter noch liegen koennen und auf Anfrage geloescht werden`, () => {
    const teil = anbieterTeil(t);
    assert.ok(saetze(teil).some((satz) => t.aeltere.test(satz) && t.nochDort.test(satz)), `kein Satz sagt, dass Gespraeche von vor der Umstellung dort noch liegen koennen: ${teil}`);
    assert.ok(saetze(teil).some((satz) => t.anfrage.test(satz) && t.loeschen.test(satz)), `kein Satz sagt, dass sie auf Anfrage geloescht werden: ${teil}`);
  });

  test(`#8556 (${sprache}): "${t.rechte}" nennt das Loeschen von Hand beim Anbieter nur fuer aeltere Gespraeche, sonst widerspricht es der Speicherdauer`, () => {
    const anbieterSaetze = saetze(abschnitt(t.doc, t.rechte)).filter((satz) => t.anbieter.test(satz));
    assert.ok(anbieterSaetze.length > 0, "der Weg zum Loeschen aelterer Gespraeche beim Anbieter fehlt");
    const ohneEinschraenkung = anbieterSaetze.filter((satz) => !t.aeltere.test(satz) && !t.nochDort.test(satz));
    assert.deepEqual(ohneEinschraenkung, [], "der Satz klingt, als wuerden alle Gespraeche beim Anbieter nur von Hand geloescht");
  });

  test(`#8556 (${sprache}): die Datenschutzerklaerung nennt die Aufbewahrung beim Anbieter nicht mehr als unbegrenzt, ohne Loeschung oder am 20. September gemessen`, () => {
    const abschnitte = t.doc.sections.map((section) => section.text);
    const text = [t.doc.note ?? "", ...abschnitte].join("\n");
    const alt = saetze(text).filter((satz) => t.alterStand.test(satz) && !t.aeltere.test(satz));
    assert.deepEqual(alt, [], "alter Stand steht noch als heutiger Stand im Text");
    assert.doesNotMatch(text, t.messungAufbewahrung, "die Messung vom 20. September gilt nur noch fuer den Audio-Mitschnitt");
  });
}
