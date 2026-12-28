import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";

import { entwurfsvermerkeIn } from "../helpers/entwurfsvermerke.js";
import { bilder, liesHtml, ohneKopfdaten, sichtbareZeilen, woerter } from "../helpers/mail-html.js";
import { aboAngelegt, gekauftesAbo, mitHermes } from "../helpers/vertragsbestaetigung-ablauf.js";
import { pruefeBelehrung, pruefeAgb, teileDerMail } from "../helpers/vertragsbestaetigung-teile.js";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const ABGESCHLOSSEN_S = Date.UTC(2026, 11, 24, 12, 0) / 1000;
const GMAIL_SCHNEIDET_AB_BYTES = 100_000;
const BILDER_ADRESSE = "https://sundartha.com/mail/";
const FIRMA = "Sundartha UG (haftungsbeschränkt)";
const BILDER_ORDNER = new URL("../../apps/web/public/mail/", import.meta.url);

const MAILS = [
  {
    sprache: "de",
    titel: "Dein Vertrag mit Hermes.",
    schild: ["SOKRATES", "Wusste, dass er nichts weiß. Las deshalb auch die AGB."],
    vorschau: "Dein Abo läuft. Hier ist alles, was wir vereinbart haben.",
    knopf: "Zum Kundenbereich",
    letzterAbschnitt: "Schlussbestimmungen",
  },
  {
    sprache: "en",
    titel: "Your Hermes contract.",
    schild: ["SOCRATES", "Knew that he knew nothing. So he read the terms."],
    vorschau: "Your subscription is running. Here is everything we agreed.",
    knopf: "Go to your account",
    letzterAbschnitt: "Final provisions",
  },
];

async function bestaetigung(t, sprache) {
  const abo = gekauftesAbo({ sprache, tarif: "business", abgeschlossen: ABGESCHLOSSEN_S });
  let mails;
  await mitHermes(t, { abos: [abo] }, async (hermes) => {
    assert.equal((await hermes.sende(aboAngelegt(abo))).status, HTTP_OK, "Stripe bekommt 200");
    await hermes.kundenmailLauf();
    mails = hermes.mailsAnKunden();
  });
  assert.equal(mails.length, 1, "genau eine Vertragsbestätigung an die Kontoadresse");
  return mails[0];
}

for (const { sprache, titel, schild, vorschau, knopf, letzterAbschnitt } of MAILS) {
  test(`Vertragsbestätigung als HTML (${sprache}): sie zeigt dieselben Angaben wie die Textfassung, bleibt ohne Bilder vollständig und wird von Gmail nicht abgeschnitten`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const mail = await bestaetigung(t, sprache);
    assert.equal(typeof mail.html, "string", "die Vertragsbestätigung geht nur als Text hinaus, die HTML-Fassung fehlt");

    await t.test("jede Angabe der Textfassung ist im HTML sichtbar, in derselben Reihenfolge und ohne Zusatz", () => {
      const { belehrung, agb } = teileDerMail(mail.text, sprache);
      pruefeBelehrung(belehrung, sprache);
      pruefeAgb(agb, sprache);
      assert.ok(mail.text.startsWith(`${titel}\n`), "Testaufbau: die Textfassung beginnt mit der Überschrift");
      const angaben = woerter(mail.text.slice(titel.length));
      assert.deepEqual(woerter(sichtbareZeilen(mail).join("\n")).slice(-angaben.length), angaben);
    });

    await t.test("weder Text noch HTML enthält einen Entwurfsvermerk oder nennt die Gesellschaft „in Gründung“", () => {
      const vermerke = { text: entwurfsvermerkeIn(mail.text), html: entwurfsvermerkeIn(sichtbareZeilen(mail).join("\n")) };
      assert.deepEqual(vermerke, { text: [], html: [] });
    });

    await t.test(`die AGB enden in Text und HTML mit „${letzterAbschnitt}“, danach kommt die Fußzeile`, () => {
      const { agb } = teileDerMail(mail.text, sprache);
      const letzterAbsatz = agb.split(/\n{2,}/).at(-1);
      const [ueberschrift, ...absaetze] = letzterAbsatz.split("\n");
      assert.equal(ueberschrift, letzterAbschnitt, "Textfassung");
      const zeilen = sichtbareZeilen(mail);
      const ab = zeilen.lastIndexOf(letzterAbschnitt);
      assert.notEqual(ab, -1, `„${letzterAbschnitt}“ steht im HTML`);
      const danach = zeilen[ab + 1 + absaetze.length];
      assert.ok(danach?.startsWith(FIRMA), `im HTML steht jeder Absatz für sich, dann folgt die Fußzeile, nicht „${danach}“`);
    });

    await t.test("im Kopf stehen Überschrift und Schild als Text", () => {
      const zeilen = sichtbareZeilen(mail);
      const erwartet = [titel, ...schild];
      const ab = zeilen.indexOf(titel);
      assert.deepEqual(zeilen.slice(ab, ab + erwartet.length), erwartet);
    });

    await t.test("im Posteingang erscheint hinter dem Betreff der Vorschausatz", () => {
      assert.equal(liesHtml({ html: ohneKopfdaten(mail.html) }).zeilen[0], vorschau);
    });

    await t.test("die Sprache der Mail ist für Vorleseprogramme angegeben", () => {
      assert.equal(liesHtml(mail).sprache, sprache);
    });

    await t.test("alle Bilder sind Schmuck mit leerem alt und liegen auf der Website", () => {
      const gefunden = bilder(mail);
      assert.ok(gefunden.some(({ adresse }) => adresse === `${BILDER_ADRESSE}bueste-socrates.png`), "die Büste des Sokrates ist zu sehen");
      for (const { adresse, alt } of gefunden) {
        assert.equal(alt, "", `${adresse} hat ein leeres alt`);
        assert.ok(adresse?.startsWith(BILDER_ADRESSE), `${adresse} liegt unter ${BILDER_ADRESSE}`);
        assert.ok(existsSync(new URL(adresse.slice(BILDER_ADRESSE.length), BILDER_ORDNER)), `${adresse} gibt es auf der Website`);
      }
    });

    await t.test("der Knopf führt zum Kundenbereich", () => {
      const ziele = liesHtml(mail).links.filter(({ beschriftung }) => beschriftung === knopf).map(({ ziel }) => ziel);
      assert.deepEqual(ziele, ["https://app.sundartha.com/app"]);
      assert.ok(!mail.html.includes("https://sundartha.com/app"), "kein Link führt mehr auf die Fehlerseite https://sundartha.com/app");
    });

    await t.test("das HTML ist kleiner als 100.000 Bytes", () => {
      const bytes = Buffer.byteLength(mail.html, "utf8");
      assert.ok(bytes < GMAIL_SCHNEIDET_AB_BYTES, `${bytes} Bytes, Gmail schneidet längere Mails ab`);
    });
  });
}
