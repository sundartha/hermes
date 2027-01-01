import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { ABGEWIESEN, HANDY_UMGEBUNG, anmeldenAls, bestaetige, fensterOeffnen, gemerkt, kundenbereich, rufeAn } from "../helpers/handy-verbinden.js";
import { vorspannMandanten } from "../gemeinsam/vorspann-fahrzeug.js";
import { seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";

const GRENZE = { timeout: 120_000 };
const HTTP_OK = 200;
const HTTP_UNAUTHORIZED = 401;
const HTTP_FORBIDDEN = 403;
const HTTP_CONFLICT = 409;
const HTTP_SERVICE_UNAVAILABLE = 503;
const HANDY = "+4915112345678";
const HANDY_MASKIERT = "+49 151 ••• 78";
const ANDERES_HANDY = "+4915187654321";
const ALTE_NUMMER = "+4915100004567";
const ALTE_NUMMER_MASKIERT = "+49 151 ••• 67";
const UNTERDRUECKT = "anonymous";
const HANDY_SPALTE = /handy_anrufer/;

const mandanten = vorspannMandanten({ kennung: "handy_ok", anzahl: 12, angaben: { country: "DE" } });

let hermes;
before(async () => {
  hermes = await starteHermesAufTestdatenbank({
    env: { ...mandanten.env, ...HANDY_UMGEBUNG },
    seed: seedState(mandanten.saat),
    vorStart: [{ text: "UPDATE tenant SET abo_zustand = 'aktiv'", werte: [] }],
  });
}, GRENZE);
after(() => hermes?.stop());

async function neuerKunde({ eigeneNummer = null } = {}) {
  const { id, e164 } = mandanten.naechster();
  const cookie = await anmeldenAls(hermes.sql, id);
  await hermes.sql("UPDATE tenant SET private_number = $2 WHERE id = $1", [id, eigeneNummer]);
  return {
    id,
    klickt: () => fensterOeffnen(hermes, cookie),
    bestaetigt: (koerper) => bestaetige(hermes, cookie, koerper),
    eigeneNummer: async () => (await kundenbereich(hermes, cookie)).privateNumber,
    gemerkt: () => gemerkt(hermes, cookie),
    wirdAngerufen: (von) => rufeAn(hermes, { von, an: e164 }),
  };
}

async function kundeMitGemerktemAnrufer(von, angaben) {
  const kunde = await neuerKunde(angaben);
  await kunde.klickt();
  assert.equal(await kunde.wirdAngerufen(von), ABGEWIESEN);
  return kunde;
}

function istGespeichert({ status, text }, gekuerzt = HANDY_MASKIERT) {
  assert.equal(status, HTTP_OK, text);
  assert.deepEqual(JSON.parse(text), { ok: true, privateNumber: gekuerzt });
}

function istAbgelehnt({ status, text }, lage) {
  assert.equal(status, HTTP_CONFLICT, `${lage}: ${text}`);
  assert.deepEqual(JSON.parse(text), { error: "private_number_not_confirmed" }, lage);
}

test("Das OK mit der angezeigten Nummer speichert sie als eigene Nummer und schließt das Fenster", GRENZE, async () => {
  const kunde = await kundeMitGemerktemAnrufer(HANDY);

  istGespeichert(await kunde.bestaetigt({ privateNumber: HANDY }));

  assert.equal(await kunde.eigeneNummer(), HANDY_MASKIERT);
  assert.equal(await kunde.gemerkt(), null);
});

test("Eine andere als die angezeigte Nummer wird nicht gespeichert, und das Fenster bleibt offen", GRENZE, async () => {
  const kunde = await kundeMitGemerktemAnrufer(HANDY);

  istAbgelehnt(await kunde.bestaetigt({ privateNumber: ANDERES_HANDY }), "andere Nummer");

  assert.equal(await kunde.eigeneNummer(), null);
  assert.deepEqual(await kunde.gemerkt(), { stand: "gesehen", nummer: HANDY });
});

test("Sind die zehn Minuten vorbei, speichert das OK nichts mehr", GRENZE, async () => {
  const kunde = await kundeMitGemerktemAnrufer(HANDY);
  await hermes.sql("UPDATE tenant SET handy_fenster_bis = now() - interval '1 second' WHERE id = $1", [kunde.id]);

  istAbgelehnt(await kunde.bestaetigt({ privateNumber: HANDY }), "Fenster abgelaufen");

  assert.equal(await kunde.eigeneNummer(), null);
});

test("Nach einem erneuten Klick gilt das OK für die vorher angezeigte Nummer nicht mehr", GRENZE, async () => {
  const kunde = await kundeMitGemerktemAnrufer(HANDY);
  await kunde.klickt();

  istAbgelehnt(await kunde.bestaetigt({ privateNumber: HANDY }), "Nummer aus dem vorigen Fenster");

  assert.equal(await kunde.eigeneNummer(), null);
  assert.deepEqual(await kunde.gemerkt(), { stand: "wartet", nummer: null });
});

test("Solange niemand angerufen hat, lässt sich keine Nummer bestätigen", GRENZE, async () => {
  const kunde = await neuerKunde();
  await kunde.klickt();

  istAbgelehnt(await kunde.bestaetigt({ privateNumber: HANDY }), "noch kein Anruf");

  assert.equal(await kunde.eigeneNummer(), null);
});

test("Nach einem Anruf mit unterdrückter Nummer überschreibt kein OK die gespeicherte eigene Nummer", GRENZE, async () => {
  const kunde = await kundeMitGemerktemAnrufer(UNTERDRUECKT, { eigeneNummer: ALTE_NUMMER });

  istAbgelehnt(await kunde.bestaetigt({ privateNumber: "" }), "leerer Text");
  istAbgelehnt(await kunde.bestaetigt({}), "ohne Feld");
  istAbgelehnt(await kunde.bestaetigt({ privateNumber: null }), "null");
  istAbgelehnt(await kunde.bestaetigt({ privateNumber: 4915112345678 }), "Zahl");
  istAbgelehnt(await kunde.bestaetigt([]), "Liste statt Objekt");

  assert.equal(await kunde.eigeneNummer(), ALTE_NUMMER_MASKIERT);
  assert.deepEqual(await kunde.gemerkt(), { stand: "unterdrueckt", nummer: null });
});

test("Beim Wechsel des Handys gilt die alte eigene Nummer bis zum OK, danach die neue", GRENZE, async () => {
  const kunde = await kundeMitGemerktemAnrufer(HANDY, { eigeneNummer: ALTE_NUMMER });
  assert.equal(await kunde.eigeneNummer(), ALTE_NUMMER_MASKIERT);

  istGespeichert(await kunde.bestaetigt({ privateNumber: HANDY }));

  assert.equal(await kunde.eigeneNummer(), HANDY_MASKIERT);
});

test("Ein Kunde mit Konto in Deutschland kann ein österreichisches Handy verbinden", GRENZE, async () => {
  const kunde = await kundeMitGemerktemAnrufer("+436601234567");

  istGespeichert(await kunde.bestaetigt({ privateNumber: "+436601234567" }), "+43 660 ••• 67");

  assert.equal(await kunde.eigeneNummer(), "+43 660 ••• 67");
});

test("Ein Kunde kann die bei einem anderen Kunden gemerkte Nummer nicht bestätigen", GRENZE, async () => {
  const kunde = await kundeMitGemerktemAnrufer(HANDY);
  const anderer = await neuerKunde();
  await anderer.klickt();

  istAbgelehnt(await anderer.bestaetigt({ privateNumber: HANDY }), "Nummer eines anderen Kunden");

  assert.equal(await anderer.eigeneNummer(), null);
  assert.equal(await kunde.eigeneNummer(), null);
  assert.deepEqual(await kunde.gemerkt(), { stand: "gesehen", nummer: HANDY });
});

test("Ohne Anmeldung lässt sich keine Nummer bestätigen", GRENZE, async () => {
  const { status, text } = await bestaetige(hermes, null, { privateNumber: HANDY });

  assert.equal(status, HTTP_UNAUTHORIZED, text);
});

test("Ein gesperrter Kunde kann keine Nummer bestätigen", GRENZE, async () => {
  const kunde = await kundeMitGemerktemAnrufer(HANDY, { eigeneNummer: ALTE_NUMMER });
  await hermes.sql("UPDATE tenant SET status = 'suspended' WHERE id = $1", [kunde.id]);

  const { status, text } = await kunde.bestaetigt({ privateNumber: HANDY });

  assert.equal(status, HTTP_FORBIDDEN, text);
  const { rows } = await hermes.sql("SELECT private_number FROM tenant WHERE id = $1", [kunde.id]);
  assert.deepEqual(rows, [{ private_number: ALTE_NUMMER }]);
});

test("Fällt die Datenbank beim OK aus, meldet Hermes das, und der Kunde kann danach noch bestätigen", GRENZE, async () => {
  const kunde = await kundeMitGemerktemAnrufer(HANDY);

  await hermes.stoeren.mitFehler(HANDY_SPALTE);
  let gestoert;
  try {
    gestoert = await kunde.bestaetigt({ privateNumber: HANDY });
  } finally {
    await hermes.stoeren.aufheben();
  }

  assert.equal(gestoert.status, HTTP_SERVICE_UNAVAILABLE, gestoert.text);
  assert.deepEqual(JSON.parse(gestoert.text), { error: "private_number_not_saved" });
  assert.equal(await kunde.eigeneNummer(), null);
  istGespeichert(await kunde.bestaetigt({ privateNumber: HANDY }));
});
