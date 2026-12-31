import assert from "node:assert/strict";
import { test } from "node:test";

import { jetztMs, steuereTestUhr } from "../../src/utils/zeitquelle.ts";
import { BREVO_ADRESSE, starteMailAttrappe } from "../anrufe/mail-attrappe.js";
import { mailadresseVon, mandantVon } from "../gemeinsam/abo-kunde-am-nachbau.js";
import { dateiKontext } from "../gemeinsam/datei-kontext.js";
import { starterBestand } from "../gemeinsam/stripe-bestand.js";
import { VERTRAG, starteMailAblauf, starterAbo } from "./kundenmail-ablauf.js";

const ZEITGRENZE = { timeout: 180_000 };
const MINUTE_MS = 60 * 1000;
const STUNDE_MS = 60 * MINUTE_MS;
const LASTTEST_ADRESSE = "k6-1798239788150-10-kunde-27@last.invalid";
const MAILVERSAND = Object.freeze({ methode: "POST", pfad: "/v3/smtp/email" });

const vorstellen = (ms) => steuereTestUhr({ art: "vorstellen", ms });
steuereTestUhr({ art: "anhalten" });

const hermes = await starteMailAblauf(dateiKontext());
const { alarmeZu, betreffeAn, kauft, nachbau, sql, versendeKundenmails } = hermes;

const adresseAendern = (name, adresse) => sql("UPDATE account SET email = $2 WHERE tenant_id = $1", [mandantVon(name), adresse]);
const kontoEntfernen = (name) => sql("DELETE FROM account WHERE tenant_id = $1", [mandantVon(name)]);
const kontoAnlegen = (name, sub, adresse) => sql("INSERT INTO account (sub, tenant_id, email, role) VALUES ($1, $2, $3, 'member')", [sub, mandantVon(name), adresse]);

async function betreffeZuAdresse(adresse) {
  const mails = (await nachbau.anfragen(MAILVERSAND)).map(({ inhalt }) => JSON.parse(inhalt));
  return mails.filter(({ to }) => to.some(({ email }) => email === adresse)).map(({ subject }) => subject);
}

async function mailMitUnbekannterArt(name) {
  await hermes.gesperrterKunde(name, starterBestand(name));
  const { rows } = await sql(
    `INSERT INTO kundenmail (anlass, thema, tenant_id, abo_kennung, sprache, vertragsschluss_at, angelegt_at, freigegeben_at, zustellung_ab)
     VALUES ('mailart_von_morgen', 'mailart_von_morgen', $1, $1, 'de', $2, $2, $2, $2) RETURNING id`,
    [mandantVon(name), new Date(jetztMs())],
  );
  return rows[0].id;
}

function protokollMitschreiben(t) {
  const zeilen = [];
  for (const art of ["log", "info", "warn", "error", "debug"]) t.mock.method(console, art, (...teile) => void zeilen.push(teile.map(String).join(" ")));
  return zeilen;
}

test("Kennt Hermes die Mailart nicht, verschickt es die Kundenmail nicht und meldet sie dem Betrieb sofort, und zwar einmal", ZEITGRENZE, async () => {
  const id = await mailMitUnbekannterArt("unbekannte_art");
  const alarm = [`id=${id} tenant=${mandantVon("unbekannte_art")} anlass=mailart_von_morgen grund=anlass_unbekannt`];

  await versendeKundenmails();
  assert.deepEqual(alarmeZu("unbekannte_art"), alarm, "nach dem ersten Lauf");

  vorstellen(2 * STUNDE_MS);
  assert.deepEqual(await betreffeAn("unbekannte_art"), []);
  assert.deepEqual(alarmeZu("unbekannte_art"), alarm, "nach zwei Stunden");
});

test("Eine Kundenmail an einen erfundenen Kunden aus dem Lasttest geht nie an Brevo und löst auch nach zwei Stunden keinen Alarm aus", ZEITGRENZE, async (t) => {
  const brevo = await starteMailAttrappe();
  t.after(() => brevo.schliessen());
  t.mock.method(globalThis, "fetch", brevo.fetchMitUmleitung(globalThis.fetch));
  const mitEchtemBrevo = await hermes.hermesMitMailversand({ brevoApiBase: BREVO_ADRESSE });
  await kauft("lasttest", starterAbo("lasttest"));
  await adresseAendern("lasttest", LASTTEST_ADRESSE);

  await mitEchtemBrevo.versendeKundenmails();
  vorstellen(2 * STUNDE_MS);
  await mitEchtemBrevo.versendeKundenmails();

  assert.equal(brevo.versuche(LASTTEST_ADRESSE), 0, "Anfragen an Brevo");
  assert.deepEqual(alarmeZu("lasttest"), []);
});

test("Eine abgelegte Kundenmail wird nie wieder versucht, auch wenn der Mandant später ein Konto hat; der Betrieb erfährt einmal davon, und weder Protokoll noch Alarm nennen die Adresse", ZEITGRENZE, async (t) => {
  const protokoll = protokollMitschreiben(t);
  const adresse = mailadresseVon("spaeteres_konto");
  await kauft("spaeteres_konto", starterAbo("spaeteres_konto"));
  await kontoEntfernen("spaeteres_konto");
  await versendeKundenmails();
  await kontoAnlegen("spaeteres_konto", "sub-spaeteres_konto", adresse);

  for (const ms of [6 * MINUTE_MS, 2 * STUNDE_MS, 24 * STUNDE_MS]) {
    vorstellen(ms);
    await versendeKundenmails();
  }

  assert.deepEqual(await betreffeAn("spaeteres_konto"), []);
  const alarme = alarmeZu("spaeteres_konto");
  assert.equal(alarme.length, 1, `Alarme nach vier Läufen: ${JSON.stringify(alarme)}`);
  assert.deepEqual([...protokoll, ...alarme].filter((zeile) => zeile.includes(adresse)), [], "Protokollzeilen und Alarme mit der Adresse des Kunden");
});

test("Haben die Konten eines Mandanten verschiedene Adressen, bleibt die Kundenmail offen und geht genau einmal hinaus, sobald alle dieselbe Adresse tragen", ZEITGRENZE, async () => {
  const zweiteAdresse = "zweite@abo-kunde.invalid";
  await kauft("uneindeutig", starterAbo("uneindeutig"));
  await kontoAnlegen("uneindeutig", "sub-uneindeutig-zweites", zweiteAdresse);
  assert.deepEqual({ erste: await betreffeAn("uneindeutig"), zweite: await betreffeZuAdresse(zweiteAdresse) }, { erste: [], zweite: [] }, "solange die Adresse nicht eindeutig ist");

  await adresseAendern("uneindeutig", zweiteAdresse);
  vorstellen(5 * MINUTE_MS);
  await versendeKundenmails();
  vorstellen(STUNDE_MS);
  await versendeKundenmails();

  assert.deepEqual({ erste: await betreffeAn("uneindeutig"), zweite: await betreffeZuAdresse(zweiteAdresse) }, { erste: [], zweite: [VERTRAG] });
});

test("Ohne eingerichteten Mailversand wird auch eine Kundenmail ohne Konto nicht abgelegt und nicht sofort gemeldet: ist der Versand wieder eingerichtet und das Konto da, geht sie hinaus", ZEITGRENZE, async () => {
  const ohneMailversand = await hermes.hermesMitMailversand({ brevoApiKey: "", smtpHost: "" });
  await kauft("ohne_versand", starterAbo("ohne_versand"));
  await kontoEntfernen("ohne_versand");

  await ohneMailversand.versendeKundenmails();
  assert.deepEqual(alarmeZu("ohne_versand"), [], "nach dem Lauf ohne Mailversand");

  await kontoAnlegen("ohne_versand", "sub-ohne_versand", mailadresseVon("ohne_versand"));
  vorstellen(5 * MINUTE_MS);
  assert.deepEqual(await betreffeAn("ohne_versand"), [VERTRAG]);
});

test("Eine Kundenmail, die abgelegt wird, hält die nächste nicht auf: diese geht im selben Lauf hinaus", ZEITGRENZE, async () => {
  await mailMitUnbekannterArt("abgelegt_zuerst");
  vorstellen(MINUTE_MS);
  await kauft("danach", starterAbo("danach"));

  assert.deepEqual(await betreffeAn("danach"), [VERTRAG]);
  assert.equal(alarmeZu("abgelegt_zuerst").length, 1, "die erste Mail ist im selben Lauf abgelegt");
});
