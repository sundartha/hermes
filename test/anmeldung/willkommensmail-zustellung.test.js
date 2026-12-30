import assert from "node:assert/strict";
import { test } from "node:test";

import { mandantVon, starteHermes } from "../helpers/willkommensmail-ablauf.js";

const ZEITGRENZE_MS = 120_000;
const VOR_DEM_NAECHSTEN_VERSUCH_MIN = 4;
const NACH_DER_RESERVIERUNG_MIN = 6;
const KURZ_VOR_DER_STUNDE_MIN = 59;
const BIS_UEBER_DIE_STUNDE_MIN = 2;
const ALARM_ANFANG = "[Hermes] Kundenmail nicht zugestellt: ";
const ANNA = { id: "user_anna", email: "anna@willkommen.invalid", locale: "de-DE" };

const empfaenger = ({ mails }) => mails.map(({ an }) => an);

test("Lehnt der Mailanbieter ab, gelingt die Anmeldung ohne auf ihn zu warten, und die Willkommensmail kommt nach 5 Minuten genau einmal nach", { timeout: ZEITGRENZE_MS }, async (t) => {
  const hermes = await starteHermes(t);
  hermes.brevo.lehntAb = true;

  await hermes.anmelden(ANNA);
  assert.equal(hermes.brevo.anfragen, 0, "die Anmeldung ist beantwortet, bevor der Mailanbieter gefragt wird");

  await hermes.kundenmailLauf();
  assert.equal(hermes.brevo.anfragen, 1, "der Lauf nach der Anmeldung versucht den Versand");
  assert.deepEqual(empfaenger(hermes.brevo), []);

  hermes.brevo.lehntAb = false;
  hermes.zeitVergeht(VOR_DEM_NAECHSTEN_VERSUCH_MIN);
  await hermes.kundenmailLauf();
  assert.equal(hermes.brevo.anfragen, 1, "nach 4 Minuten versucht Hermes es noch nicht wieder");

  hermes.zeitVergeht(NACH_DER_RESERVIERUNG_MIN - VOR_DEM_NAECHSTEN_VERSUCH_MIN);
  await hermes.kundenmailLauf();
  assert.deepEqual(empfaenger(hermes.brevo), [[ANNA.email]], "nach 6 Minuten ist die Mail da");

  hermes.zeitVergeht(NACH_DER_RESERVIERUNG_MIN);
  await hermes.kundenmailLauf();
  assert.deepEqual(empfaenger(hermes.brevo), [[ANNA.email]], "ein späterer Lauf schickt keine zweite Mail");
});

test("Ohne eingerichteten Mailversand gelingt die Anmeldung, und die Willkommensmail kommt genau einmal, sobald er eingerichtet ist", { timeout: ZEITGRENZE_MS }, async (t) => {
  const hermes = await starteHermes(t, { mailversand: false });
  await hermes.anmelden(ANNA);
  await hermes.kundenmailLauf();
  assert.equal(hermes.brevo.anfragen, 0, "Testaufbau: es ist kein Mailversand eingerichtet");

  hermes.zeitVergeht(NACH_DER_RESERVIERUNG_MIN);
  const eingerichtet = await hermes.neustartMitMailversand();
  await eingerichtet.kundenmailLauf();
  hermes.zeitVergeht(NACH_DER_RESERVIERUNG_MIN);
  await eingerichtet.kundenmailLauf();
  assert.deepEqual(empfaenger(hermes.brevo), [[ANNA.email]]);
});

test("Ist die Willkommensmail nach einer Stunde nicht zugestellt, bekommt der Betrieb genau einen Alarm mit Auftrag, Mandant und Anlass, ohne Adresse und Mailtext", { timeout: ZEITGRENZE_MS }, async (t) => {
  const hermes = await starteHermes(t);
  hermes.brevo.lehntAb = true;
  await hermes.anmelden(ANNA);
  await hermes.kundenmailLauf();
  hermes.zeitVergeht(KURZ_VOR_DER_STUNDE_MIN);
  await hermes.kundenmailLauf();
  assert.deepEqual(hermes.alarme, [], "vor Ablauf der Stunde kommt kein Alarm");

  hermes.zeitVergeht(BIS_UEBER_DIE_STUNDE_MIN);
  await hermes.kundenmailLauf();
  hermes.zeitVergeht(KURZ_VOR_DER_STUNDE_MIN);
  await hermes.kundenmailLauf();

  assert.equal(hermes.alarme.length, 1, `nach über einer Stunde kommt genau ein Alarm: ${JSON.stringify(hermes.alarme)}`);
  const [alarm] = hermes.alarme;
  assert.ok(alarm.startsWith(ALARM_ANFANG), alarm);
  assert.match(alarm, /\bid=\d+/);
  assert.ok(alarm.includes(`tenant=${mandantVon(ANNA)}`), alarm);
  assert.ok(alarm.includes("anlass=willkommen"), alarm);
  assert.ok(!alarm.includes(ANNA.email), "der Alarm nennt die Adresse nicht");
  assert.ok(!alarm.includes("Konto ist angelegt"), "der Alarm enthält keinen Mailtext");
});
