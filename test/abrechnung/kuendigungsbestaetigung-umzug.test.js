import { test } from "node:test";
import assert from "node:assert/strict";

import { PREIS_JE_TARIF } from "../helpers/abo-abgleich-mit-liste.js";
import { KAUF, aboGeaendert, gekauftesAbo, mitHermes } from "../helpers/vertragsbestaetigung-ablauf.js";

const ZEITGRENZE_MS = 180_000;
const HTTP_OK = 200;
const KAUF_S = Date.UTC(2026, 10, 24, 10, 0) / 1000;
const ENDE_S = Date.UTC(2027, 0, 24, 10, 0) / 1000;
const EINGANG_VOR_DEM_AUSROLLEN = "2026-12-20T08:15:00.000Z";
const BETREFF_DE = "Bestätigung deiner Kündigung";
const BETREFF_EN = "Confirmation of your cancellation";
const NAMENSENDE = "_kuendigungsmail_umzug";
const MERKER_SQL = "SELECT cancellation_mail_pending FROM tenant WHERE id = $1";
const KUENDIGUNG_ZEILEN = "SELECT * FROM kundenmail WHERE tenant_id = $1 AND thema = 'kuendigung' ORDER BY id";
const STAND_VOR_DEM_AUSROLLEN_SQL = `UPDATE tenant SET
    stripe_subscription_id = $2, stripe_plan_slug = $10, stripe_current_period_end = $3, stripe_endet_am = $4,
    stripe_cancel_at_period_end = $5, abo_zustand = $6,
    cancellation_mail_pending = $7, cancellation_mail_received_at = $8, cancellation_mail_language = $9
  WHERE id = $1`;

const VORGABE = Object.freeze({
  gekuendigt: true,
  zustand: "aktiv",
  merker: true,
  sprache: "de",
  tarif: "business",
});

const betreffe = (mails) => JSON.stringify(mails.map((mail) => mail.subject));
const kuendigungsmails = (hermes) =>
  hermes.mailsAnKunden().filter((mail) => mail.subject === BETREFF_DE || mail.subject === BETREFF_EN);
const hatZeile = (mail, zeile) => mail.text.split("\n").includes(zeile);

const gekuendigtesPro = () =>
  gekauftesAbo({
    tarif: "business",
    abgeschlossen: KAUF_S,
    latest_invoice: "in_bezahlt",
    cancel_at_period_end: true,
    canceled_at: Date.parse(EINGANG_VOR_DEM_AUSROLLEN) / 1000,
    items: {
      data: [{ id: "si_vertrag_kauf", price: { id: PREIS_JE_TARIF.business }, current_period_start: KAUF_S, current_period_end: ENDE_S }],
    },
  });

async function abfrage({ db }, sql) {
  const { rows } = await db.query(sql, [KAUF.tenant]);
  return rows;
}

async function umzugsMigrationVergessen({ db }) {
  const { rows } = await db.query("SELECT version::text AS version, name FROM schema_migrations WHERE name LIKE '%' || $1", [NAMENSENDE]);
  assert.equal(rows.length, 1, `genau eine Migration mit dem Namensende ${NAMENSENDE} ist eingetragen; gefunden: ${JSON.stringify(rows)}`);
  await db.query("DELETE FROM schema_migrations WHERE version = $1", [rows[0].version]);
}

async function standVorDemAusrollen(hermes, stand) {
  const { gekuendigt, zustand, merker, sprache, tarif } = { ...VORGABE, ...stand };
  await hermes.anmelden();
  await hermes.store.schreibvorgaengeAbwarten();
  await umzugsMigrationVergessen(hermes);
  await hermes.db.query(STAND_VOR_DEM_AUSROLLEN_SQL, [
    KAUF.tenant,
    KAUF.abo,
    ENDE_S,
    gekuendigt ? ENDE_S : null,
    gekuendigt,
    zustand,
    merker,
    merker ? EINGANG_VOR_DEM_AUSROLLEN : null,
    merker ? sprache : null,
    tarif,
  ]);
}

async function ausrollen(hermes) {
  await hermes.store.init();
  await hermes.kundenmailLauf();
  await hermes.kundenmailLauf();
}

for (const { sprache, tarif = VORGABE.tarif, betreff, eingang, zeilen } of [
  {
    sprache: "de",
    betreff: BETREFF_DE,
    eingang: "Eingegangen: 20.12.2026, 09:15 Uhr",
    zeilen: ["Vertrag: Hermes Pro", "Art: ordentliche Kündigung", "Endet am: 24.01.2027"],
  },
  {
    sprache: "en",
    betreff: BETREFF_EN,
    eingang: "Received: 20 Dec 2026, 09:15 (Berlin time)",
    zeilen: ["Contract: Hermes Pro", "Type: ordinary cancellation", "Ends on: 24 Jan 2027"],
  },
  {
    sprache: null,
    betreff: BETREFF_EN,
    eingang: "Received: 20 Dec 2026, 09:15 (Berlin time)",
    zeilen: ["Contract: Hermes Pro"],
  },
  {
    sprache: "de",
    tarif: null,
    betreff: BETREFF_DE,
    eingang: "Eingegangen: 20.12.2026, 09:15 Uhr",
    zeilen: ["Vertrag: Hermes", "Endet am: 24.01.2027"],
  },
]) {
  test(`Umzug beim Ausrollen (Sprache ${String(sprache)}, Tarif ${String(tarif)}): eine noch offene Kündigungsbestätigung vom alten Weg kommt nach der Migration genau einmal über die Ausgangsliste, mit dem alten Eingang, und der alte Merker ist danach aus`, { timeout: ZEITGRENZE_MS }, async (t) => {
    t.mock.method(console, "error", () => {});
    t.mock.method(console, "warn", () => {});
    await mitHermes(t, { abos: [], laufendesAbo: { id: KAUF.abo } }, async (hermes) => {
      await standVorDemAusrollen(hermes, { sprache, tarif });

      await ausrollen(hermes);

      const mails = kuendigungsmails(hermes);
      assert.equal(mails.length, 1, `die offene Bestätigung kommt genau einmal; alle Mails: ${betreffe(hermes.mailsAnKunden())}`);
      const [mail] = mails;
      assert.deepEqual(mail.to, [KAUF.mail], "die Mail geht an die Kontoadresse");
      assert.equal(mail.subject, betreff);
      for (const zeile of [eingang, ...zeilen]) {
        assert.ok(hatZeile(mail, zeile), `der Text hat die Zeile „${zeile}“: ${mail.text}`);
      }
      assert.ok(mail.html?.includes("bueste-marcus.png"), "die Bestätigung kommt gestaltet wie die neuen");
      const [{ cancellation_mail_pending: merker }] = await abfrage(hermes, MERKER_SQL);
      assert.notEqual(merker, true, "der alte Merker ist nach dem Umzug nicht mehr gesetzt");

      hermes.stripeMeldet([gekuendigtesPro()]);
      assert.equal((await hermes.sende(aboGeaendert(gekuendigtesPro()))).status, HTTP_OK);
      await hermes.stuendlicherAbgleich();
      await hermes.kundenmailLauf();
      assert.equal(kuendigungsmails(hermes).length, 1, `Meldung und Abgleich zur selben Kündigung schicken danach keine zweite Bestätigung; alle Mails: ${betreffe(hermes.mailsAnKunden())}`);
      assert.equal((await abfrage(hermes, KUENDIGUNG_ZEILEN)).length, 1, "in der Ausgangsliste liegt genau eine Zeile zum Thema kuendigung");
    });
  });
}

for (const { fall, stand } of [
  { fall: "die Kündigung ist in der Abo-Kopie schon zurückgenommen", stand: { gekuendigt: false } },
  { fall: "das Abo ist schon beendet", stand: { zustand: "beendet" } },
  { fall: "ohne offenen Merker", stand: { merker: false } },
]) {
  test(`Umzug beim Ausrollen, ${fall}: es kommt keine Kündigungsbestätigung, und der alte Merker ist danach aus`, { timeout: ZEITGRENZE_MS }, async (t) => {
    t.mock.method(console, "error", () => {});
    t.mock.method(console, "warn", () => {});
    await mitHermes(t, { abos: [], laufendesAbo: { id: KAUF.abo } }, async (hermes) => {
      await standVorDemAusrollen(hermes, stand);

      await ausrollen(hermes);

      assert.equal(kuendigungsmails(hermes).length, 0, `keine Bestätigung; alle Mails: ${betreffe(hermes.mailsAnKunden())}`);
      assert.equal((await abfrage(hermes, KUENDIGUNG_ZEILEN)).length, 0, "keine Zeile zum Thema kuendigung in der Ausgangsliste");
      const [{ cancellation_mail_pending: merker }] = await abfrage(hermes, MERKER_SQL);
      assert.notEqual(merker, true, "der alte Merker ist nicht gesetzt");
    });
  });
}
