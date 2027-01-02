import assert from "node:assert/strict";
import { test } from "node:test";

import { pgSpeicherUmgebung } from "../gemeinsam/pg-start-umgebung.js";
import { oeffneSpeicherAn } from "../gemeinsam/speicher-oeffnen.js";

const A = "t_vs_a";
const B = "t_vs_b";
const VIEL = "t_vs_viel";
const WENIG = "t_vs_wenig";
const ZIEL = "+4915112340005";
const ABSENDER = "+15005550006";
const LEASE_MS = 60_000;
const OHNE_GRENZE = 1_000;
const LIMIT = 10;
const ANZAHL_VIEL = 50;
const ANZAHL_ZWEITE_ART = 12;
const MS_JE_S = 1_000;
const MS_JE_MIN = 60_000;
const MS_JE_TAG = 86_400_000;
const VORHER_MS = 2 * MS_JE_S;
const VORSPANN_ARTEN = ["klingel", "wiedergabe", "elBein"];

Object.assign(process.env, pgSpeicherUmgebung("postgres://attrappe.invalid/hermes"));
const { testdatenbankAlsRolleOhneSuperuser } = await import("../pg-helpers.js");
const { poolAufTestdatenbank } = await import("../abrechnung/server-mit-testdatenbank.js");
const db = await testdatenbankAlsRolleOhneSuperuser();
poolAufTestdatenbank(db);
const speicher = await import("../../src/store/eingang.ts").then(oeffneSpeicherAn);
const { steuereTestUhr, jetztMs } = await import("../../src/utils/zeitquelle.ts");

for (const id of [A, B, VIEL, WENIG]) {
  await db.query("SELECT set_config('app.current_tenant', $1, false)", [id]);
  await db.query("INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)", [id]);
}

async function datenbankJetzt() {
  const { rows } = await db.query("SELECT (extract(epoch FROM clock_timestamp()) * 1000)::float8 AS ms");
  return rows[0].ms;
}

const iso = (ms) => new Date(ms).toISOString();
const stelleUhrVor = (ms) => steuereTestUhr({ art: "vorstellen", ms });

async function anrufMitVorspann(tenantId = A) {
  const { id: callId } = speicher.createCall({ direction: "outbound", from: ABSENDER, to: ZIEL, goal: "Termin", tenantId });
  await speicher.persistCall(callId);
  await vorspannAnlegen(tenantId, callId);
  return callId;
}

async function vorspannAnlegen(tenantId, callId) {
  await speicher.vorspannZustand.anlegen({ tenantId, callId, token: `tok_${callId}`, text: "Hallo", ttlMs: MS_JE_TAG });
}

async function runde(limitJeMandant = OHNE_GRENZE) {
  await db.query("SELECT set_config('app.current_tenant', '', false)");
  return speicher.faelligeFristen({ art: "vorspann", limitJeMandant, leaseMs: LEASE_MS });
}

const geholt = async (callId, frist) => (await runde()).find((eintrag) => eintrag.callId === callId && eintrag.frist === frist);

test("Vorspann-Frist bei laufender Uhr: vor ihrem Zeitpunkt nicht faellig, danach mit Anruf, Kunde, Art und Zeitpunkt", async () => {
  const kuenftig = await anrufMitVorspann();
  const vergangen = await anrufMitVorspann();
  const gesetzt = iso((await datenbankJetzt()) - MS_JE_MIN);
  for (const frist of VORSPANN_ARTEN) {
    await speicher.setzeVorspannFrist({ tenantId: A, callId: kuenftig, frist, faelligAt: iso((await datenbankJetzt()) + MS_JE_MIN) });
    await speicher.setzeVorspannFrist({ tenantId: A, callId: vergangen, frist, faelligAt: gesetzt });
  }
  const treffer = await runde();
  assert.deepEqual(
    treffer.sort((a, b) => VORSPANN_ARTEN.indexOf(a.frist) - VORSPANN_ARTEN.indexOf(b.frist)),
    VORSPANN_ARTEN.map((frist) => ({ callId: vergangen, tenantId: A, frist, faelligAt: gesetzt, versuche: 1 })),
  );
});

test("Vorspann-Frist mit dem falschen Kunden: Setzen legt keine Frist an, Setzen und Leeren lassen die Frist des richtigen Kunden zu ihrem Zeitpunkt faellig werden", async () => {
  const ohneFrist = await anrufMitVorspann(B);
  const mitFrist = await anrufMitVorspann(B);
  const gesetzt = iso((await datenbankJetzt()) - MS_JE_MIN);
  const fremd = iso((await datenbankJetzt()) - MS_JE_TAG);
  for (const frist of VORSPANN_ARTEN) {
    await speicher.setzeVorspannFrist({ tenantId: B, callId: mitFrist, frist, faelligAt: gesetzt });
    for (const callId of [ohneFrist, mitFrist]) await speicher.setzeVorspannFrist({ tenantId: A, callId, frist, faelligAt: fremd });
    await speicher.leereVorspannFrist({ tenantId: A, callId: mitFrist, frist });
  }
  const treffer = await runde();
  assert.deepEqual(treffer.filter((eintrag) => eintrag.callId === ohneFrist), [], "Kunde A darf fuer den Anruf von B keine Frist anlegen");
  const vonB = treffer.filter((eintrag) => eintrag.callId === mitFrist);
  assert.deepEqual(vonB.map((eintrag) => eintrag.frist).sort(), [...VORSPANN_ARTEN].sort());
  for (const eintrag of vonB) {
    assert.equal(eintrag.faelligAt, gesetzt);
    assert.equal(eintrag.tenantId, B);
  }
});

test("Vorspann-Frist fuer einen beendeten Anruf wird nie faellig, fuer einen noch nicht gespeicherten Anruf schon", async () => {
  const beendet = await anrufMitVorspann();
  await speicher.endCallRecord(beendet, "completed");
  const ohneAnruf = "c_vs_noch_ohne_anruf";
  await vorspannAnlegen(A, ohneAnruf);
  const ohneVorspann = "c_vs_ohne_vorspann";
  const faelligAt = iso((await datenbankJetzt()) - MS_JE_MIN);
  for (const callId of [beendet, ohneAnruf, ohneVorspann]) await speicher.setzeVorspannFrist({ tenantId: A, callId, frist: "klingel", faelligAt });
  const eigene = [beendet, ohneAnruf, ohneVorspann];
  assert.deepEqual((await runde()).map((eintrag) => eintrag.callId).filter((callId) => eigene.includes(callId)), [ohneAnruf]);
});

test("Vorspann-Fristen: ein Kunde mit 50 faelligen verdraengt die eine eines anderen nicht; das Limit gilt je Kunde und Art, die aeltesten zuerst", async () => {
  const jetzt = await datenbankJetzt();
  const klingeln = [];
  for (let platz = 0; platz < ANZAHL_VIEL; platz += 1) {
    const callId = await anrufMitVorspann(VIEL);
    await speicher.setzeVorspannFrist({ tenantId: VIEL, callId, frist: "klingel", faelligAt: iso(jetzt - (platz + 1) * MS_JE_MIN) });
    if (platz < ANZAHL_ZWEITE_ART) await speicher.setzeVorspannFrist({ tenantId: VIEL, callId, frist: "elBein", faelligAt: iso(jetzt - MS_JE_MIN) });
    klingeln.push(callId);
  }
  const einzeln = await anrufMitVorspann(WENIG);
  await speicher.setzeVorspannFrist({ tenantId: WENIG, callId: einzeln, frist: "klingel", faelligAt: iso(jetzt - MS_JE_S) });
  const treffer = await runde(LIMIT);
  const von = (tenantId, frist) => treffer.filter((eintrag) => eintrag.tenantId === tenantId && eintrag.frist === frist).map((eintrag) => eintrag.callId);
  assert.deepEqual(von(VIEL, "klingel").sort(), klingeln.slice(-LIMIT).sort(), "vom vollen Kunden genau die zehn aeltesten Klingelfristen");
  assert.equal(von(VIEL, "elBein").length, LIMIT, "eine andere Art hat ihr eigenes Limit");
  assert.deepEqual(von(WENIG, "klingel"), [einzeln]);
});

for (const frist of VORSPANN_ARTEN) {
  test(`Vorspann-Frist ${frist} bei angehaltener Uhr: genau ab ihrem Zeitpunkt faellig, neu gesetzt gilt der neue Zeitpunkt mit null Versuchen, geleert kommt sie nie wieder`, async () => {
    steuereTestUhr({ art: "anhalten" });
    const callId = await anrufMitVorspann();
    const setze = (faelligAt) => speicher.setzeVorspannFrist({ tenantId: A, callId, frist, faelligAt });
    const erster = iso(jetztMs() + VORHER_MS);
    await setze(erster);
    stelleUhrVor(VORHER_MS - MS_JE_S);
    assert.equal(await geholt(callId, frist), undefined, "eine Sekunde vor dem Zeitpunkt");
    stelleUhrVor(MS_JE_S);
    assert.deepEqual(await geholt(callId, frist), { callId, tenantId: A, frist, faelligAt: erster, versuche: 1 });

    const zweiter = iso(jetztMs() + LEASE_MS + VORHER_MS);
    await setze(zweiter);
    stelleUhrVor(LEASE_MS + VORHER_MS - MS_JE_S);
    assert.equal(await geholt(callId, frist), undefined, "eine Sekunde vor dem neuen Zeitpunkt, nach Ablauf der ersten Lease");
    stelleUhrVor(MS_JE_S);
    assert.deepEqual(await geholt(callId, frist), { callId, tenantId: A, frist, faelligAt: zweiter, versuche: 1 });

    await speicher.leereVorspannFrist({ tenantId: A, callId, frist });
    stelleUhrVor(MS_JE_TAG);
    assert.equal(await geholt(callId, frist), undefined, "geleert wird sie auch einen Tag spaeter nicht faellig");
  });
}
