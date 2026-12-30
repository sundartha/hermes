import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { ABGEWIESEN, GESPRAECH, HANDY_UMGEBUNG, anmeldenAls, entferne, fensterOeffnen, kundenbereich, rufeAn, sendeAlsKunde } from "../helpers/handy-verbinden.js";
import { vorspannMandanten } from "../gemeinsam/vorspann-fahrzeug.js";
import { seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";

const GRENZE = { timeout: 120_000 };
const HTTP_OK = 200;
const HTTP_UNAUTHORIZED = 401;
const HTTP_FORBIDDEN = 403;
const HTTP_NOT_FOUND = 404;
const HTTP_SERVICE_UNAVAILABLE = 503;
const EIGENE_NUMMER = "+4915100004567";
const HANDY = "+4915112345678";
const HANDY_SPALTE = /handy_anrufer/;
const AUDIT_ZEILE = /\[audit\] self_service_private_number .*/g;

const mandanten = vorspannMandanten({ kennung: "handy_weg", anzahl: 10, angaben: { country: "DE" } });

let hermes;
before(async () => {
  hermes = await starteHermesAufTestdatenbank({
    env: { ...mandanten.env, ...HANDY_UMGEBUNG },
    seed: seedState(mandanten.saat),
    vorStart: [{ text: "UPDATE tenant SET abo_zustand = 'aktiv'", werte: [] }],
  });
}, GRENZE);
after(() => hermes?.stop());

async function neuerKunde({ eigeneNummer = EIGENE_NUMMER } = {}) {
  const { id, e164 } = mandanten.naechster();
  const cookie = await anmeldenAls(hermes.sql, id);
  await hermes.sql("UPDATE tenant SET private_number = $2 WHERE id = $1", [id, eigeneNummer]);
  return {
    id,
    cookie,
    klickt: () => fensterOeffnen(hermes, cookie),
    entfernt: () => entferne(hermes, cookie),
    wirdAngerufen: (von) => rufeAn(hermes, { von, an: e164 }),
    async gespeichert() {
      const { rows } = await hermes.sql("SELECT private_number FROM tenant WHERE id = $1", [id]);
      return rows[0].private_number;
    },
    bereich: async () => {
      const { privateNumber, handyFenster } = await kundenbereich(hermes, cookie);
      return { privateNumber, handyFenster };
    },
  };
}

function istEntfernt({ status, text }) {
  assert.equal(status, HTTP_OK, text);
  assert.deepEqual(JSON.parse(text), { ok: true });
}

async function beiAusfallDerDatenbank(arbeit) {
  await hermes.stoeren.mitFehler(HANDY_SPALTE);
  try {
    return await arbeit();
  } finally {
    await hermes.stoeren.aufheben();
  }
}

test("Nach „Entfernen“ ist die eigene Nummer des Kunden weg", GRENZE, async () => {
  const kunde = await neuerKunde();

  istEntfernt(await kunde.entfernt());

  assert.deepEqual(await kunde.bereich(), { privateNumber: null, handyFenster: null });
  assert.equal(await kunde.gespeichert(), null);
});

test("„Entfernen“ beendet auch ein begonnenes Verbinden, und das eben gesehene Handy bekommt wieder ein normales Gespräch", GRENZE, async () => {
  const kunde = await neuerKunde();
  await kunde.klickt();
  assert.equal(await kunde.wirdAngerufen(HANDY), ABGEWIESEN);

  istEntfernt(await kunde.entfernt());

  assert.deepEqual(await kunde.bereich(), { privateNumber: null, handyFenster: null });
  assert.equal(await kunde.wirdAngerufen(HANDY), GESPRAECH);
});

test("Ohne gespeicherte Nummer gelingt „Entfernen“ genauso", GRENZE, async () => {
  const kunde = await neuerKunde({ eigeneNummer: null });

  istEntfernt(await kunde.entfernt());

  assert.deepEqual(await kunde.bereich(), { privateNumber: null, handyFenster: null });
});

test("„Entfernen“ lässt die Nummer eines anderen Kunden stehen", GRENZE, async () => {
  const kunde = await neuerKunde();
  const anderer = await neuerKunde();

  istEntfernt(await kunde.entfernt());

  assert.equal(await anderer.gespeichert(), EIGENE_NUMMER);
});

test("Ohne Anmeldung lässt sich keine Nummer entfernen", GRENZE, async () => {
  const { status, text } = await entferne(hermes, null);

  assert.equal(status, HTTP_UNAUTHORIZED, text);
});

test("Ein gesperrter Kunde kann seine Nummer nicht entfernen", GRENZE, async () => {
  const kunde = await neuerKunde();
  await hermes.sql("UPDATE tenant SET status = 'suspended' WHERE id = $1", [kunde.id]);

  const { status, text } = await kunde.entfernt();

  assert.equal(status, HTTP_FORBIDDEN, text);
  assert.equal(await kunde.gespeichert(), EIGENE_NUMMER);
});

test("Fällt die Datenbank beim Entfernen aus, meldet Hermes das, die Nummer bleibt, und der nächste Versuch gelingt", GRENZE, async () => {
  const kunde = await neuerKunde();

  const { status, text } = await beiAusfallDerDatenbank(kunde.entfernt);

  assert.equal(status, HTTP_SERVICE_UNAVAILABLE, text);
  assert.deepEqual(JSON.parse(text), { error: "private_number_not_saved" });
  assert.equal(await kunde.gespeichert(), EIGENE_NUMMER);

  istEntfernt(await kunde.entfernt());
  assert.equal(await kunde.gespeichert(), null);
});

test("Das Audit hält gescheitertes und gelungenes Entfernen fest und nennt die Nummer nicht", GRENZE, async (t) => {
  const kunde = await neuerKunde();
  const vorher = hermes.stdout.length;
  const auditZeilen = () => hermes.stdout.slice(vorher).match(AUDIT_ZEILE) ?? [];

  const gescheitert = await beiAusfallDerDatenbank(kunde.entfernt);
  assert.equal(gescheitert.status, HTTP_SERVICE_UNAVAILABLE, gescheitert.text);
  istEntfernt(await kunde.entfernt());
  await hermes.warteBis(t, () => auditZeilen().length === 2);

  assert.deepEqual(auditZeilen().map((zeile) => zeile.replace(/^.* ip=\S+ /, "")), ["outcome=not_saved", "outcome=cleared"]);
});

test("Eine eingetippte Nummer lässt sich nicht mehr speichern, die alte Adresse gibt es nicht mehr", GRENZE, async () => {
  const kunde = await neuerKunde({ eigeneNummer: null });

  const { status, text } = await sendeAlsKunde(hermes, kunde.cookie, { pfad: "/api/self-service/private-number", koerper: { privateNumber: HANDY } });

  assert.equal(status, HTTP_NOT_FOUND, text);
  assert.equal(await kunde.gespeichert(), null);
});
