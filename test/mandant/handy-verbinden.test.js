import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { ABGEWIESEN, ANSAGE, GESPRAECH, HANDY_UMGEBUNG, anmeldenAls, fensterOeffnen, gemerkt, klicke, kundenbereich, rufeAn } from "../helpers/handy-verbinden.js";
import { vorspannMandanten } from "../gemeinsam/vorspann-fahrzeug.js";
import { seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";

const GRENZE = { timeout: 120_000 };
const HTTP_UNAUTHORIZED = 401;
const HTTP_FORBIDDEN = 403;
const HTTP_CONFLICT = 409;
const HTTP_SERVICE_UNAVAILABLE = 503;
const HANDY = "+4915112345678";
const ANDERES_HANDY = "+4915187654321";
const DRITTES_HANDY = "+4915155555555";
const UNTERDRUECKT = "anonymous";
const HANDY_SPALTE = /handy_anrufer/;

const mandanten = vorspannMandanten({ kennung: "handy", anzahl: 17, angaben: { country: "DE" } });

const starteHermes = () =>
  starteHermesAufTestdatenbank({
    env: { ...mandanten.env, ...HANDY_UMGEBUNG },
    seed: seedState(mandanten.saat),
    vorStart: [{ text: "UPDATE tenant SET abo_zustand = 'aktiv'", werte: [] }],
  });

let hermes;
before(async () => {
  hermes = await starteHermes();
}, GRENZE);
after(() => hermes?.stop());

async function neuerKunde(srv = hermes) {
  const { id, e164 } = mandanten.naechster();
  const cookie = await anmeldenAls(srv.sql, id);
  return {
    id,
    klickt: () => fensterOeffnen(srv, cookie),
    klickAntwort: () => klicke(srv, cookie),
    bereich: () => kundenbereich(srv, cookie),
    gemerkt: () => gemerkt(srv, cookie),
    wirdAngerufen: (von, callSid) => rufeAn(srv, { von, an: e164, callSid }),
  };
}

async function angelegt(kunde) {
  const { rows } = await hermes.sql(
    `SELECT (SELECT count(*)::int FROM call WHERE tenant_id = $1) AS anrufe,
      (SELECT count(*)::int FROM leitungsplatz WHERE tenant_id = $1) AS leitungen`,
    [kunde.id],
  );
  return { ...rows[0] };
}

async function inZehnMinuten() {
  const { rows } = await hermes.sql("SELECT now() + interval '10 minutes' AS ende");
  return new Date(rows[0].ende).getTime();
}

test("Nach dem Klick auf „Mein Handy verbinden“ wartet Hermes zehn Minuten auf den Anruf", GRENZE, async () => {
  const kunde = await neuerKunde();
  assert.equal((await kunde.bereich()).handyFenster, null, "vor dem Klick ist kein Fenster offen");

  const fruehestens = await inZehnMinuten();
  await kunde.klickt();
  const spaetestens = await inZehnMinuten();

  const { bis, ...rest } = (await kunde.bereich()).handyFenster;
  assert.deepEqual(rest, { stand: "wartet", nummer: null });
  assert.equal(new Date(bis).toISOString(), bis, "bis ist ein ISO-Zeitpunkt");
  assert.ok(Date.parse(bis) >= fruehestens && Date.parse(bis) <= spaetestens, `bis ${bis} liegt zehn Minuten nach dem Klick`);
});

test("Ohne aktive Hermes-Nummer lässt sich kein Handy verbinden", GRENZE, async () => {
  const kunde = await neuerKunde();
  await hermes.sql("UPDATE number SET status = 'released', e164 = NULL WHERE tenant_id = $1", [kunde.id]);

  const { status, text } = await kunde.klickAntwort();

  assert.equal(status, HTTP_CONFLICT, text);
  assert.deepEqual(JSON.parse(text), { error: "no_active_number" });
  assert.equal((await kunde.bereich()).handyFenster, null);
});

test("Ohne Anmeldung lässt sich kein Handy verbinden", GRENZE, async () => {
  assert.equal((await klicke(hermes)).status, HTTP_UNAUTHORIZED);
});

test("Ein gesperrter Kunde kann kein Handy verbinden", GRENZE, async () => {
  const kunde = await neuerKunde();
  await hermes.sql("UPDATE tenant SET status = 'suspended' WHERE id = $1", [kunde.id]);

  const { status, text } = await kunde.klickAntwort();

  assert.equal(status, HTTP_FORBIDDEN, text);
  const { rows } = await hermes.sql("SELECT handy_fenster_bis FROM tenant WHERE id = $1", [kunde.id]);
  assert.deepEqual(rows, [{ handy_fenster_bis: null }]);
});

test("Fällt die Datenbank beim Klick auf „Mein Handy verbinden“ aus, erfährt der Kunde es und kann es danach erneut versuchen", GRENZE, async () => {
  const kunde = await neuerKunde();

  await hermes.stoeren.mitFehler(HANDY_SPALTE);
  let antwort;
  try {
    antwort = await kunde.klickAntwort();
  } finally {
    await hermes.stoeren.aufheben();
  }

  assert.equal(antwort.status, HTTP_SERVICE_UNAVAILABLE, antwort.text);
  assert.deepEqual(JSON.parse(antwort.text), { error: "private_number_not_saved" });
  assert.equal((await kunde.bereich()).handyFenster, null, "nach dem Ausfall ist kein Fenster offen");

  await kunde.klickt();
  assert.deepEqual(await kunde.gemerkt(), { stand: "wartet", nummer: null });
});

test("Der erste Anruf nach dem Klick wird abgewiesen, und der Kunde sieht die volle Nummer des Anrufers", GRENZE, async () => {
  const kunde = await neuerKunde();
  await kunde.klickt();

  assert.equal(await kunde.wirdAngerufen(HANDY), ABGEWIESEN);

  assert.deepEqual(await kunde.gemerkt(), { stand: "gesehen", nummer: HANDY });
  assert.deepEqual(await angelegt(kunde), { anrufe: 0, leitungen: 0 }, "der abgewiesene Anruf kostet nichts und belegt nichts");
});

test("Ruft dasselbe Handy im Fenster noch einmal an, wird es wieder abgewiesen", GRENZE, async () => {
  const kunde = await neuerKunde();
  await kunde.klickt();

  assert.equal(await kunde.wirdAngerufen(HANDY), ABGEWIESEN);
  assert.equal(await kunde.wirdAngerufen(HANDY), ABGEWIESEN);

  assert.deepEqual(await kunde.gemerkt(), { stand: "gesehen", nummer: HANDY });
});

test("Stellt der Anbieter den Bestätigungsanruf doppelt zu, wird er beide Male abgewiesen", GRENZE, async () => {
  const kunde = await neuerKunde();
  await kunde.klickt();

  assert.equal(await kunde.wirdAngerufen(HANDY, "CA-handy-doppelt"), ABGEWIESEN);
  assert.equal(await kunde.wirdAngerufen(HANDY, "CA-handy-doppelt"), ABGEWIESEN);

  assert.deepEqual(await angelegt(kunde), { anrufe: 0, leitungen: 0 });
});

test("Ruft im selben Fenster ein anderes Handy an, bekommt es ein normales Gespräch, und die gemerkte Nummer bleibt", GRENZE, async () => {
  const kunde = await neuerKunde();
  await kunde.klickt();
  assert.equal(await kunde.wirdAngerufen(HANDY), ABGEWIESEN);

  assert.equal(await kunde.wirdAngerufen(ANDERES_HANDY), GESPRAECH);

  assert.deepEqual(await kunde.gemerkt(), { stand: "gesehen", nummer: HANDY });
});

test("Ein Anruf mit unterdrückter Nummer wird abgewiesen, und der nächste mit sichtbarer Nummer wird gemerkt", GRENZE, async () => {
  const kunde = await neuerKunde();
  await kunde.klickt();

  assert.equal(await kunde.wirdAngerufen(UNTERDRUECKT), ABGEWIESEN);
  assert.deepEqual(await kunde.gemerkt(), { stand: "unterdrueckt", nummer: null });

  assert.equal(await kunde.wirdAngerufen(HANDY), ABGEWIESEN);
  assert.deepEqual(await kunde.gemerkt(), { stand: "gesehen", nummer: HANDY });
});

test("Sind die zehn Minuten vorbei, zeigt der Kundenbereich nichts mehr, und dasselbe Handy bekommt ein normales Gespräch", GRENZE, async () => {
  const kunde = await neuerKunde();
  await kunde.klickt();
  assert.equal(await kunde.wirdAngerufen(HANDY), ABGEWIESEN);
  await hermes.sql("UPDATE tenant SET handy_fenster_bis = now() - interval '1 second' WHERE id = $1", [kunde.id]);

  assert.equal((await kunde.bereich()).handyFenster, null);
  assert.equal(await kunde.wirdAngerufen(HANDY), GESPRAECH);
});

test("Das Fenster eines Kunden gilt nicht für Anrufe bei einem anderen Kunden", GRENZE, async () => {
  const kunde = await neuerKunde();
  const anderer = await neuerKunde();
  await kunde.klickt();

  assert.equal(await anderer.wirdAngerufen(HANDY), GESPRAECH);

  assert.deepEqual(await kunde.gemerkt(), { stand: "wartet", nummer: null });
  assert.equal(await anderer.gemerkt(), null);
});

test("Auch ohne Restminuten wird der Bestätigungsanruf abgewiesen und gemerkt", GRENZE, async () => {
  const kunde = await neuerKunde();
  await hermes.sql("UPDATE tenant SET abo_zustand = NULL WHERE id = $1", [kunde.id]);
  await kunde.klickt();

  assert.equal(await kunde.wirdAngerufen(HANDY), ABGEWIESEN);

  assert.deepEqual(await kunde.gemerkt(), { stand: "gesehen", nummer: HANDY });
  assert.equal(await kunde.wirdAngerufen(ANDERES_HANDY), ANSAGE, "der Kunde hat wirklich keine Minuten mehr");
});

test("Auch wenn alle Leitungen des Kunden belegt sind, wird der Bestätigungsanruf abgewiesen und gemerkt", GRENZE, async () => {
  const kunde = await neuerKunde();
  assert.equal(await kunde.wirdAngerufen(ANDERES_HANDY), GESPRAECH);
  assert.equal(await kunde.wirdAngerufen(DRITTES_HANDY), GESPRAECH);
  await kunde.klickt();

  assert.equal(await kunde.wirdAngerufen(HANDY), ABGEWIESEN);

  assert.deepEqual(await kunde.gemerkt(), { stand: "gesehen", nummer: HANDY });
  assert.equal(await kunde.wirdAngerufen(ANDERES_HANDY), ANSAGE, "die beiden Leitungen sind wirklich belegt");
});

test("Ein erneuter Klick vergisst den gemerkten Anrufer, die schon gespeicherte eigene Nummer gilt weiter", GRENZE, async () => {
  const kunde = await neuerKunde();
  await hermes.sql("UPDATE tenant SET private_number = '+4915100004567' WHERE id = $1", [kunde.id]);
  await kunde.klickt();
  assert.equal(await kunde.wirdAngerufen(HANDY), ABGEWIESEN);

  await kunde.klickt();

  assert.deepEqual(await kunde.gemerkt(), { stand: "wartet", nummer: null });
  assert.equal((await kunde.bereich()).privateNumber, "+49 151 ••• 67");
});

test("Kann Hermes den Anrufer nicht merken, läuft der Anruf als normales Gespräch, und das Fenster wartet weiter", GRENZE, async () => {
  const kunde = await neuerKunde();
  await kunde.klickt();
  const anrufer = "+4915166677788";

  await hermes.stoeren.mitFehler(HANDY_SPALTE);
  let ergebnis;
  try {
    ergebnis = await kunde.wirdAngerufen(anrufer);
  } finally {
    await hermes.stoeren.aufheben();
  }

  assert.equal(ergebnis, GESPRAECH);
  assert.deepEqual(await kunde.gemerkt(), { stand: "wartet", nummer: null });
});

test("Dauert das Merken des Anrufers drei Sekunden, wird der Bestätigungsanruf danach abgewiesen, und der Kunde sieht seine Nummer", GRENZE, async (t) => {
  const srv = await starteHermes();
  t.after(() => srv.stop());
  const kunde = await neuerKunde(srv);
  await kunde.klickt();
  await srv.uhr.anhalten();
  await srv.stoeren.haengend(HANDY_SPALTE);

  const anruf = kunde.wirdAngerufen(HANDY);
  await srv.warteBis(t, async () => (await srv.stoeren.gehalten()) > 0);
  await srv.uhr.vorstellen(3_000);
  await srv.stoeren.aufheben();

  assert.equal(await anruf, ABGEWIESEN);
  assert.deepEqual(await kunde.gemerkt(), { stand: "gesehen", nummer: HANDY });
});
