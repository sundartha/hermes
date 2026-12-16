import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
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

const SPEICHERDATEI = "store.json";

function keineSpeicherdatei(srv) {
  assert.equal(fs.existsSync(path.join(srv.dataDir, SPEICHERDATEI)), false, "im Datenordner entsteht keine store.json");
}

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const HTTP_NOT_FOUND = 404;
const HTTP_TOO_MANY = 429;
const NICHT_GEFUNDEN = "not_found";
const ERGEBNIS_ABFRAGE_MS = "200";
const KONSULT_ENV = { CONSULT_ENABLED: "true", ASSISTANT_CONTEXT_ENABLED: "true" };

const EIGENE_NUMMER_A = "+4915112340999";
const BEHALTEN_ENV = { DIAGNOSTIC_RETENTION_DAYS: "7" };

const MANDANT_A = Object.freeze({
  id: "tenant_mand_a",
  sub: "sub-mand-a",
  e164: "+4930555000101",
  privateNumber: EIGENE_NUMMER_A,
  ...kontingentSaat(),
});
const MANDANT_B = Object.freeze({ id: "tenant_mand_b", sub: "sub-mand-b", e164: "+4930555000102", ...kontingentSaat() });

const GESPRAECH = Object.freeze([
  { role: "agent", message: "Guten Tag, hier ist die KI-Assistentin von Mandant Test." },
  { role: "user", message: "Ja, bitte sehr, worum geht es?" },
  { role: "agent", message: "Ich moechte einen Termin am Donnerstag vereinbaren." },
  { role: "user", message: "Donnerstag um zehn Uhr passt." },
]);
const GESPRAECH_TEXTE = GESPRAECH.map((zeile) => zeile.message);
const VORSPANN_ZEILEN = 1;
const texteVon = (zeilen) => zeilen.slice(VORSPANN_ZEILEN).map((zeile) => zeile.text);

const ANRUFE_JE_MANDANT_SQL =
  "SELECT tenant_id, count(*)::int AS anzahl FROM call GROUP BY tenant_id ORDER BY tenant_id";

const gestartet = (anruf) => Boolean(anruf.konversation);
const beendet = (anruf) => anruf.status !== "active";

function mitMandanten(t, env, lauf) {
  const optionen = {
    env: { ELEVENLABS_RESULT_POLL_MS: ERGEBNIS_ABFRAGE_MS, ...env },
    mandanten: [MANDANT_A, MANDANT_B],
    aenderungen: true,
  };
  return mitHermesAufPostgresMitMandanten(t, optionen, (hermes) =>
    lauf({
      ...hermes,
      kontext: { t, aenderungen: hermes.aenderungen },
      ziel: neueAnrufe().ziel,
      a: mandantenAbruf(hermes.srv, MANDANT_A.sub),
      b: mandantenAbruf(hermes.srv, MANDANT_B.sub),
    }),
  );
}

async function startet({ sql, kontext }, mandant, ziel) {
  const antwort = await mandant.rufeAn(ziel);
  assert.equal(antwort.status, HTTP_OK);
  return anrufAnBis(sql, { ziel, genug: gestartet, ...kontext });
}

async function fremdBekommt404(antwort) {
  assert.equal(antwort.status, HTTP_NOT_FOUND);
  assert.equal((await antwort.json()).error, NICHT_GEFUNDEN);
}

function keinAnrufInStoreJson(srv) {
  keineSpeicherdatei(srv);
}

async function eigenerAnrufIstSichtbar(mandant, anruf) {
  const antwort = await mandant.hole(`/api/calls/${anruf.id}`);
  assert.equal(antwort.status, HTTP_OK);
  assert.equal((await antwort.json()).id, anruf.id);
}

async function beendeGespraechVonA(hermes) {
  const { anbieter, sql, a, kontext } = hermes;
  const anruf = await startet(hermes, a, EIGENE_NUMMER_A);
  await transkriptSql(sql, anruf, { anzahl: VORSPANN_ZEILEN, ...kontext });
  anbieter.beendeGespraech(anruf.konversation, GESPRAECH);
  const fertig = await anrufAnBis(sql, { ziel: EIGENE_NUMMER_A, genug: beendet, ...kontext });
  assert.equal(fertig.status, "completed");
  return fertig;
}

test("PG-MANDANT-LIMIT: das Stundenlimit zaehlt je Mandant, der Anruf von A verbraucht das Kontingent von B nicht", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  await mitMandanten(t, { MAX_CALLS_PER_HOUR: "1" }, async ({ srv, anbieter, sql, ziel, a, b, warteBis }) => {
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
      { tenant_id: MANDANT_A.id, anzahl: 1 },
      { tenant_id: MANDANT_B.id, anzahl: 1 },
    ]);
    keinAnrufInStoreJson(srv);
  });
});

test("PG-MANDANT-LESEN: den Anruf von A liest B nicht, A selbst und B auf seinen eigenen Anruf schon", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  await mitMandanten(t, {}, async (hermes) => {
    const { srv, sql, ziel, a, b } = hermes;
    const anrufA = await startet(hermes, a, ziel());
    const anrufB = await startet(hermes, b, ziel());
    const gehoertZu = await sql("SELECT id, tenant_id FROM call WHERE id = ANY($1) ORDER BY seq", [
      [anrufA.id, anrufB.id],
    ]);
    assert.deepEqual(gehoertZu.rows, [
      { id: anrufA.id, tenant_id: MANDANT_A.id },
      { id: anrufB.id, tenant_id: MANDANT_B.id },
    ]);
    await fremdBekommt404(await b.hole(`/api/calls/${anrufA.id}`));
    await eigenerAnrufIstSichtbar(a, anrufA);
    await eigenerAnrufIstSichtbar(b, anrufB);
    keinAnrufInStoreJson(srv);
  });
});

test("PG-MANDANT-STEUERN: den Anruf von A beendet und befragt B nicht, der Anruf bleibt active", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  await mitMandanten(t, KONSULT_ENV, async (hermes) => {
    const { srv, anbieter, sql, ziel, a, b } = hermes;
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
    keinAnrufInStoreJson(srv);
  });
});

test("PG-MANDANT-EXPORT: der Export liefert B keinen Anruf und A genau seinen Anruf mit den Transkriptzeilen in der gesprochenen Reihenfolge", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  await mitMandanten(t, BEHALTEN_ENV, async (hermes) => {
    const anruf = await beendeGespraechVonA(hermes);
    const zeilen = await transkriptSql(hermes.sql, anruf, { anzahl: GESPRAECH.length + VORSPANN_ZEILEN, ...hermes.kontext });
    assert.deepEqual(texteVon(zeilen), GESPRAECH_TEXTE);
    const exportB = await (await hermes.b.hole("/api/tenant-data/export")).json();
    assert.equal(exportB.calls.length, 0);
    const exportA = await (await hermes.a.hole("/api/tenant-data/export")).json();
    assert.equal(exportA.calls.length, 1);
    assert.equal(exportA.calls[0].id, anruf.id);
    assert.deepEqual(texteVon(exportA.calls[0].transcript), GESPRAECH_TEXTE);
    keinAnrufInStoreJson(hermes.srv);
  });
});

test("PG-MANDANT-NEUSTART: nach hartem Neustart liefert Hermes A dieselben Transkriptzeilen in derselben Reihenfolge und B weiter 404", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  await mitMandanten(t, BEHALTEN_ENV, async (hermes) => {
    const anruf = await beendeGespraechVonA(hermes);
    await transkriptSql(hermes.sql, anruf, { anzahl: GESPRAECH.length + VORSPANN_ZEILEN, ...hermes.kontext });
    const { srv } = await hermes.neustartHart();
    const nachA = await mandantenAbruf(srv, MANDANT_A.sub).hole(`/api/calls/${anruf.id}`);
    assert.equal(nachA.status, HTTP_OK);
    assert.deepEqual(texteVon((await nachA.json()).transcript), GESPRAECH_TEXTE);
    await fremdBekommt404(await mandantenAbruf(srv, MANDANT_B.sub).hole(`/api/calls/${anruf.id}`));
    keinAnrufInStoreJson(srv);
  });
});
