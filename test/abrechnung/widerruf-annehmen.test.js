import assert from "node:assert/strict";
import { after, test } from "node:test";

import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { angaben, EINGANG_ISO, starteHermesAmNachbau, starteHermesMitUhr, widerrufe, widerrufeAlsFormular } from "./widerruf-hilfen.js";

const ZEITGRENZE = Object.freeze({ timeout: 30_000 });
const EINGANG_DEUTSCH = "23.12.2026, 15:10 Uhr (deutsche Zeit)";
const EINGANG_ENGLISCH = "23 Dec 2026, 15:10 (German time)";

const { srv, mails, mailsAn, meldungZu, lehneMailAb } = await starteHermesAmNachbau({ after });

async function gespeichert(instanz, email) {
  const { rows } = await instanz.sql("SELECT name, vertrag, bestaetigt_at FROM widerruf WHERE email = $1", [email]);
  return rows.map(({ name, vertrag, bestaetigt_at: am }) => ({ name, vertrag, bestaetigtAm: am && new Date(am).toISOString() }));
}

function pruefeNichtImLog(...persoenlich) {
  for (const angabe of persoenlich) assert.ok(!srv.stdout.includes(angabe), `„${angabe}“ steht nicht im Log`);
}

for (const { weg, senden, sprache, email, eingang, betreff } of [
  { weg: "JSON auf Deutsch", senden: widerrufe, sprache: "de", email: "json@kunde.example", eingang: EINGANG_DEUTSCH, betreff: "Eingangsbestätigung deines Widerrufs" },
  { weg: "normales HTML-Formular auf Englisch", senden: widerrufeAlsFormular, sprache: "en", email: "formular@kunde.example", eingang: EINGANG_ENGLISCH, betreff: "We received your withdrawal" },
]) {
  test(`Ein Kunde widerruft ohne Anmeldung (${weg}): er bekommt Eingangszeit und Bestätigung in seiner Sprache, wir bekommen eine Meldung`, ZEITGRENZE, async (t) => {
    const antwort = await senden(srv, angaben({ email, sprache }));

    assert.equal(antwort.status, 200);
    assert.deepEqual(antwort.koerper, { receivedAt: eingang, confirmationSent: true });
    await meldungZu(t, email);
    const bestaetigungen = await mailsAn(email);
    assert.deepEqual(bestaetigungen.map((mail) => mail.betreff), [betreff]);
    for (const inhalt of ["Erika Beispiel", "Hermes Starter vom 20.12.2026", email, eingang]) {
      assert.ok(bestaetigungen[0].text.includes(inhalt), `die Bestätigung nennt „${inhalt}“:\n${bestaetigungen[0].text}`);
    }
    assert.deepEqual(await gespeichert(srv, email), [{ name: "Erika Beispiel", vertrag: "Hermes Starter vom 20.12.2026", bestaetigtAm: new Date(EINGANG_ISO).toISOString() }]);
  });
}

for (const { fall, name, sende } of [
  { fall: "JSON mit einer Adresse ohne @", name: "Ute Ohneat", sende: (name) => widerrufe(srv, angaben({ name, email: "ohne-at" })) },
  { fall: "Formular mit doppeltem Feld", name: "Dieter Doppelt", sende: (name) => widerrufeAlsFormular(srv, [...Object.entries(angaben({ name })), ["name", name]]) },
]) {
  test(`Ein ungültiger Widerruf wird mit 400 abgelehnt, nichts ist gespeichert und keine Mail geht raus: ${fall}`, async () => {
    assert.equal((await sende(name)).status, 400);
    const { rows } = await srv.sql("SELECT id FROM widerruf WHERE name LIKE $1", [`%${name}%`]);
    assert.deepEqual(rows, []);
    assert.deepEqual((await mails()).filter(({ text }) => text.includes(name)), []);
  });
}

test("Der Mailversand fällt aus: der Widerruf ist trotzdem gespeichert, der Kunde erfährt, dass die Bestätigung fehlt", ZEITGRENZE, async () => {
  const [name, email] = ["Vera Versandfehler", "versand-scheitert@kunde.example"];
  await lehneMailAb(email);
  const antwort = await widerrufe(srv, angaben({ name, email }));

  assert.equal(antwort.status, 200);
  assert.deepEqual(antwort.koerper, { receivedAt: EINGANG_DEUTSCH, confirmationSent: false });
  assert.deepEqual(await gespeichert(srv, email), [{ name, vertrag: "Hermes Starter vom 20.12.2026", bestaetigtAm: null }]);
  pruefeNichtImLog(name, email);
});

test("Der Mailversand ist nicht eingerichtet: der Widerruf ist gespeichert, der Kunde erfährt, dass die Bestätigung fehlt", ZEITGRENZE, async (t) => {
  const ohneMail = await starteHermesMitUhr({});
  t.after(() => ohneMail.stop());
  const antwort = await widerrufe(ohneMail, angaben());

  assert.equal(antwort.status, 200);
  assert.deepEqual(antwort.koerper, { receivedAt: EINGANG_DEUTSCH, confirmationSent: false });
  assert.deepEqual(await gespeichert(ohneMail, "erika@kunde.example"), [{ name: "Erika Beispiel", vertrag: "Hermes Starter vom 20.12.2026", bestaetigtAm: null }]);
});

test("Die Bestätigung ist verschickt, nur der Vermerk darüber scheitert: der Kunde erfährt, dass sie unterwegs ist", ZEITGRENZE, async (t) => {
  const email = "vermerk-scheitert@kunde.example";
  const stoerung = await stoereDatenbank(t, srv.sql, { tabelle: "widerruf", bei: "UPDATE", wenn: `NEW.email = '${email}' AND OLD.bestaetigt_at IS NULL AND NEW.bestaetigt_at IS NOT NULL` });
  const antwort = await widerrufe(srv, angaben({ email }));

  assert.equal(antwort.status, 200);
  assert.deepEqual(antwort.koerper, { receivedAt: EINGANG_DEUTSCH, confirmationSent: true });
  assert.equal((await mailsAn(email)).length, 1);
  await stoerung.beheben();
});

test("Die Datenbank fällt beim Speichern aus: 503, nichts gilt als eingegangen und keine Mail geht raus; der nächste Versuch gelingt", ZEITGRENZE, async (t) => {
  const [name, email] = ["Dora Datenbankfehler", "speichern-scheitert@kunde.example"];
  const stoerung = await stoereDatenbank(t, srv.sql, { tabelle: "widerruf", bei: "INSERT" });
  const antwort = await widerrufe(srv, angaben({ name, email }));

  assert.equal(antwort.status, 503);
  assert.deepEqual(antwort.koerper, { error: "not_saved" });
  assert.deepEqual(await gespeichert(srv, email), []);
  assert.deepEqual((await mails()).filter(({ text }) => text.includes(email)), []);
  pruefeNichtImLog(name, email);

  await stoerung.beheben();
  assert.equal((await widerrufe(srv, angaben({ name, email }))).status, 200);
  assert.equal((await gespeichert(srv, email)).length, 1);
});
