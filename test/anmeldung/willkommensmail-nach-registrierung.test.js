import assert from "node:assert/strict";
import { after, mock, test } from "node:test";

import { echteDatenbank } from "../gemeinsam/postgres-datenbank.js";
import { bestehenderMandant, starteHermes, starteZweiInstanzen } from "../helpers/willkommensmail-ablauf.js";

const GRENZE = Object.freeze({ timeout: 120_000 });
const UEBER_EINE_STUNDE_MIN = 61;
const PERSONEN_GLEICHZEITIG = 5;
const DEUTSCH = "Willkommen bei Hermes";
const ENGLISCH = "Welcome to Hermes";

const person = (name, locale = "de") => ({ id: `user_${name}`, email: `${name}@willkommen.invalid`, locale });
const MIT_KONTO = person("mit-konto");
const OHNE_KONTO = person("ohne-konto");

const hermes = await starteHermes(
  { after, mock },
  {
    vorDemStart: async (db) => {
      await bestehenderMandant(db, MIT_KONTO, { mitKonto: true });
      await bestehenderMandant(db, OHNE_KONTO, { mitKonto: false });
    },
  },
);

const { mails } = hermes.brevo;
const betreffsAn = (email) => mails.filter(({ an }) => an.includes(email)).map(({ betreff }) => betreff);

async function weitereLaeufe() {
  await hermes.kundenmailLauf();
  hermes.zeitVergeht(UEBER_EINE_STUNDE_MIN);
  await hermes.kundenmailLauf();
}

async function registriertMitMail(neu) {
  await hermes.anmelden(neu);
  await hermes.kundenmailLauf();
  assert.deepEqual(betreffsAn(neu.email), [DEUTSCH], "die erste Anmeldung löst genau eine Willkommensmail aus");
}

test("Wer sich zum ersten Mal auf Deutsch anmeldet, landet im Kundenbereich und bekommt genau eine deutsche Willkommensmail nur an die eigene Adresse", GRENZE, async () => {
  const neu = person("erste-anmeldung", "de-DE");
  await registriertMitMail(neu);
  assert.deepEqual(mails.at(-1).an, [neu.email]);
});

test("Wer sich ohne Sprachangabe zum ersten Mal anmeldet, bekommt die Willkommensmail auf Englisch", GRENZE, async () => {
  const neu = { id: "user_ohne_sprache", email: "ohne-sprache@willkommen.invalid" };
  await hermes.anmelden(neu);
  await hermes.kundenmailLauf();
  assert.deepEqual(betreffsAn(neu.email), [ENGLISCH]);
});

test("Wer sich später wieder anmeldet, auch in einer anderen Sprache, bekommt keine zweite Willkommensmail", GRENZE, async () => {
  const anna = person("wieder-da");
  await registriertMitMail(anna);

  await hermes.anmelden(anna);
  await hermes.anmelden({ ...anna, locale: "en-US" });
  await weitereLaeufe();

  assert.deepEqual(betreffsAn(anna.email), [DEUTSCH]);
  assert.deepEqual(hermes.alarme, []);
});

test("Meldet sich jemand auf einem zweiten Weg mit derselben Adresse an, kommt keine zweite Willkommensmail, auch nicht nach einem späteren Wechsel der Adresse, und der Betrieb bekommt keinen Fehlalarm", GRENZE, async () => {
  const anna = person("zwei-wege");
  const zweiterWeg = { ...anna, id: "user_zweiter_weg" };
  const neueAdresse = "zwei-wege-neu@willkommen.invalid";
  await registriertMitMail(anna);

  await hermes.anmelden(zweiterWeg);
  await weitereLaeufe();
  assert.deepEqual(betreffsAn(anna.email), [DEUTSCH], "dieselbe Adresse gehört zum bestehenden Konto");

  await hermes.anmelden({ ...zweiterWeg, email: neueAdresse });
  await weitereLaeufe();
  assert.deepEqual([...betreffsAn(anna.email), ...betreffsAn(neueAdresse)], [DEUTSCH], "eine neue Adresse macht aus dem bestehenden Konto kein neues");
  assert.deepEqual(hermes.alarme, [], "es bleibt kein unzustellbarer Auftrag liegen");
});

for (const { bestand, bestehend, neu } of [
  { bestand: "Ein Konto von vor dem Ausrollen", bestehend: MIT_KONTO, neu: person("neben-konto") },
  { bestand: "Ein vom Betreiber angelegter Kunde ohne Konto", bestehend: OHNE_KONTO, neu: person("neben-angelegtem") },
]) {
  test(`${bestand} bekommt bei der nächsten Anmeldung keine Willkommensmail, eine neue Kundin daneben schon`, GRENZE, async () => {
    await hermes.anmelden(bestehend);
    await hermes.anmelden(neu);
    await weitereLaeufe();

    assert.deepEqual(betreffsAn(bestehend.email), []);
    assert.deepEqual(betreffsAn(neu.email), [DEUTSCH]);
    assert.deepEqual(hermes.alarme, []);
  });
}

test("Laufen zwei erste Anmeldungen derselben Person gleichzeitig auf zwei Instanzen, kommt genau eine Willkommensmail", GRENZE, async (t) => {
  const datenbank = await echteDatenbank(t);
  if (!datenbank) return;
  const { instanzen, brevo, alarme } = await starteZweiInstanzen(t, datenbank);
  const personen = Array.from({ length: PERSONEN_GLEICHZEITIG }, (_, nr) => person(`gleichzeitig-${nr}`));

  for (const einer of personen) await Promise.all(instanzen.map((instanz) => instanz.anmelden(einer)));
  await Promise.all(instanzen.map((instanz) => instanz.kundenmailLauf()));

  const empfaenger = brevo.mails.flatMap(({ an }) => an).sort();
  assert.deepEqual(empfaenger, personen.map(({ email }) => email), "jede Person hat genau eine Mail");
  assert.deepEqual(alarme, []);
});
