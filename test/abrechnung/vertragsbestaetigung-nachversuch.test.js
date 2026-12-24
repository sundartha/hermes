import assert from "node:assert/strict";
import { test } from "node:test";

import { KAUF, aboAngelegt, gekauftesAbo, mitHermes } from "../helpers/vertragsbestaetigung-ablauf.js";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const ABGESCHLOSSEN_S = Date.UTC(2026, 11, 24, 10, 0) / 1000;
const NEUE_ADRESSE = "neu@vertrag-kauf.invalid";
const RESERVIERUNG_ABGELAUFEN_SQL = "UPDATE kundenmail SET zustellung_ab = zustellung_ab - interval '6 minutes' WHERE tenant_id = $1";

async function kaufMitGescheitertemErstversand(hermes) {
  hermes.brevoLehntNaechsteAb(1);
  const antwort = await hermes.sende(aboAngelegt(gekauftesAbo({ abgeschlossen: ABGESCHLOSSEN_S })));
  await hermes.kundenmailLaufOhneWarten();
  await hermes.warteBisGilt(async () => {
    const zeilen = await hermes.zeilen();
    return hermes.anbieter.abgelehnt.length === 1 && zeilen.length === 1 && zeilen[0].text !== null;
  });
  const [zeile] = await hermes.zeilen();
  return { antwort, zeile };
}

test("Vertragsbestätigung: scheitert der erste Versand an Brevo (500), ist die Mail mit Kontoadresse und Text gespeichert und offen, und der Kauf gilt trotzdem", { timeout: ZEITGRENZE_MS }, async (t) => {
  t.mock.method(console, "error", () => {});
  await mitHermes(t, { abos: [gekauftesAbo({ abgeschlossen: ABGESCHLOSSEN_S })] }, async (hermes) => {
    const { antwort, zeile } = await kaufMitGescheitertemErstversand(hermes);

    assert.equal(antwort.status, HTTP_OK, "Stripe bekommt 200");
    assert.equal(await hermes.kontoStatus(), "active", "das Konto ist freigeschaltet");
    assert.equal(hermes.anbieter.mails.length, 0, "Brevo hat keine Mail angenommen");
    assert.equal(zeile.empfaenger, KAUF.mail, "gespeichert ist die Kontoadresse zur Zeit des Versuchs");
    assert.ok(zeile.text?.trim(), "der Text der Vertragsbestätigung ist gespeichert");
    assert.equal(zeile.versendet_at, null, "die Mail gilt nicht als versendet");
  });
});

test("Vertragsbestätigung: ein Nachversuch nach geänderter Kontoadresse schickt genau den gespeicherten Text an die ursprüngliche Adresse und nichts an die neue", { timeout: ZEITGRENZE_MS }, async (t) => {
  t.mock.method(console, "error", () => {});
  await mitHermes(t, { abos: [gekauftesAbo({ abgeschlossen: ABGESCHLOSSEN_S })] }, async (hermes) => {
    const { zeile: gespeichert } = await kaufMitGescheitertemErstversand(hermes);
    assert.ok(gespeichert.text?.trim(), "Testaufbau: nach dem gescheiterten Versuch ist ein Text gespeichert");

    await hermes.kontoadresseAendern(NEUE_ADRESSE);
    await hermes.db.query(RESERVIERUNG_ABGELAUFEN_SQL, [KAUF.tenant]);
    await hermes.kundenmailLauf();

    const mails = hermes.anbieter.mails;
    assert.equal(
      mails.filter((mail) => mail.to.includes(NEUE_ADRESSE)).length,
      0,
      "an die neue Adresse geht keine Mail: der Nachversuch nimmt die gespeicherte Adresse",
    );
    assert.deepEqual(
      mails.map((mail) => mail.to),
      [[KAUF.mail]],
      "genau eine Mail geht hinaus, an die ursprünglich gespeicherte Adresse",
    );
    assert.equal(mails[0].text, gespeichert.text, "der verschickte Text ist genau der gespeicherte");
    const [zeile] = await hermes.zeilen();
    assert.notEqual(zeile.versendet_at, null, "die Mail gilt jetzt als versendet");
    assert.equal(zeile.text, gespeichert.text, "der gespeicherte Text bleibt unverändert");
  });
});
