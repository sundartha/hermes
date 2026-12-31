import assert from "node:assert/strict";
import { before, beforeEach, test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { starteBetterStackAttrappe } from "../gemeinsam/better-stack-attrappe.mjs";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";
import { leerePreisliste, saeeFestePreisliste } from "../gemeinsam/preisliste-saat.js";
import { captureToolHandlers } from "../gemeinsam/werkzeug-registrierung.js";
import { ANBIETER_WIRD_GEWAEHLT, aufbau, neueAnrufe, rufe, starteServer, wahlenBeimAnbieter } from "../helpers/ausgehende-sperren.js";
import { mitTexterzeugung } from "../helpers/texterzeugung.js";
import { withFetch } from "../helpers.js";

const GRENZE = Object.freeze({ timeout: 120_000 });
const ITALIENISCHES_HANDY = "+393331234567";
const KEIN_PREIS = Object.freeze({ status: 403, body: { error: "kein_preis", reason: "kein_preis" } });
const PRUEFUNG_GESCHEITERT = Object.freeze({ status: 503, body: { error: "gate_error", reason: "gate_error" } });
const KEINE_ANRUFE = "preisliste:anruf";
const LADEN_GESCHEITERT = Object.freeze({ id: "preisliste:laden", status: "alert" });
const ALARM = Object.freeze({ id: KEINE_ANRUFE, status: "alert" });
const ENTWARNUNG = Object.freeze({ id: KEINE_ANRUFE, status: "resolved" });
const KUNDEN = [
  ...["ohneziel", "leer", "unlesbar", "gemeldet", "haengt", "ungespeichert", "bezahlnummer", "notruf"].map((name) => ({ name, tenant: kontingentSaat() })),
  { name: "ohneminuten", tenant: { ...kontingentSaat(), stripeCurrentPeriodStart: null } },
];

async function starteMitBetterStack(t, attrappe = {}) {
  const betterStack = await starteBetterStackAttrappe(attrappe);
  t.after(() => betterStack.close());
  const srv = await starteServer(t, { env: { ...ANBIETER_WIRD_GEWAEHLT, BETTERSTACK_ALERT_URL: betterStack.url }, seed: aufbau(KUNDEN) });
  await srv.hintergrund.abwarten();
  await srv.hintergrund.anhalten();
  await srv.uhr.anhalten();
  return { srv, betterStack };
}

let srv;
let betterStack;
let vorher;
const gewaehltUndGespeichert = async () => ({ wahlen: wahlenBeimAnbieter(srv), anrufe: (await neueAnrufe(srv)).length });

before(async (t) => {
  ({ srv, betterStack } = await starteMitBetterStack(t));
});

beforeEach(async () => {
  await srv.hintergrund.abwarten();
  await saeeFestePreisliste(srv.sql);
  await srv.sql("DELETE FROM outage_alert");
  betterStack.meldungen.length = 0;
  vorher = await gewaehltUndGespeichert();
});

const vorfaelle = () => betterStack.meldungen.map(({ id, status }) => ({ id, status }));
const vorfallKeineAnrufe = () => vorfaelle().filter(({ id }) => id === KEINE_ANRUFE);
const stuendlicherLauf = () => Promise.allSettled([srv.hintergrund.starte("preisliste")]);

test("Steht das Ziel nicht in der geladenen Preisliste, startet kein Anruf: 403 kein_preis, keine Wahl, kein gespeicherter Anruf, keine Meldung an den Betreiber", GRENZE, async () => {
  await srv.sql("DELETE FROM telnyx_preis WHERE zielvorwahl IN ('3', '39333')");

  assert.deepEqual(await rufe(srv, "ohneziel", { to: ITALIENISCHES_HANDY }), KEIN_PREIS);

  await srv.hintergrund.abwarten();
  assert.deepEqual(await gewaehltUndGespeichert(), vorher);
  assert.deepEqual(vorfaelle(), []);
});

const AUSFAELLE = [
  { was: "leer", kunde: "leer", falleAus: () => leerePreisliste(srv.sql), behebe: () => saeeFestePreisliste(srv.sql) },
  {
    was: "nicht lesbar",
    kunde: "unlesbar",
    falleAus: () => srv.sql("ALTER TABLE telnyx_preis RENAME TO telnyx_preis_nicht_lesbar"),
    behebe: () => srv.sql("ALTER TABLE IF EXISTS telnyx_preis_nicht_lesbar RENAME TO telnyx_preis"),
  },
];

for (const { was, kunde, falleAus, behebe } of AUSFAELLE) {
  test(`Ist die Preisliste ${was}, startet kein Anruf, fünf Ablehnungen ergeben eine Meldung an den Betreiber, und die gilt erst als behoben, wenn die Preise wieder da sind und Anrufe starten`, GRENZE, async (t) => {
    t.after(behebe);
    await falleAus();

    const antworten = [];
    for (let anruf = 0; anruf < 5; anruf += 1) antworten.push(await rufe(srv, kunde));

    await srv.hintergrund.abwarten();
    assert.deepEqual(antworten, [PRUEFUNG_GESCHEITERT, PRUEFUNG_GESCHEITERT, PRUEFUNG_GESCHEITERT, PRUEFUNG_GESCHEITERT, PRUEFUNG_GESCHEITERT]);
    assert.deepEqual(await gewaehltUndGespeichert(), vorher);
    assert.deepEqual(vorfaelle(), [ALARM]);
    assert.match(betterStack.meldungen[0].text, /Preisliste[^]*keine Anrufe/);

    await stuendlicherLauf();
    assert.deepEqual(vorfallKeineAnrufe(), [ALARM], `die Preisliste ist noch ${was}`);

    await behebe();
    await stuendlicherLauf();
    assert.deepEqual(vorfallKeineAnrufe(), [ALARM, ENTWARNUNG], "die Preisliste ist wieder da");
    assert.equal((await rufe(srv, kunde)).status, 200);
  });
}

test("Ist das Laden der Preisliste schon als gescheitert gemeldet, erfährt der Betreiber beim ersten abgelehnten Anruf trotzdem, dass keine Anrufe starten", GRENZE, async () => {
  await leerePreisliste(srv.sql);
  await stuendlicherLauf();
  assert.deepEqual(vorfaelle(), [LADEN_GESCHEITERT], "Vorbedingung: das Laden ist gescheitert und gemeldet");

  assert.deepEqual(await rufe(srv, "gemeldet"), PRUEFUNG_GESCHEITERT);

  await srv.hintergrund.abwarten();
  assert.deepEqual(vorfaelle(), [LADEN_GESCHEITERT, ALARM]);
  assert.match(betterStack.meldungen[1].text, /Preisliste[^]*keine Anrufe/);
});

test("Antwortet Better Stack nicht auf die Meldung zur Preisliste, bekommt der Aufrufer trotzdem sofort seine Ablehnung", GRENZE, async (t) => {
  const haengend = await starteMitBetterStack(t, { halten: true });
  await leerePreisliste(haengend.srv.sql);

  assert.deepEqual(await rufe(haengend.srv, "haengt"), PRUEFUNG_GESCHEITERT);

  await haengend.betterStack.aufMeldungen(1);
  haengend.betterStack.freigeben();
});

test("Lässt sich die Meldung zur Preisliste nicht speichern, bekommt der Aufrufer trotzdem seine Ablehnung, und Hermes läuft weiter", GRENZE, async (t) => {
  await leerePreisliste(srv.sql);
  t.after(() => srv.sql("ALTER TABLE outage_alert_nicht_lesbar RENAME TO outage_alert"));
  await srv.sql("ALTER TABLE outage_alert RENAME TO outage_alert_nicht_lesbar");

  assert.deepEqual(await rufe(srv, "ungespeichert"), PRUEFUNG_GESCHEITERT);

  await srv.hintergrund.abwarten();
  assert.equal((await abrufMitFrist(`${srv.localUrl}/healthz`)).status, 200);
});

test("Hat der Kunde keine Restminuten, bleibt der Grund minutes, auch wenn die Preisliste leer ist", GRENZE, async () => {
  await leerePreisliste(srv.sql);

  assert.deepEqual(await rufe(srv, "ohneminuten"), { status: 402, body: { error: "minutes", reason: "minutes" } });
});

const ABLEHNUNGEN_VOR_DER_PREISABFRAGE = [
  { was: "eine Bezahlnummer", kunde: "bezahlnummer", to: "+19005551234", antwort: { status: 403, body: { error: "denylist", reason: "denylist" } } },
  { was: "der Notruf", kunde: "notruf", to: "112", antwort: { status: 400, body: { error: "invalid_e164", reason: "format" } } },
];

for (const { was, kunde, to, antwort } of ABLEHNUNGEN_VOR_DER_PREISABFRAGE) {
  test(`Bei leerer Preisliste wird ${was} (${to}) wegen der Nummer abgelehnt, ohne Preisabfrage: keine Wahl, keine Meldung an den Betreiber`, GRENZE, async () => {
    await leerePreisliste(srv.sql);

    assert.deepEqual(await rufe(srv, kunde, { to }), antwort);

    await srv.hintergrund.abwarten();
    assert.deepEqual(await gewaehltUndGespeichert(), vorher);
    assert.deepEqual(vorfaelle(), []);
  });
}

test("Das Betreiberkonto ruft auch bei leerer Preisliste an", GRENZE, async (t) => {
  await leerePreisliste(srv.sql);

  const { status, body } = await rufe(srv, null);

  assert.equal(status, 200, JSON.stringify(body));
  await srv.warteBis(t, () => wahlenBeimAnbieter(srv) === vorher.wahlen + 1, [srv.vorspannAttrappe.ereignisse]);
});

test("place_call sagt bei einem Ziel ohne Preis, dass Hermes diese Nummer nicht anrufen kann und nicht angerufen hat", async () => {
  const placeCall = captureToolHandlers(mitTexterzeugung({ scopedTenant: "t_en", language: "en", consultAllowed: true })).get("place_call");
  const abgelehnt = async () => Response.json(KEIN_PREIS.body, { status: KEIN_PREIS.status });
  const auftrag = { to: ITALIENISCHES_HANDY, objective: "Book a table", opening_sentence: "I am calling to book a table for two.", language: "en" };

  const ergebnis = await withFetch(abgelehnt, () => placeCall(auftrag));

  assert.deepEqual({ isError: ergebnis.isError, content: ergebnis.content }, { isError: true, content: [{ type: "text", text: "Hermes cannot call this number. No call was placed." }] });
});
