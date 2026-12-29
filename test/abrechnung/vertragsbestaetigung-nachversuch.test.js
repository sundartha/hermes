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

test("Vertragsbestätigung: hat sich die Vorlage seit dem gescheiterten Versuch geändert, schickt der Nachversuch trotzdem genau das gespeicherte HTML und den gespeicherten Text", { timeout: ZEITGRENZE_MS }, async (t) => {
  t.mock.method(console, "error", () => {});
  await mitHermes(t, { abos: [gekauftesAbo({ abgeschlossen: ABGESCHLOSSEN_S })] }, async (hermes) => {
    const { zeile } = await kaufMitGescheitertemErstversand(hermes);
    const [abgelehnt] = hermes.anbieter.abgelehnt;
    assert.ok(abgelehnt.html, "schon der erste Versuch enthält eine HTML-Fassung");
    assert.equal(zeile.html, abgelehnt.html, "gespeichert ist genau das HTML des ersten Versuchs");

    const frueher = { text: `Frühere Vorlage\n${zeile.text}`, html: `${zeile.html}<!-- frühere Vorlage -->` };
    await hermes.db.query("UPDATE kundenmail SET text = $2, html = $3 WHERE tenant_id = $1", [KAUF.tenant, frueher.text, frueher.html]);
    await hermes.db.query(RESERVIERUNG_ABGELAUFEN_SQL, [KAUF.tenant]);
    await hermes.kundenmailLauf();

    assert.deepEqual(
      hermes.mailsAnKunden().map(({ text, html }) => ({ text, html })),
      [frueher],
      "verschickt wird, was gespeichert ist, nicht eine neu erzeugte Mail",
    );
    const [danach] = await hermes.zeilen();
    assert.deepEqual({ text: danach.text, html: danach.html }, frueher, "der Nachweis bleibt unverändert");
  });
});

test("Vertragsbestätigung: haben sich die Rechtstexte seit dem gescheiterten Versuch geändert, hängt am Nachversuch trotzdem genau das gespeicherte PDF", { timeout: ZEITGRENZE_MS }, async (t) => {
  t.mock.method(console, "error", () => {});
  await mitHermes(t, { abos: [gekauftesAbo({ abgeschlossen: ABGESCHLOSSEN_S })] }, async (hermes) => {
    const { zeile } = await kaufMitGescheitertemErstversand(hermes);
    const [abgelehnt] = hermes.anbieter.abgelehnt;
    assert.deepEqual([zeile.anhang], abgelehnt.anhaenge, "gespeichert ist genau das PDF des ersten Versuchs");

    const frueher = { name: "Frühere AGB.pdf", inhalt: "JVBERi0=" };
    await hermes.db.query("UPDATE kundenmail SET anhang = $2 WHERE tenant_id = $1", [KAUF.tenant, JSON.stringify(frueher)]);
    await hermes.db.query(RESERVIERUNG_ABGELAUFEN_SQL, [KAUF.tenant]);
    await hermes.kundenmailLauf();

    assert.deepEqual(hermes.mailsAnKunden().map(({ anhaenge }) => anhaenge), [[frueher]]);
  });
});

test("Vertragsbestätigung: ist zu einem offenen Auftrag nur Text gespeichert, weil er aus der Zeit vor der HTML-Fassung stammt, geht genau dieser Text ohne HTML hinaus", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitHermes(t, { abos: [gekauftesAbo({ abgeschlossen: ABGESCHLOSSEN_S })] }, async (hermes) => {
    await hermes.sende(aboAngelegt(gekauftesAbo({ abgeschlossen: ABGESCHLOSSEN_S })));
    const alt = { empfaenger: KAUF.mail, betreff: "Deine Vertragsbestätigung", text: "Text aus der Zeit vor der HTML-Fassung" };
    const { rowCount, affectedRows } = await hermes.db.query(
      "UPDATE kundenmail SET empfaenger = $2, betreff = $3, text = $4 WHERE tenant_id = $1 AND text IS NULL",
      [KAUF.tenant, alt.empfaenger, alt.betreff, alt.text],
    );
    assert.equal(rowCount ?? affectedRows, 1, "Testaufbau: der offene Auftrag hat nur gespeicherten Text");

    await hermes.kundenmailLauf();

    assert.deepEqual(
      hermes.anbieter.mails.map(({ to, subject, text, html }) => ({ to, subject, text, html })),
      [{ to: [alt.empfaenger], subject: alt.betreff, text: alt.text, html: undefined }],
      "genau eine Mail mit dem gespeicherten Text und ohne HTML",
    );
    const [zeile] = await hermes.zeilen();
    assert.equal(zeile.html ?? null, null, "der Nachweis behauptet kein HTML, das nie verschickt wurde");
  });
});
