import assert from "node:assert/strict";
import { test } from "node:test";

import { jetztMs, steuereTestUhr } from "../../src/utils/zeitquelle.ts";
import { KAUF, aboAngelegt, gekauftesAbo, mitHermes } from "../helpers/vertragsbestaetigung-ablauf.js";

const ZEITGRENZE_MS = 180_000;
const HTTP_OK = 200;
const MINUTE_MS = 60 * 1000;
const STUNDE_MS = 60 * MINUTE_MS;
const KAUF_S = Date.UTC(2026, 11, 24, 10, 0) / 1000;
const ALARM_PRAEFIX = "[Hermes] Kundenmail nicht zugestellt: ";
const ZWEITE_ADRESSE = "zweite@vertrag-kauf.invalid";
const LASTTEST_ADRESSE = "k6-1798239788150-10-kunde-27@last.invalid";
const ABLEGEN = /UPDATE\s+kundenmail\b[\s\S]*\bentfallen_at\s*=/i;

const vorstellen = (ms) => steuereTestUhr({ art: "vorstellen", ms });
const kundenmailAlarme = ({ alarme }) =>
  alarme.filter(({ prefix }) => prefix === ALARM_PRAEFIX).map(({ detail }) => detail);

function protokollMitschreiben(t) {
  const zeilen = [];
  for (const methode of ["log", "info", "warn", "error", "debug"]) {
    t.mock.method(console, methode, (...teile) => void zeilen.push(teile.map(String).join(" ")));
  }
  return zeilen;
}

async function kaufen(hermes) {
  await hermes.anmelden();
  const abo = gekauftesAbo({ abgeschlossen: KAUF_S });
  hermes.stripeMeldet([abo]);
  const antwort = await hermes.sende(aboAngelegt(abo));
  assert.equal(antwort.status, HTTP_OK, "Testaufbau: Stripe bekommt 200 auf den Kauf");
  const [{ id }] = await hermes.zeilen();
  return id;
}

async function mailMitUnbekanntemAnlass(hermes) {
  await hermes.anmelden();
  const jetzt = new Date(jetztMs());
  const { rows } = await hermes.db.query(
    `INSERT INTO kundenmail (anlass, thema, tenant_id, abo_kennung, sprache, vertragsschluss_at, angelegt_at, freigegeben_at, zustellung_ab)
     VALUES ('mailart_von_morgen', 'mailart_von_morgen', $1, 'sub_unbekannter_anlass', 'de', $2, $2, $2, $2) RETURNING id`,
    [KAUF.tenant, jetzt],
  );
  return rows[0].id;
}

async function kaufenOhneKonto(hermes) {
  const id = await kaufen(hermes);
  await hermes.kontoAdresseEntfernen();
  return id;
}

async function zweitesKontoMitAndererAdresse({ db }) {
  await db.query("INSERT INTO account (sub, tenant_id, email, role) VALUES ('zweites-konto', $1, $2, 'member')", [KAUF.tenant, ZWEITE_ADRESSE]);
}

async function zustand(hermes, id) {
  const zeile = (await hermes.zeilen()).find((kandidat) => kandidat.id === id);
  return {
    abgelegt: zeile.entfallen_at !== null,
    grund: zeile.daten.entfallen_grund ?? null,
    versendet: zeile.versendet_at !== null,
  };
}

for (const { fall, anlegen, anlass, grund } of [
  { fall: "Der Mandant hat kein Konto mehr", anlegen: kaufenOhneKonto, anlass: "vertrag", grund: "KEIN_EMPFAENGER" },
  { fall: "Hermes kennt die Mailart nicht", anlegen: mailMitUnbekanntemAnlass, anlass: "mailart_von_morgen", grund: "anlass_unbekannt" },
]) {
  test(`${fall}: der erste Lauf legt die Kundenmail mit dem Grund ${grund} ab, fragt Brevo nicht und meldet sie sofort dem Betrieb`, { timeout: ZEITGRENZE_MS }, async (t) => {
    protokollMitschreiben(t);
    steuereTestUhr({ art: "anhalten" });
    await mitHermes(t, { abos: [] }, async (hermes) => {
      const id = await anlegen(hermes);

      await hermes.erste.lauf("kundenmail");

      assert.deepEqual(await zustand(hermes, id), { abgelegt: true, grund, versendet: false }, "Zustand der Mail in der Datenbank");
      assert.equal(hermes.anbieter.brevoAnfragen.length, 0, "Anfragen an Brevo");
      assert.deepEqual(kundenmailAlarme(hermes), [`id=${id} tenant=${KAUF.tenant} anlass=${anlass} grund=${grund}`], "Alarme nach dem ersten Lauf");
    });
  });
}

test("Eine Kundenmail an einen erfundenen Kunden aus dem Lasttest geht nie an Brevo und löst auch nach zwei Stunden keinen Alarm aus", { timeout: ZEITGRENZE_MS }, async (t) => {
  protokollMitschreiben(t);
  steuereTestUhr({ art: "anhalten" });
  await mitHermes(t, { abos: [] }, async (hermes) => {
    const id = await kaufen(hermes);
    await hermes.kontoadresseAendern(LASTTEST_ADRESSE);

    await hermes.erste.lauf("kundenmail");
    vorstellen(2 * STUNDE_MS);
    await hermes.erste.lauf("kundenmail");

    assert.deepEqual(await zustand(hermes, id), { abgelegt: true, grund: "EMPFAENGER_AUS_LASTTEST", versendet: false }, "Zustand der Mail in der Datenbank");
    assert.equal(hermes.anbieter.brevoAnfragen.length, 0, "Anfragen an Brevo");
    assert.deepEqual(kundenmailAlarme(hermes), [], "Alarme");
  });
});

test("Eine abgelegte Kundenmail wird nie wieder versucht, auch wenn der Mandant später ein Konto hat; Protokoll und Alarm nennen sie genau einmal und ohne Adresse", { timeout: ZEITGRENZE_MS }, async (t) => {
  const protokoll = protokollMitschreiben(t);
  steuereTestUhr({ art: "anhalten" });
  await mitHermes(t, { abos: [] }, async (hermes) => {
    const id = await kaufen(hermes);
    const kontoWiederAnlegen = await hermes.kontoAdresseEntfernen();
    await hermes.erste.lauf("kundenmail");

    vorstellen(6 * MINUTE_MS);
    await hermes.erste.lauf("kundenmail");
    await kontoWiederAnlegen();
    vorstellen(2 * STUNDE_MS);
    await hermes.erste.lauf("kundenmail");
    vorstellen(24 * STUNDE_MS);
    await hermes.erste.lauf("kundenmail");

    assert.equal(hermes.anbieter.brevoAnfragen.length, 0, "Anfragen an Brevo nach vier Läufen");
    const eintraege = protokoll.filter((zeile) => zeile.includes(`id=${id}`) && zeile.includes("KEIN_EMPFAENGER"));
    assert.equal(eintraege.length, 1, `Protokollzeilen mit id=${id} und KEIN_EMPFAENGER: ${JSON.stringify(eintraege)}`);
    assert.equal(kundenmailAlarme(hermes).length, 1, `Alarme nach vier Läufen: ${JSON.stringify(kundenmailAlarme(hermes))}`);
    const mitAdresse = [...protokoll, ...kundenmailAlarme(hermes)].filter((zeile) => zeile.includes(KAUF.mail));
    assert.deepEqual(mitAdresse, [], "Protokollzeilen und Alarme mit der Adresse des Kunden");
  });
});

test("Eine Kundenmail, die schon als überfällig gemeldet ist, löst beim Ablegen keinen zweiten Alarm aus", { timeout: ZEITGRENZE_MS }, async (t) => {
  protokollMitschreiben(t);
  steuereTestUhr({ art: "anhalten" });
  await mitHermes(t, { abos: [] }, async (hermes) => {
    const id = await kaufen(hermes);
    await zweitesKontoMitAndererAdresse(hermes);
    vorstellen(61 * MINUTE_MS);
    await hermes.erste.lauf("kundenmail");
    const ueberfaellig = [`id=${id} tenant=${KAUF.tenant} anlass=vertrag`];
    assert.deepEqual(kundenmailAlarme(hermes), ueberfaellig, "der Alarm für die überfällige Mail nennt keinen Grund");

    await hermes.kontoAdresseEntfernen();
    vorstellen(61 * MINUTE_MS);
    await hermes.erste.lauf("kundenmail");

    assert.deepEqual(await zustand(hermes, id), { abgelegt: true, grund: "KEIN_EMPFAENGER", versendet: false }, "Zustand der Mail in der Datenbank");
    assert.deepEqual(kundenmailAlarme(hermes), ueberfaellig, "nach dem Ablegen bleibt es bei dem einen Alarm");
  });
});

test("Haben die Konten eines Mandanten verschiedene Adressen, bleibt die Kundenmail offen und geht genau einmal hinaus, sobald alle dieselbe Adresse tragen", { timeout: ZEITGRENZE_MS }, async (t) => {
  const protokoll = protokollMitschreiben(t);
  steuereTestUhr({ art: "anhalten" });
  await mitHermes(t, { abos: [] }, async (hermes) => {
    const id = await kaufen(hermes);
    await zweitesKontoMitAndererAdresse(hermes);

    await hermes.erste.lauf("kundenmail");
    assert.equal(hermes.anbieter.brevoAnfragen.length, 0, "Anfragen an Brevo, solange die Adresse nicht eindeutig ist");
    assert.deepEqual(await zustand(hermes, id), { abgelegt: false, grund: null, versendet: false }, "Zustand der Mail, solange die Adresse nicht eindeutig ist");
    const eintraege = protokoll.filter((zeile) => zeile.includes(`id=${id}`));
    assert.equal(eintraege.length, 1, `Protokollzeilen mit id=${id}: ${JSON.stringify(eintraege)}`);
    assert.ok(eintraege[0].includes("EMPFAENGER_UNEINDEUTIG"), `das Protokoll nennt den Grund EMPFAENGER_UNEINDEUTIG: ${eintraege[0]}`);

    await hermes.kontoadresseAendern(ZWEITE_ADRESSE);
    vorstellen(5 * MINUTE_MS);
    await hermes.erste.lauf("kundenmail");
    vorstellen(STUNDE_MS);
    await hermes.erste.lauf("kundenmail");

    assert.deepEqual(hermes.anbieter.mails.map((mail) => mail.to), [[ZWEITE_ADRESSE]], "Empfänger aller Mails");
  });
});

test("Ohne eingerichteten Mailversand wird auch eine Kundenmail ohne Konto nicht abgelegt und nicht sofort gemeldet", { timeout: ZEITGRENZE_MS }, async (t) => {
  protokollMitschreiben(t);
  steuereTestUhr({ art: "anhalten" });
  await mitHermes(t, { abos: [], ohneMailversand: true }, async (hermes) => {
    const id = await kaufenOhneKonto(hermes);

    await hermes.erste.lauf("kundenmail");

    assert.deepEqual(await zustand(hermes, id), { abgelegt: false, grund: null, versendet: false }, "Zustand der Mail in der Datenbank");
    assert.deepEqual(kundenmailAlarme(hermes), [], "Alarme nach dem ersten Lauf");
  });
});

test("Eine Kundenmail, die abgelegt wird, hält die nächste nicht auf: diese geht im selben Lauf hinaus", { timeout: ZEITGRENZE_MS }, async (t) => {
  protokollMitschreiben(t);
  steuereTestUhr({ art: "anhalten" });
  await mitHermes(t, { abos: [] }, async (hermes) => {
    const unbekannt = await mailMitUnbekanntemAnlass(hermes);
    vorstellen(MINUTE_MS);
    await kaufen(hermes);

    await hermes.erste.lauf("kundenmail");

    assert.equal((await zustand(hermes, unbekannt)).abgelegt, true, "die erste Mail ist abgelegt");
    assert.equal(hermes.mailsAnKunden().length, 1, "die zweite Mail ist beim Kunden");
  });
});

test("Fällt die Datenbank beim Ablegen aus, bleibt die Kundenmail offen, und der nächste fällige Lauf legt sie ab und meldet sie einmal", { timeout: ZEITGRENZE_MS }, async (t) => {
  protokollMitschreiben(t);
  steuereTestUhr({ art: "anhalten" });
  await mitHermes(t, { abos: [] }, async (hermes) => {
    const id = await kaufenOhneKonto(hermes);
    hermes.schreibenScheitertEinmal(ABLEGEN);

    await assert.rejects(hermes.erste.lauf("kundenmail"), /Absturz beim Schreiben in die Datenbank/, "der Lauf meldet den Ausfall der Datenbank");
    assert.deepEqual(await zustand(hermes, id), { abgelegt: false, grund: null, versendet: false }, "Zustand der Mail nach dem Ausfall");

    vorstellen(5 * MINUTE_MS);
    await hermes.erste.lauf("kundenmail");
    assert.deepEqual(await zustand(hermes, id), { abgelegt: true, grund: "KEIN_EMPFAENGER", versendet: false }, "Zustand der Mail nach dem nächsten Lauf");
    assert.equal(kundenmailAlarme(hermes).length, 1, `Alarme: ${JSON.stringify(kundenmailAlarme(hermes))}`);
  });
});
