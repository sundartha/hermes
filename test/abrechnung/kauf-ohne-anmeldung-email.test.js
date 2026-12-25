import assert from "node:assert/strict";
import { test } from "node:test";

import { bestehendesKonto, EMAIL, FREMDE_KONTEN, KUNDE, WORKOS_AUSFAELLE } from "../helpers/kauf-ohne-anmeldung-faelle.js";
import { WORKOS_VERWALTUNG_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { mitHermes } from "../helpers/kauf-ohne-anmeldung.js";

const ZEITGRENZE = { timeout: 120_000 };
const HTTP_OK = 200;

const kurz = ({ status, koerper }) => ({ status, koerper });
const BEREIT = { status: HTTP_OK, koerper: { bereit: true } };
const KONTO_VORHANDEN = { status: 409, koerper: { error: "account_exists" } };
const ABGELAUFEN = { status: 409, koerper: { error: "checkout_expired" } };
const EMAIL_UNGUELTIG = { status: 400, koerper: { error: "email_invalid" } };
const NICHT_PRUEFBAR = { status: 503, koerper: { error: "account_check_unavailable" } };

function nichtFreigegeben(hermes) {
  const { sitzungen } = hermes.anbieter.stripe;
  const zugestimmt = sitzungen.filter(({ metadata }) => metadata.zustimmung_am);
  assert.deepEqual(zugestimmt, [], "Hermes hält keine Zustimmung fest und gibt den Kauf nicht frei");
}

for (const [wem, vorbereiten] of FREMDE_KONTEN) {
  test(`Gehört die eingetippte E-Mail ${wem}, sagt Hermes das vor der Zahlung, in jeder Schreibweise und ohne den Besucher anzumelden`, ZEITGRENZE, async (t) => {
    await mitHermes(t, async (hermes) => {
      await vorbereiten(hermes);
      const vorher = await hermes.bestand();
      const browser = hermes.neuerBrowser();
      await browser.oeffneKasse();

      for (const email of [EMAIL, ` ${EMAIL.toUpperCase()} `]) {
        const antwort = await browser.drueckeKnopf({ email });
        assert.deepEqual(kurz(antwort), KONTO_VORHANDEN, `eingetippt als „${email}“`);
        assert.deepEqual(antwort.setCookie.filter((zeile) => zeile.startsWith("__Host-session=")), [], "eine eingetippte E-Mail meldet niemanden an");
      }
      nichtFreigegeben(hermes);
      assert.deepEqual(await hermes.bestand(), vorher, "am vorhandenen Konto ändert sich nichts");
    });
  });
}

test("Ist das frühere Konto zu einer E-Mail geschlossen und der Nutzer bei WorkOS gelöscht, kann sie wieder kaufen", ZEITGRENZE, async (t) => {
  await mitHermes(t, async (hermes) => {
    const { nutzer, mandant } = await bestehendesKonto(hermes);
    await hermes.db.query("UPDATE tenant SET status = 'closed' WHERE id = $1", [mandant]);
    hermes.anbieter.workos.vergessen(nutzer.id);
    const browser = hermes.neuerBrowser();
    await browser.oeffneKasse();

    assert.deepEqual(kurz(await browser.drueckeKnopf({ email: EMAIL })), BEREIT);
  });
});

for (const [fall, email] of [
  ["keine E-Mail", undefined],
  ["eine leere E-Mail", ""],
  ["nur Leerzeichen", "   "],
  ["einen Text ohne @", "max.kunde.de"],
  ["einen Text mit nichts vor dem @", "@kunde.de"],
  ["eine Zahl statt einer E-Mail", 42],
]) {
  test(`Schickt der Besucher ${fall}, sagt Hermes, dass die E-Mail ungültig ist, und gibt nichts frei`, ZEITGRENZE, async (t) => {
    await mitHermes(t, async (hermes) => {
      const browser = hermes.neuerBrowser();
      await browser.oeffneKasse();

      assert.deepEqual(kurz(await browser.drueckeKnopf({ email })), EMAIL_UNGUELTIG);
      nichtFreigegeben(hermes);
    });
  });
}

for (const [ausfall, stoerung] of WORKOS_AUSFAELLE) {
  test(`WorkOS ${ausfall}: Hermes gibt nichts frei, statt eine ungeprüfte E-Mail bezahlen zu lassen, und nach der Störung geht es weiter`, ZEITGRENZE, async (t) => {
    await mitHermes(t, async (hermes) => {
      const browser = hermes.neuerBrowser();
      await browser.oeffneKasse();
      hermes.anbieter.stoere(({ pfad }) => (pfad.startsWith("/user_management") ? stoerung() : null));

      const antwort = await browser.drueckeKnopf();
      assert.deepEqual(kurz(antwort), NICHT_PRUEFBAR);
      nichtFreigegeben(hermes);
      assert.ok(!hermes.protokoll.join("\n").includes(WORKOS_VERWALTUNG_SCHLUESSEL), "der WorkOS-Schlüssel steht nicht im Log");

      hermes.anbieter.stoerungBeheben();
      assert.deepEqual(kurz(await browser.drueckeKnopf()), BEREIT);
    });
  });
}

const OHNE_OFFENE_KASSE = [
  ["ohne je eine Kasse geöffnet zu haben", () => {}],
  ["mit gefälschtem Kauf-Cookie", (browser, { kaufCookie }) => browser.setze(`${kaufCookie}x`)],
  [
    "mit abgelaufener Kasse",
    (browser, { kaufCookie, stripe }) => {
      browser.setze(kaufCookie);
      stripe.kassen.schliessen(stripe.sitzungen[0]);
    },
  ],
];

for (const [fall, vorbereiten] of OHNE_OFFENE_KASSE) {
  test(`Fragt jemand E-Mail-Adressen ab ${fall}, erfährt er nicht, welche ein Konto hat`, ZEITGRENZE, async (t) => {
    await mitHermes(t, async (hermes) => {
      await bestehendesKonto(hermes, { stripeKunde: KUNDE });
      const ehrlich = hermes.neuerBrowser();
      const { koerper } = await ehrlich.oeffneKasse();
      const neugierig = hermes.neuerBrowser();
      vorbereiten(neugierig, { kaufCookie: ehrlich.kaufCookie(), stripe: hermes.anbieter.stripe });

      for (const email of [EMAIL, "niemand@kunde.de"]) {
        const antwort = await neugierig.drueckeKnopf({ email, sprache: "de", kasse: koerper.kasse, zustimmung: { fassung: koerper.zustimmung.fassung } });
        assert.deepEqual(kurz(antwort), ABGELAUFEN, email);
      }
      nichtFreigegeben(hermes);
    });
  });
}
