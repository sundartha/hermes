import assert from "node:assert/strict";
import { test } from "node:test";

import { echteDatenbank } from "../gemeinsam/postgres-datenbank.js";
import { bestehenderMandant, starteHermes, starteZweiInstanzen } from "../helpers/willkommensmail-ablauf.js";

const ZEITGRENZE_MS = 120_000;
const UEBER_EINE_STUNDE_MIN = 61;
const PERSONEN_GLEICHZEITIG = 5;
const KEIN_TEXT = 42;
const DEUTSCH = "Willkommen bei Hermes";
const ENGLISCH = "Welcome to Hermes";

const ANNA = { id: "user_anna", email: "anna@willkommen.invalid", locale: "de-DE" };
const NEUE_KUNDIN = { id: "user_neu", email: "neu@willkommen.invalid", locale: "de" };

const empfangen = ({ mails }) => mails.map(({ an, betreff }) => ({ an, betreff }));
const willkommen = ({ email }) => ({ an: [email], betreff: DEUTSCH });

async function weitereLaeufe(hermes) {
  await hermes.kundenmailLauf();
  hermes.zeitVergeht(UEBER_EINE_STUNDE_MIN);
  await hermes.kundenmailLauf();
}

async function registriertMitMail(hermes, person) {
  await hermes.anmelden(person);
  await hermes.kundenmailLauf();
  assert.deepEqual(empfangen(hermes.brevo), [willkommen(person)], "die erste Anmeldung löst genau eine Willkommensmail aus");
}

test("Wer sich zum ersten Mal anmeldet, landet im Kundenbereich und bekommt genau eine Willkommensmail an die eigene Adresse", { timeout: ZEITGRENZE_MS }, async (t) => {
  const hermes = await starteHermes(t);
  await registriertMitMail(hermes, ANNA);
});

test("Die Willkommensmail kommt in der Sprache der Anmeldung: Deutsch bei de und de-DE, sonst und ohne brauchbare Angabe Englisch", { timeout: ZEITGRENZE_MS }, async (t) => {
  const hermes = await starteHermes(t);
  const faelle = [
    { angabe: { locale: "de" }, betreff: DEUTSCH },
    { angabe: { locale: "de-DE" }, betreff: DEUTSCH },
    { angabe: { locale: "en-US" }, betreff: ENGLISCH },
    { angabe: { locale: "fr-FR" }, betreff: ENGLISCH },
    { angabe: {}, betreff: ENGLISCH },
    { angabe: { locale: null }, betreff: ENGLISCH },
    { angabe: { locale: "" }, betreff: ENGLISCH },
    { angabe: { locale: KEIN_TEXT }, betreff: ENGLISCH },
    { angabe: { locale: { sprache: "de" } }, betreff: ENGLISCH },
  ].map((fall, nr) => ({ ...fall, id: `user_sprache_${nr}`, email: `sprache-${nr}@willkommen.invalid` }));

  for (const { id, email, angabe } of faelle) await hermes.anmelden({ id, email, ...angabe });
  await hermes.kundenmailLauf();

  for (const { email, angabe, betreff } of faelle) {
    const mails = hermes.brevo.mails.filter(({ an }) => an.includes(email));
    assert.deepEqual(mails.map((mail) => mail.betreff), [betreff], `Anmeldung mit ${JSON.stringify(angabe)}`);
  }
});

test("Wer sich später wieder anmeldet, auch in einer anderen Sprache, bekommt keine zweite Willkommensmail", { timeout: ZEITGRENZE_MS }, async (t) => {
  const hermes = await starteHermes(t);
  await registriertMitMail(hermes, ANNA);

  await hermes.anmelden(ANNA);
  await hermes.anmelden({ ...ANNA, locale: "en-US" });
  await weitereLaeufe(hermes);

  assert.deepEqual(empfangen(hermes.brevo), [willkommen(ANNA)]);
  assert.deepEqual(hermes.alarme, []);
});

test("Meldet sich jemand auf einem zweiten Weg mit derselben Adresse an, kommt keine zweite Willkommensmail, auch nicht nach einem späteren Wechsel der Adresse, und der Betrieb bekommt keinen Fehlalarm", { timeout: ZEITGRENZE_MS }, async (t) => {
  const hermes = await starteHermes(t);
  const zweiterWeg = { ...ANNA, id: "user_anna_zweiter_weg" };
  await registriertMitMail(hermes, ANNA);

  await hermes.anmelden(zweiterWeg);
  await weitereLaeufe(hermes);
  assert.deepEqual(empfangen(hermes.brevo), [willkommen(ANNA)], "dieselbe Adresse gehört zum bestehenden Konto");

  await hermes.anmelden({ ...zweiterWeg, email: "anna-neu@willkommen.invalid" });
  await weitereLaeufe(hermes);
  assert.deepEqual(empfangen(hermes.brevo), [willkommen(ANNA)], "eine neue Adresse macht aus dem bestehenden Konto kein neues");
  assert.deepEqual(hermes.alarme, [], "es bleibt kein unzustellbarer Auftrag liegen");
});

test("Laufen zwei erste Anmeldungen derselben Person gleichzeitig auf zwei Instanzen, kommt genau eine Willkommensmail", { timeout: ZEITGRENZE_MS }, async (t) => {
  const datenbank = await echteDatenbank(t);
  if (!datenbank) return;
  const { instanzen, brevo, alarme } = await starteZweiInstanzen(t, datenbank);
  const personen = Array.from({ length: PERSONEN_GLEICHZEITIG }, (_, nr) => ({
    id: `user_gleichzeitig_${nr}`,
    email: `gleichzeitig-${nr}@willkommen.invalid`,
    locale: "de",
  }));

  for (const person of personen) await Promise.all(instanzen.map((instanz) => instanz.anmelden(person)));
  await Promise.all(instanzen.map((instanz) => instanz.kundenmailLauf()));

  const empfaenger = brevo.mails.flatMap(({ an }) => an).sort();
  assert.deepEqual(empfaenger, personen.map(({ email }) => email), "jede Person hat genau eine Mail");
  assert.deepEqual(alarme, []);
});

for (const { bestand, mitKonto } of [
  { bestand: "Ein Konto von vor dem Ausrollen", mitKonto: true },
  { bestand: "Ein vom Betreiber angelegter Kunde ohne Konto", mitKonto: false },
]) {
  test(`${bestand} bekommt bei der nächsten Anmeldung keine Willkommensmail, eine neue Kundin daneben schon`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const hermes = await starteHermes(t, { vorDemStart: (db) => bestehenderMandant(db, ANNA, { mitKonto }) });

    await hermes.anmelden(ANNA);
    await hermes.anmelden(NEUE_KUNDIN);
    await weitereLaeufe(hermes);

    assert.deepEqual(empfangen(hermes.brevo), [willkommen(NEUE_KUNDIN)]);
    assert.deepEqual(hermes.alarme, []);
  });
}
