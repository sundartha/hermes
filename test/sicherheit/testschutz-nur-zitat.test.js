import assert from "node:assert/strict";
import { test } from "node:test";

import { APP, FREIGEBER, ISSUE, ZITAT_ABSCHNITT, issueMitSatz, labelVon, testschutzLauf } from "../helpers/testschutz-lauf.mjs";

const ROT = 1;
const GRUEN = 0;
const NUR_ZITAT = "Der Testschutz gibt bestehende Tests nur über das Zitat des Issue-Satzes frei, nie über ein Label";

function ohneFreigabeZeile(lauf) {
  assert.ok(!lauf.zeilen.some((zeile) => zeile.includes("freigegeben von")), `${NUR_ZITAT}; Ausgabe:\n${lauf.ausgabe}`);
}

for (const login of FREIGEBER) {
  test(`Label verhalten-geaendert von ${login} ohne Zitat-Abschnitt: Testschutz bleibt rot`, () => {
    const lauf = testschutzLauf({ mitCode: true, ereignisse: [labelVon(login)] });
    assert.equal(lauf.status, ROT, `${NUR_ZITAT}; Ausgabe:\n${lauf.ausgabe}`);
    ohneFreigabeZeile(lauf);
  });
}

test("Label verhalten-geaendert der Prüfer-App auf einem reinen Test-PR ohne Zitat: Testschutz bleibt rot", () => {
  const lauf = testschutzLauf({ ereignisse: [labelVon(APP)] });
  assert.equal(lauf.status, ROT, `${NUR_ZITAT}; Ausgabe:\n${lauf.ausgabe}`);
  ohneFreigabeZeile(lauf);
});

test("Rot wegen geänderter bestehender Tests: der Hinweis nennt nur den Zitat-Weg mit Refs, Closes und Teil von #N", () => {
  const lauf = testschutzLauf({ ereignisse: [labelVon("Antonio20045")] });
  const hinweis = lauf.zeilen.filter((zeile) => zeile.includes("Geänderte bestehende Testerwartung")).join("\n");
  assert.equal(lauf.status, ROT, `${NUR_ZITAT}; Ausgabe:\n${lauf.ausgabe}`);
  assert.match(hinweis, /Refs/, `Der Hinweis nennt Refs; Ausgabe:\n${lauf.ausgabe}`);
  assert.match(hinweis, /Closes/, `Der Hinweis nennt Closes; Ausgabe:\n${lauf.ausgabe}`);
  assert.match(hinweis, /Teil von #N/, `Der Hinweis nennt Teil von #N; Ausgabe:\n${lauf.ausgabe}`);
  assert.doesNotMatch(lauf.ausgabe, /verhalten-geaendert/, `Der Hinweis nennt das Label nicht mehr; Ausgabe:\n${lauf.ausgabe}`);
});

test("Label und gültiges Zitat zugleich: das Zitat entscheidet, nicht das Label", () => {
  const lauf = testschutzLauf({ prText: `Refs #${ISSUE}\n\n${ZITAT_ABSCHNITT}`, issues: issueMitSatz(), ereignisse: [labelVon("Antonio20045")] });
  assert.equal(lauf.status, GRUEN, lauf.ausgabe);
  assert.ok(lauf.zeilen.includes(`Testschutz: Änderung bestehender Tests durch Issue-Zitat belegt (#${ISSUE})`), `${NUR_ZITAT}; Ausgabe:\n${lauf.ausgabe}`);
  ohneFreigabeZeile(lauf);
});

for (const verknuepfung of ["Refs", "Closes", "Teil von"]) {
  test(`Zwischen- oder Schlusshäppchen mit ${verknuepfung} #N und gültigem Zitat: Testschutz grün`, () => {
    const lauf = testschutzLauf({ mitCode: true, prText: `${verknuepfung} #${ISSUE}\n\n${ZITAT_ABSCHNITT}`, issues: issueMitSatz() });
    assert.equal(lauf.status, GRUEN, lauf.ausgabe);
    assert.ok(lauf.zeilen.includes(`Testschutz: Änderung bestehender Tests durch Issue-Zitat belegt (#${ISSUE})`), lauf.ausgabe);
  });
}

test("Zitat aus einem Issue ohne Schreibrecht des Autors: Testschutz rot, auch mit Label", () => {
  const lauf = testschutzLauf({ prText: `Refs #${ISSUE}\n\n${ZITAT_ABSCHNITT}`, issues: issueMitSatz("mallory"), rechte: { mallory: "read" }, ereignisse: [labelVon("Antonio20045")] });
  assert.equal(lauf.status, ROT, `${NUR_ZITAT}; Ausgabe:\n${lauf.ausgabe}`);
  ohneFreigabeZeile(lauf);
});

test("Bestehende Tests nur ergänzt: Testschutz grün ohne Zitat", () => {
  const lauf = testschutzLauf({ bestehendGeaendert: false });
  assert.equal(lauf.status, GRUEN, lauf.ausgabe);
  assert.ok(lauf.zeilen.includes("Testschutz: bestehende Tests nur ergänzt."), lauf.ausgabe);
});
