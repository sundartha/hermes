import assert from "node:assert/strict";
import test from "node:test";

import {
  anrufAnBis,
  mandantenAbruf,
  mitHermesAufPostgresMitMandanten,
  neueAnrufe,
  postgresVorhanden,
  transkriptSql,
} from "./hermes-mit-postgres.js";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const HTTP_NOT_FOUND = 404;
const HTTP_TOO_MANY = 429;
const NICHT_GEFUNDEN = "not_found";
const ERGEBNIS_ABFRAGE_MS = "200";
const GEMEINSAME_ENV = { CONSULT_ENABLED: "true", ASSISTANT_CONTEXT_ENABLED: "true", ELEVENLABS_PLAETZE: "100" };

const mandant = (name, stelle, angaben = {}) =>
  Object.freeze({ id: `tenant_mand_${name}`, sub: `sub-mand-${name}`, e164: `+49305550001${stelle}`, ...kontingentSaat(), ...angaben });

const EIGENE_NUMMER = "+4915112340999";
const LIMIT = { a: mandant("limit_a", "01"), b: mandant("limit_b", "02") };
const LESEN = { a: mandant("lesen_a", "03"), b: mandant("lesen_b", "04") };
const STEUERN = { a: mandant("steuern_a", "05"), b: mandant("steuern_b", "06") };
const EXPORT = { a: mandant("export_a", "07", { privateNumber: EIGENE_NUMMER }), b: mandant("export_b", "08") };

const GESPRAECH = Object.freeze([
  ["agent", "Guten Tag, hier ist die KI-Assistentin von Mandant Test."],
  ["caller", "Ja, bitte sehr, worum geht es?"],
  ["agent", "Ich moechte einen Termin am Donnerstag vereinbaren."],
  ["caller", "Donnerstag um zehn Uhr passt."],
]);
const GESPRAECH_TEXTE = GESPRAECH.map(([, text]) => text);
const SEGMENT_SQL = "INSERT INTO transcript_segment (call_id, tenant_id, role, text, at) VALUES ($1,$2,$3,$4,$5)";
const SEGMENT_ZEIT = "2026-01-01T10:00:00.000Z";
const VORSPANN_ZEILEN = 1;
const texteVon = (zeilen) => zeilen.slice(VORSPANN_ZEILEN).map((zeile) => zeile.text);

const ANRUFE_JE_MANDANT_SQL =
  "SELECT tenant_id, count(*)::int AS anzahl FROM call GROUP BY tenant_id ORDER BY tenant_id";

const gestartet = (anruf) => Boolean(anruf.konversation);

function mitMandanten(t, { env, paare }, lauf) {
  const optionen = {
    env: { ELEVENLABS_RESULT_POLL_MS: ERGEBNIS_ABFRAGE_MS, ...env },
    mandanten: paare.flatMap(({ a, b }) => [a, b]),
  };
  return mitHermesAufPostgresMitMandanten(t, optionen, (hermes) => lauf({ ...hermes, ziel: neueAnrufe().ziel }));
}

const fuerPaar = (hermes, t, { a, b }) => ({
  ...hermes,
  kontext: { t, aenderungen: hermes.aenderungen },
  a: mandantenAbruf(hermes.srv, a.sub),
  b: mandantenAbruf(hermes.srv, b.sub),
});

async function startet({ sql, kontext }, mandant, ziel) {
  const antwort = await mandant.rufeAn(ziel);
  assert.equal(antwort.status, HTTP_OK);
  return anrufAnBis(sql, { ziel, genug: gestartet, ...kontext });
}

async function fremdBekommt404(antwort) {
  assert.equal(antwort.status, HTTP_NOT_FOUND);
  assert.equal((await antwort.json()).error, NICHT_GEFUNDEN);
}

async function eigenerAnrufIstSichtbar(mandant, anruf) {
  const antwort = await mandant.hole(`/api/calls/${anruf.id}`);
  assert.equal(antwort.status, HTTP_OK);
  assert.equal((await antwort.json()).id, anruf.id);
}

async function laufenderAnrufMitGespraech(hermes) {
  const { sql, a, kontext } = hermes;
  const anruf = await startet(hermes, a, EIGENE_NUMMER);
  await transkriptSql(sql, anruf, { anzahl: VORSPANN_ZEILEN, ...kontext });
  for (const [rolle, text] of GESPRAECH) {
    await sql(SEGMENT_SQL, [anruf.id, EXPORT.a.id, rolle, text, SEGMENT_ZEIT]);
  }
  const zeilen = await transkriptSql(sql, anruf, { anzahl: GESPRAECH.length + VORSPANN_ZEILEN, ...kontext });
  assert.deepEqual(texteVon(zeilen), GESPRAECH_TEXTE);
  return anruf;
}

test("Das Stundenlimit zählt je Kunde: der Anruf eines Kunden verbraucht nichts vom Kontingent eines anderen", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  await mitMandanten(t, { env: { MAX_CALLS_PER_HOUR: "1" }, paare: [LIMIT] }, async (hermes) => {
    const { anbieter, sql, ziel, a, b, warteBis } = fuerPaar(hermes, t, LIMIT);
    assert.equal((await a.rufeAn(ziel())).status, HTTP_OK);
    assert.equal((await b.rufeAn(ziel())).status, HTTP_OK);
    const zweiterVonB = await b.rufeAn(ziel());
    assert.equal(zweiterVonB.status, HTTP_TOO_MANY);
    assert.equal((await zweiterVonB.json()).reason, "stundenlimit");
    assert.equal(anbieter.starts().length, 2);
    const je = await warteBis(t, async () => {
      const zeilen = (await sql(ANRUFE_JE_MANDANT_SQL)).rows;
      return zeilen.length === 2 && zeilen;
    });
    assert.deepEqual(je, [
      { tenant_id: LIMIT.a.id, anzahl: 1 },
      { tenant_id: LIMIT.b.id, anzahl: 1 },
    ]);
  });
});

test("Ein Kunde kommt nicht an die Anrufe eines anderen", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  await mitMandanten(t, { env: GEMEINSAME_ENV, paare: [LESEN, STEUERN, EXPORT] }, async (gemeinsam) => {
    await t.test("er liest den fremden Anruf nicht, seinen eigenen schon", async (unter) => {
      const hermes = fuerPaar(gemeinsam, unter, LESEN);
      const { ziel, a, b } = hermes;
      const anrufA = await startet(hermes, a, ziel());
      const anrufB = await startet(hermes, b, ziel());
      await fremdBekommt404(await b.hole(`/api/calls/${anrufA.id}`));
      await eigenerAnrufIstSichtbar(a, anrufA);
      await eigenerAnrufIstSichtbar(b, anrufB);
    });

    await t.test("er beendet und befragt den fremden Anruf nicht, der läuft weiter, der eigene lässt sich steuern", async (unter) => {
      const hermes = fuerPaar(gemeinsam, unter, STEUERN);
      const { anbieter, sql, ziel, a, b } = hermes;
      const anrufA = await startet(hermes, a, ziel());
      const eigenerZweiter = await startet(hermes, a, ziel());
      await fremdBekommt404(await b.sende(`/api/calls/${anrufA.id}/cancel`));
      await fremdBekommt404(await b.hole(`/api/calls/${anrufA.id}/consult`));
      const danach = await sql("SELECT status FROM call WHERE id = $1", [anrufA.id]);
      assert.deepEqual(danach.rows, [{ status: "active" }]);
      assert.equal(anbieter.beendetGespraech(anrufA.konversation), false);
      const eigenes = await a.sende(`/api/calls/${eigenerZweiter.id}/cancel`);
      assert.equal((await eigenes.json()).status, "cancelled");
      assert.equal(anbieter.beendetGespraech(eigenerZweiter.konversation), true);
      assert.equal((await a.hole(`/api/calls/${eigenerZweiter.id}/consult`)).status, HTTP_OK);
    });

    await t.test("sein Datenexport enthält den fremden Anruf nicht, der des Inhabers genau diesen mit den Zeilen in gesprochener Reihenfolge", async (unter) => {
      const hermes = fuerPaar(gemeinsam, unter, EXPORT);
      const anruf = await laufenderAnrufMitGespraech(hermes);
      const exportB = await (await hermes.b.hole("/api/tenant-data/export")).json();
      assert.deepEqual(exportB.calls, []);
      const exportA = await (await hermes.a.hole("/api/tenant-data/export")).json();
      assert.deepEqual(exportA.calls.map(({ id }) => id), [anruf.id]);
      assert.deepEqual(texteVon(exportA.calls[0].transcript), GESPRAECH_TEXTE);
    });
  });
});
