import { before, test } from "node:test";
import assert from "node:assert/strict";
import { seedCall } from "../helpers.js";
import { RENDER_ENV } from "../prod-env.js";
import { isoVor } from "../_iel-inbound-harness.js";
import {
  ANBIETER_WIRD_GEWAEHLT,
  HTTP_OK,
  HTTP_FORBIDDEN,
  HTTP_TOO_MANY,
  MIN_S,
  STUNDE_S,
  TAG_S,
  ZIEL,
  AT_ZIEL,
  aufbau,
  starteServer,
  rufe,
  anrufeVon,
  abgelehnt,
  gewaehlteAbsender,
} from "../helpers/ausgehende-sperren.js";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";

const ANDERES_ZIEL = "+4915199990000";
const ERSTES_ZIEL = "+4915112340001";
const ZWEITES_ZIEL = "+4915112340002";
const FRANZOESISCHES_ZIEL = "+33612345678";

const kunde = (name, tenant = {}) => ({ name, tenant: { ...kontingentSaat(), ...tenant } });
const frueher = (name, { vorS, to = ANDERES_ZIEL, nr = 0 }) =>
  seedCall({ id: `alt_${name}_${nr}`, tenantId: `t-${name}`, status: "completed", to, startedAt: isoVor(vorS) });
const neunzehnInDieserStunde = (name) => Array.from({ length: 19 }, (_, nr) => frueher(name, { vorS: MIN_S, to: `+49151999900${10 + nr}`, nr }));

const ABGELEHNTE_KUNDEN = [
  { wer: "Ein Kunde, dessen Identität nur per Code bestätigt ist,", zeile: kunde("otp", { kycLevel: "otp" }), grund: "kyc" },
  { wer: "Ein Kunde, dessen Identität nicht geprüft ist,", zeile: kunde("none", { kycLevel: "none" }), grund: "kyc" },
  { wer: "Ein Kunde, zu dem keine Prüfung der Identität gespeichert ist,", zeile: kunde("ohnekyc", { kycLevel: undefined }), grund: "kyc" },
  { wer: "Ein gesperrter Kunde", zeile: kunde("gesperrt", { status: "suspended" }), grund: "abo" },
  { wer: "Ein Kunde mit offener Zahlung", zeile: kunde("offen"), aboZustand: "zahlung_offen", grund: "abo" },
  { wer: "Ein Kunde mit beendetem Abo", zeile: kunde("beendet"), aboZustand: "beendet", grund: "abo" },
  { wer: "Ein Kunde ohne Namen", zeile: kunde("ohnename", { ownerName: "" }), grund: "keine_identitaet" },
  { wer: "Ein Kunde ohne eigene Hermes-Nummer", zeile: { ...kunde("ohnenummer"), nr: null }, grund: "keine_tenant_nummer" },
];
const FREIGESCHALTETE_KUNDEN = [
  { was: "ohne gespeicherten Abo-Zustand", zeile: kunde("ok") },
  { was: "mit aktivem Abo", zeile: kunde("aktiv"), aboZustand: "aktiv" },
];

const SAAT = aufbau(
  [
    ...ABGELEHNTE_KUNDEN.map(({ zeile }) => zeile),
    ...FREIGESCHALTETE_KUNDEN.map(({ zeile }) => zeile),
    ...["global", "ueberglobal", "eins", "vorbei", "knapp", "innen", "aussen", "andere", "at", "frei"].map((name) => kunde(name)),
  ],
  {
    profile: {
      ueberglobal: { maxCallsPerHour: 25 },
      eins: { maxCallsPerHour: 1 },
      vorbei: { maxCallsPerHour: 1 },
      knapp: { maxCallsPerHour: 1 },
      at: { allowedCountryCodes: ["+43"] },
    },
    calls: [
      ...neunzehnInDieserStunde("global"),
      ...neunzehnInDieserStunde("ueberglobal"),
      frueher("vorbei", { vorS: STUNDE_S + MIN_S }),
      frueher("knapp", { vorS: STUNDE_S - MIN_S }),
      frueher("innen", { vorS: TAG_S - STUNDE_S, to: ZIEL }),
      frueher("aussen", { vorS: TAG_S + STUNDE_S, to: ZIEL }),
      frueher("andere", { vorS: MIN_S }),
    ],
  },
);
const KOPIE_SETZEN_SQL = "UPDATE tenant SET abo_zustand = $2 WHERE id = $1";

let srv;
before(async (t) => {
  srv = await starteServer(t, {
    seed: SAAT,
    env: { ...ANBIETER_WIRD_GEWAEHLT, MAX_CALLS_PER_HOUR: RENDER_ENV.MAX_CALLS_PER_HOUR, PER_TARGET_CALL_CAP: "1", ALLOWED_COUNTRY_CODES: "+43,+49" },
  });
  for (const { zeile, aboZustand } of [...ABGELEHNTE_KUNDEN, ...FREIGESCHALTETE_KUNDEN])
    if (aboZustand) await srv.sql(KOPIE_SETZEN_SQL, [`t-${zeile.name}`, aboZustand]);
});

const absenderVon = (name) => SAAT.numbers.find(({ tenantId }) => tenantId === `t-${name}`)?.e164;
const wahlenVon = (name) => gewaehlteAbsender(srv).filter((from) => from === absenderVon(name)).length;

async function darfAnrufen(name, to = ZIEL) {
  const antwort = await rufe(srv, name, { to });
  assert.equal(antwort.status, HTTP_OK, JSON.stringify(antwort.body));
}

for (const { wer, zeile, grund } of ABGELEHNTE_KUNDEN)
  test(`${wer} kann nicht anrufen: 403 ${grund}, kein gespeicherter Anruf, keine Wahl beim Anbieter`, async () => {
    abgelehnt(await rufe(srv, zeile.name), [HTTP_FORBIDDEN, grund], grund);

    assert.deepEqual(await anrufeVon(srv, zeile.name), []);
    assert.equal(wahlenVon(zeile.name), 0);
  });

test("Eine Identität, die Hermes nicht kennt, kann nicht anrufen: 403 tenant_unbekannt", async () => {
  abgelehnt(await rufe(srv, "unbekannt"), [HTTP_FORBIDDEN, "tenant_unbekannt"], "tenant_unbekannt");
});

for (const { was, zeile } of FREIGESCHALTETE_KUNDEN)
  test(`Ein freigeschalteter Kunde ${was} kann anrufen, und beim Anbieter wird genau einmal gewählt`, async () => {
    await darfAnrufen(zeile.name);

    assert.equal((await anrufeVon(srv, zeile.name)).length, 1);
    assert.equal(wahlenVon(zeile.name), 1);
  });

for (const { was, name } of [
  { was: "ohne eigenes Stundenlimit", name: "global" },
  { was: "mit einem eigenen Stundenlimit von 25", name: "ueberglobal" },
])
  test(`Ein Kunde ${was} startet in Produktion 20 Anrufe je Stunde, der 21. wird mit stundenlimit abgelehnt`, async () => {
    await darfAnrufen(name, ERSTES_ZIEL);

    abgelehnt(await rufe(srv, name, { to: ZWEITES_ZIEL }), [HTTP_TOO_MANY, "stundenlimit"], "stundenlimit");
  });

test("Ein Kunde mit einem eigenen Stundenlimit von 1 startet einen Anruf, der zweite wird mit stundenlimit abgelehnt", async () => {
  await darfAnrufen("eins", ERSTES_ZIEL);

  abgelehnt(await rufe(srv, "eins", { to: ZWEITES_ZIEL }), [HTTP_TOO_MANY, "stundenlimit"], "stundenlimit");
});

test("Ein Anruf vor 61 Minuten zählt nicht mehr zum Stundenlimit", async () => {
  await darfAnrufen("vorbei");
});

test("Ein Anruf vor 59 Minuten zählt noch zum Stundenlimit", async () => {
  abgelehnt(await rufe(srv, "knapp"), [HTTP_TOO_MANY, "stundenlimit"], "stundenlimit");
});

test("Hat ein Kunde ein Ziel so oft angerufen wie erlaubt, wird der nächste Anruf dorthin mit ziel_limit abgelehnt, Anrufe an andere Ziele zählen nicht", async () => {
  await darfAnrufen("andere");

  abgelehnt(await rufe(srv, "andere"), [HTTP_TOO_MANY, "ziel_limit"], "ziel_limit");
});

test("Ein Anruf an dasselbe Ziel vor 23 Stunden zählt noch zum Limit je Ziel", async () => {
  abgelehnt(await rufe(srv, "innen"), [HTTP_TOO_MANY, "ziel_limit"], "ziel_limit");
});

test("Ein Anruf an dasselbe Ziel vor 25 Stunden zählt nicht mehr zum Limit je Ziel", async () => {
  await darfAnrufen("aussen");
});

test("Ein Kunde, dessen Profil nur Österreich erlaubt, kann nach Österreich anrufen, aber nicht nach Deutschland", async () => {
  abgelehnt(await rufe(srv, "at"), [HTTP_FORBIDDEN, "land"], "land");

  await darfAnrufen("at", AT_ZIEL);
});

test("Ein Kunde ohne eigene Länderliste kann in jedes von Hermes freigegebene Land anrufen, in ein anderes nicht", async () => {
  abgelehnt(await rufe(srv, "frei", { to: FRANZOESISCHES_ZIEL }), [HTTP_FORBIDDEN, "land"], "land");

  await darfAnrufen("frei");
  await darfAnrufen("frei", AT_ZIEL);
});
