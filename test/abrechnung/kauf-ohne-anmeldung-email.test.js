import assert from "node:assert/strict";
import { after, test } from "node:test";
import { format } from "node:util";

import { mailadresseVon, mandantVon } from "../gemeinsam/abo-kunde-am-nachbau.js";
import { WORKOS_VERWALTUNG_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { halteBisZurFrist } from "../gemeinsam/nachbau.js";
import { ABGELAUFEN, BEREIT, EMAIL_UNGUELTIG, FEHLER_VON_WORKOS, KONTO_VORHANDEN, SUCHE_BEI_WORKOS, kurz, starteKaufOhneAnmeldung } from "./kauf-ohne-anmeldung-ablauf.js";

const ZEITGRENZE = Object.freeze({ timeout: 60_000 });
const WORKOS_FRIST_MS = 10_000;
const NICHT_PRUEFBAR = Object.freeze({ status: 503, koerper: { error: "account_check_unavailable" } });

const { angemeldeterBesucher, legeWorkosNutzerAn, nachbau, neuerBrowser, sql, zugestimmt } = await starteKaufOhneAnmeldung({ after });

for (const { wem, name, vorbereiten } of [
  { wem: "einem Nutzer, den nur WorkOS kennt", name: "nur_workos", vorbereiten: () => legeWorkosNutzerAn(mailadresseVon("nur_workos")) },
  { wem: "einem Hermes-Konto, das WorkOS nicht kennt", name: "nur_hermes", vorbereiten: () => angemeldeterBesucher("nur_hermes") },
]) {
  test(`Die eingetippte E-Mail gehört ${wem}: Hermes sagt das vor der Zahlung in jeder Schreibweise, gibt nichts frei und meldet den Besucher nicht an`, async () => {
    await vorbereiten();
    const browser = neuerBrowser();
    const { koerper } = await browser.oeffneKasse();

    for (const email of [mailadresseVon(name), ` ${mailadresseVon(name).toUpperCase()} `]) {
      const antwort = await browser.drueckeKnopf({ email });
      assert.deepEqual(kurz(antwort), KONTO_VORHANDEN, `eingetippt als „${email}“`);
      assert.deepEqual(antwort.setCookie.filter((zeile) => zeile.startsWith("__Host-session=")), [], "eine eingetippte E-Mail meldet niemanden an");
    }
    assert.equal(await zugestimmt(koerper.kasse), false, "an der Kasse steht keine Zustimmung");
  });
}

test("Das frühere Konto zu einer E-Mail ist geschlossen, und WorkOS kennt sie nicht mehr: Sie kann wieder kaufen", async () => {
  await angemeldeterBesucher("frueher_da");
  await sql("UPDATE tenant SET status = 'closed' WHERE id = $1", [mandantVon("frueher_da")]);
  const browser = neuerBrowser();
  await browser.oeffneKasse();

  assert.deepEqual(kurz(await browser.drueckeKnopf({ email: mailadresseVon("frueher_da") })), BEREIT);
});

test("Der Besucher vertippt sich und schickt keine gültige E-Mail: 400 email_invalid, und Hermes gibt nichts frei", async () => {
  const browser = neuerBrowser();
  const { koerper } = await browser.oeffneKasse();

  assert.deepEqual(kurz(await browser.drueckeKnopf({ email: "max.kunde.de" })), EMAIL_UNGUELTIG);
  assert.equal(await zugestimmt(koerper.kasse), false);
});

test("Jemand fragt ohne eigene Kasse E-Mail-Adressen ab: Er bekommt für vergebene und freie dieselbe Antwort und erfährt so nicht, wer Kunde ist", async () => {
  await angemeldeterBesucher("ist_kunde");
  const { koerper } = await neuerBrowser().oeffneKasse();
  const angaben = { sprache: "de", kasse: koerper.kasse, zustimmung: { fassung: koerper.zustimmung.fassung } };
  const neugierig = neuerBrowser();

  assert.deepEqual(kurz(await neugierig.drueckeKnopf({ ...angaben, email: mailadresseVon("ist_kunde") })), ABGELAUFEN);
  assert.deepEqual(kurz(await neugierig.drueckeKnopf({ ...angaben, email: mailadresseVon("kein_kunde") })), ABGELAUFEN);
  assert.equal(await zugestimmt(koerper.kasse), false);
});

test("WorkOS antwortet mit 500: 503 account_check_unavailable statt einer ungeprüften E-Mail, der WorkOS-Schlüssel steht in keinem Protokoll, und nach der Störung geht es weiter", async (t) => {
  const zeilen = [];
  for (const art of ["log", "info", "warn", "error", "debug"]) t.mock.method(console, art, (...teile) => zeilen.push(format(...teile)));
  const browser = neuerBrowser();
  const { koerper } = await browser.oeffneKasse();
  await nachbau.bestelle({ ...SUCHE_BEI_WORKOS, ...FEHLER_VON_WORKOS });

  assert.deepEqual(kurz(await browser.drueckeKnopf()), NICHT_PRUEFBAR);
  assert.equal(await zugestimmt(koerper.kasse), false);
  assert.deepEqual(zeilen.filter((zeile) => zeile.includes(WORKOS_VERWALTUNG_SCHLUESSEL)), []);
  assert.deepEqual(kurz(await browser.drueckeKnopf()), BEREIT);
});

test("WorkOS antwortet nicht: nach 10 Sekunden 503 account_check_unavailable, und Hermes gibt nichts frei", ZEITGRENZE, async (t) => {
  const browser = neuerBrowser();
  const { koerper } = await browser.oeffneKasse();

  const { antwort } = await halteBisZurFrist(t, nachbau, { weg: SUCHE_BEI_WORKOS, fristMs: WORKOS_FRIST_MS, anfrage: () => browser.drueckeKnopf() });

  assert.deepEqual(kurz(antwort), NICHT_PRUEFBAR);
  assert.equal(await zugestimmt(koerper.kasse), false);
});
