import assert from "node:assert/strict";
import { test } from "node:test";

import { pgSpeicherUmgebung } from "../gemeinsam/pg-start-umgebung.js";
import { oeffneSpeicherAn } from "../gemeinsam/speicher-oeffnen.js";

const A = "t_fv_a";
const B = "t_fv_b";
const VIEL = "t_fv_viel";
const WENIG = "t_fv_wenig";
const ZIEL = "+4915112340002";
const ABSENDER = "+15005550006";
const LEASE_MS = 60_000;
const OHNE_GRENZE = 1_000;
const LIMIT = 10;
const ANZAHL_VIEL = 50;
const DAUER_S = 300;
const MS_JE_S = 1_000;
const MS_JE_MIN = 60_000;
const VORHER_MS = 2 * MS_JE_S;
const NACHHER_MS = MS_JE_S;
const ZUKUNFT = "2099-01-01T00:00:00.000Z";
const VIER_ARTEN = ["hoechstdauer", "geld", "abfrage", "uebergabe"];

Object.assign(process.env, pgSpeicherUmgebung("postgres://attrappe.invalid/hermes"));
const { pgliteAlsRolleOhneSuperuser } = await import("../pg-helpers.js");
const { poolAufPglite } = await import("../abrechnung/server-mit-testdatenbank.js");
const db = await pgliteAlsRolleOhneSuperuser();
poolAufPglite(db);
const speicher = await import("../../src/store/eingang.js").then(oeffneSpeicherAn);
const { steuereTestUhr, jetztMs } = await import("../../src/utils/zeitquelle.ts");

const kontext = (tenantId) => db.query("SELECT set_config('app.current_tenant', $1, false)", [tenantId]);
const kontextLeeren = () => kontext("");

for (const id of [A, B, VIEL, WENIG]) {
  await kontext(id);
  await db.query("INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)", [id]);
}

function uhrAuf(ms) {
  steuereTestUhr({ art: "anhalten" });
  steuereTestUhr({ art: "vorstellen", ms: ms - jetztMs() });
}

const iso = (ms) => new Date(ms).toISOString();
const UHR_SQL = "SELECT (extract(epoch FROM clock_timestamp()) * 1000)::float8 AS ms";

async function datenbankJetzt() {
  const { rows } = await db.query(UHR_SQL);
  return rows[0].ms;
}

const vonJetzt = async (ms) => iso((await datenbankJetzt()) + ms);

async function angelegterAnruf(tenantId = A, eingabe = {}) {
  uhrAuf((await datenbankJetzt()));
  const call = speicher.createCall({ direction: "outbound", from: ABSENDER, to: ZIEL, goal: "Termin", tenantId, ...eingabe });
  await speicher.persistCall(call.id);
  return call.id;
}

async function abgehobenUm(abgehobenMs, tenantId = A, eingabe = {}) {
  const callId = await angelegterAnruf(tenantId, eingabe);
  uhrAuf(abgehobenMs);
  await speicher.markAnswered(callId);
  uhrAuf((await datenbankJetzt()));
  return callId;
}

async function holen(art, limitJeMandant = OHNE_GRENZE) {
  uhrAuf(await datenbankJetzt());
  await kontextLeeren();
  const treffer = await speicher.faelligeFristen({ art, limitJeMandant, leaseMs: LEASE_MS });
  return (callId) => treffer.find((eintrag) => eintrag.callId === callId);
}

const geholt = async (art, callId) => (await holen(art))(callId);

async function zeilenVon(callId) {
  const { rows } = await db.query(
    "SELECT art, tenant_id, faellig_um, lease_bis, versuche::int AS versuche FROM anruf_frist WHERE call_id = $1 ORDER BY art",
    [callId],
  );
  return rows;
}

async function maxDauer(tenantId, callId) {
  await kontext(tenantId);
  const { rows } = await db.query("SELECT max_duration_s FROM call WHERE id = $1", [callId]);
  return rows[0].max_duration_s;
}

test("Kriterium 3 Hoechstdauer ohne ausdrueckliche Frist: faellig genau ab Abheben + max_duration_s, kurz vorher nicht", async () => {
  const jetzt = (await datenbankJetzt());
  const nochNicht = await abgehobenUm(jetzt - DAUER_S * MS_JE_S + VORHER_MS, A, { maxDurationS: DAUER_S });
  const abgehoben = jetzt - DAUER_S * MS_JE_S - NACHHER_MS;
  const faellig = await abgehobenUm(abgehoben, A, { maxDurationS: DAUER_S });
  const runde = await holen("hoechstdauer");
  assert.equal(runde(nochNicht), undefined, "Hoechstdauer darf vor Abheben + max_duration_s nicht faellig sein");
  const eintrag = runde(faellig);
  assert.ok(eintrag, "Hoechstdauer muss ab Abheben + max_duration_s faellig sein");
  assert.equal(eintrag.faelligAt, iso(abgehoben + DAUER_S * MS_JE_S));
  assert.equal(eintrag.tenantId, A);
  assert.equal(eintrag.versuche, 1);
});

test("Kriterium 3 Hoechstdauer ohne max_duration_s: faellig genau ab Abheben + ELEVENLABS_HOECHSTDAUER_S, kurz vorher nicht", async () => {
  const dauerMs = speicher.ELEVENLABS_HOECHSTDAUER_S * MS_JE_S;
  const jetzt = (await datenbankJetzt());
  const nochNicht = await abgehobenUm(jetzt - dauerMs + VORHER_MS, B);
  const abgehoben = jetzt - dauerMs - NACHHER_MS;
  const faellig = await abgehobenUm(abgehoben, B);
  const runde = await holen("hoechstdauer");
  assert.equal(runde(nochNicht), undefined);
  const eintrag = runde(faellig);
  assert.ok(eintrag, "Hoechstdauer ohne max_duration_s muss nach ELEVENLABS_HOECHSTDAUER_S faellig sein");
  assert.equal(eintrag.faelligAt, iso(abgehoben + dauerMs));
  assert.equal(eintrag.tenantId, B);
});

test("Kriterium 3 Hoechstdauer ausdruecklich gesetzt, auch vor dem Abheben: faellig genau ab dem gesetzten Zeitpunkt, und max_duration_s wird mitgeschrieben", async () => {
  const nochNicht = await angelegterAnruf();
  const faellig = await angelegterAnruf();
  const gesetzt = await vonJetzt(-NACHHER_MS);
  await speicher.setzeHoechstdauerFrist({ callId: nochNicht, tenantId: A, faelligAt: await vonJetzt(VORHER_MS) });
  await speicher.setzeHoechstdauerFrist({ callId: faellig, tenantId: A, faelligAt: gesetzt, maxDurationS: DAUER_S });
  assert.equal(await maxDauer(A, faellig), DAUER_S);
  await speicher.markAnswered(faellig);
  const runde = await holen("hoechstdauer");
  assert.equal(runde(nochNicht), undefined);
  const eintrag = runde(faellig);
  assert.ok(eintrag, "eine vor dem Abheben gesetzte Hoechstdauer muss nach dem Abheben zu ihrem Zeitpunkt faellig sein");
  assert.equal(eintrag.faelligAt, gesetzt);
});

test("Kriterium 3 Hoechstdauer neu gesetzt: der neue Zeitpunkt gilt, ein geholter Versuch bleibt gezaehlt", async () => {
  const callId = await abgehobenUm((await datenbankJetzt()) - DAUER_S * MS_JE_S - MS_JE_MIN, A, { maxDurationS: DAUER_S });
  assert.ok(await geholt("hoechstdauer", callId));
  await speicher.setzeHoechstdauerFrist({ callId, tenantId: A, faelligAt: ZUKUNFT });
  const [zeile] = (await zeilenVon(callId)).filter((eintrag) => eintrag.art === "hoechstdauer");
  assert.equal(iso(zeile.faellig_um), ZUKUNFT);
  assert.equal(zeile.versuche, 1);
});

test("Kriterium 3 Geld ohne ausdrueckliche Frist: faellig genau ab dem Abheben, vor dem Abheben nicht", async () => {
  const nichtAbgehoben = await angelegterAnruf();
  const abgehoben = (await datenbankJetzt()) - NACHHER_MS;
  const faellig = await abgehobenUm(abgehoben);
  const runde = await holen("geld");
  assert.equal(runde(nichtAbgehoben), undefined, "ohne Abheben gibt es keine Geld-Frist");
  const eintrag = runde(faellig);
  assert.ok(eintrag, "die Geld-Frist muss ab dem Abheben faellig sein");
  assert.equal(eintrag.faelligAt, iso(abgehoben));
});

test("Kriterium 3 Geld gesetzt: faellig genau ab dem gesetzten Zeitpunkt; neu gesetzt beginnt sie ohne Lease und mit null Versuchen", async () => {
  const callId = await abgehobenUm((await datenbankJetzt()) - MS_JE_MIN);
  await speicher.setzeGeldFrist({ callId, tenantId: A, faelligAt: await vonJetzt(VORHER_MS) });
  assert.equal(await geholt("geld", callId), undefined, "eine kuenftige Geld-Frist ist nicht faellig");
  const gesetzt = await vonJetzt(-NACHHER_MS);
  await speicher.setzeGeldFrist({ callId, tenantId: A, faelligAt: gesetzt });
  const erster = await geholt("geld", callId);
  assert.equal(erster?.faelligAt, gesetzt);
  assert.equal(erster.versuche, 1);
  assert.equal(await geholt("geld", callId), undefined, "waehrend der Lease ist die Geld-Frist nicht erneut faellig");
  await speicher.setzeGeldFrist({ callId, tenantId: A, faelligAt: gesetzt });
  const zweiter = await geholt("geld", callId);
  assert.ok(zweiter, "neu gesetzt hebt die Geld-Frist die Lease auf");
  assert.equal(zweiter.versuche, 1);
});

test("Kriterium 3 Abfrage: ohne gesetzte Frist nie faellig, gesetzt genau ab dem Zeitpunkt; neu gesetzt beginnt sie ohne Lease und mit null Versuchen", async () => {
  const callId = await abgehobenUm((await datenbankJetzt()) - MS_JE_MIN);
  assert.equal(await geholt("abfrage", callId), undefined, "ohne gesetzte Abfrage-Frist ist nichts faellig");
  await speicher.setzeAbfrageFrist({ callId, tenantId: A, faelligAt: await vonJetzt(VORHER_MS) });
  assert.equal(await geholt("abfrage", callId), undefined);
  const gesetzt = await vonJetzt(-NACHHER_MS);
  await speicher.setzeAbfrageFrist({ callId, tenantId: A, faelligAt: gesetzt });
  const erster = await geholt("abfrage", callId);
  assert.equal(erster?.faelligAt, gesetzt);
  assert.equal(await geholt("abfrage", callId), undefined, "waehrend der Lease ist die Abfrage-Frist nicht erneut faellig");
  await speicher.setzeAbfrageFrist({ callId, tenantId: A, faelligAt: gesetzt });
  const zweiter = await geholt("abfrage", callId);
  assert.ok(zweiter, "neu gesetzt hebt die Abfrage-Frist die Lease auf");
  assert.equal(zweiter.versuche, 1, "neu gesetzt beginnt die Abfrage-Frist mit null Versuchen");
});

test("Kriterium 3 Uebergabe: gesetzt genau ab dem Zeitpunkt, erneut gesetzt bleibt der fruehere, NULL entfernt sie", async () => {
  const callId = await abgehobenUm((await datenbankJetzt()) - MS_JE_MIN);
  assert.equal(await geholt("uebergabe", callId), undefined);
  await speicher.setzeUebergabeFrist({ callId, tenantId: A, faelligAt: await vonJetzt(VORHER_MS) });
  assert.equal(await geholt("uebergabe", callId), undefined);
  const frueher = await vonJetzt(-NACHHER_MS);
  await speicher.setzeUebergabeFrist({ callId, tenantId: A, faelligAt: frueher });
  await speicher.setzeUebergabeFrist({ callId, tenantId: A, faelligAt: ZUKUNFT });
  const eintrag = await geholt("uebergabe", callId);
  assert.equal(eintrag?.faelligAt, frueher, "die Uebergabe behaelt beim erneuten Setzen den frueheren Zeitpunkt");

  const zweiter = await abgehobenUm((await datenbankJetzt()) - MS_JE_MIN);
  await speicher.setzeUebergabeFrist({ callId: zweiter, tenantId: A, faelligAt: frueher });
  await speicher.setzeUebergabeFrist({ callId: zweiter, tenantId: A, faelligAt: null });
  assert.equal(await geholt("uebergabe", zweiter), undefined, "NULL entfernt die Uebergabe-Frist");
  assert.deepEqual((await zeilenVon(zweiter)).map((zeile) => zeile.art).filter((art) => art === "uebergabe"), []);
});

test("Kriterium 3 ein nicht lesbarer Abhebezeitpunkt macht Hoechstdauer und Geld sofort faellig, der Lauf bricht nicht ab", async (t) => {
  const callId = await angelegterAnruf(A, { maxDurationS: DAUER_S });
  t.after(async () => {
    await kontext(A);
    await db.query("DELETE FROM call WHERE id = $1", [callId]);
  });
  await kontext(A);
  await db.query("UPDATE call SET answered_at = 'kein-zeitpunkt' WHERE id = $1", [callId]);
  assert.ok(await geholt("hoechstdauer", callId), "unlesbares Abheben: Hoechstdauer muss sofort faellig sein");
  assert.ok(await geholt("geld", callId), "unlesbares Abheben: Geld muss sofort faellig sein");
});

test("Kriterium 5: ein Mandant mit 50 faelligen Fristen verdraengt die eine Frist eines anderen nicht; je Mandant kommen die aeltesten zuerst", async () => {
  const jetzt = (await datenbankJetzt());
  const viele = [];
  for (let platz = 0; platz < ANZAHL_VIEL; platz += 1) {
    const callId = await angelegterAnruf(VIEL);
    await speicher.setzeHoechstdauerFrist({ callId, tenantId: VIEL, faelligAt: iso(jetzt - (platz + 1) * MS_JE_MIN) });
    viele.push(callId);
  }
  const einzeln = await angelegterAnruf(WENIG);
  await speicher.setzeHoechstdauerFrist({ callId: einzeln, tenantId: WENIG, faelligAt: iso(jetzt - MS_JE_S) });
  await kontextLeeren();
  const treffer = await speicher.faelligeFristen({ art: "hoechstdauer", limitJeMandant: LIMIT, leaseMs: LEASE_MS });
  const vonViel = treffer.filter((eintrag) => eintrag.tenantId === VIEL).map((eintrag) => eintrag.callId);
  assert.deepEqual([...vonViel].sort(), viele.slice(-LIMIT).sort(), "vom vollen Mandanten genau die zehn aeltesten");
  assert.deepEqual(treffer.filter((eintrag) => eintrag.tenantId === WENIG).map((eintrag) => eintrag.callId), [einzeln]);
});

test("Kriterium 1: ein Setzer mit Mandant A und der Anruf-ID von B legt keine Frist an und aendert oder loescht keine Frist von B", async () => {
  const mitFristen = await abgehobenUm((await datenbankJetzt()) - MS_JE_MIN, B, { maxDurationS: DAUER_S });
  await speicher.setzeAbfrageFrist({ callId: mitFristen, tenantId: B, faelligAt: ZUKUNFT });
  await speicher.setzeUebergabeFrist({ callId: mitFristen, tenantId: B, faelligAt: ZUKUNFT });
  const ohneFristen = await angelegterAnruf(B, { maxDurationS: DAUER_S });
  const vorher = { mit: await zeilenVon(mitFristen), ohne: await zeilenVon(ohneFristen) };
  const frueh = await vonJetzt(-MS_JE_MIN);
  for (const callId of [mitFristen, ohneFristen]) {
    await speicher.setzeHoechstdauerFrist({ callId, tenantId: A, faelligAt: frueh, maxDurationS: 1 });
    await speicher.setzeGeldFrist({ callId, tenantId: A, faelligAt: frueh });
    await speicher.setzeAbfrageFrist({ callId, tenantId: A, faelligAt: frueh });
    await speicher.setzeUebergabeFrist({ callId, tenantId: A, faelligAt: frueh });
  }
  assert.deepEqual(await zeilenVon(mitFristen), vorher.mit);
  assert.deepEqual(await zeilenVon(ohneFristen), vorher.ohne);
  await speicher.setzeUebergabeFrist({ callId: mitFristen, tenantId: A, faelligAt: null });
  assert.deepEqual(await zeilenVon(mitFristen), vorher.mit, "NULL mit fremdem Mandanten loescht die Uebergabe von B nicht");
  assert.equal(await maxDauer(B, mitFristen), DAUER_S);
  for (const art of VIER_ARTEN) {
    assert.equal(await geholt(art, ohneFristen), undefined, `${art}: fremder Setzer hat eine faellige Frist fuer B angelegt`);
  }
});

const ALTE_FASSUNG_SETZT = {
  hoechstdauer: "UPDATE call SET frist_hoechstdauer_at = $2 WHERE id = $1 AND status = 'active'",
  geld: "UPDATE call SET frist_geld_at = $2, frist_geld_versuche = 0, frist_geld_lease_bis = NULL WHERE id = $1 AND status = 'active'",
  abfrage: "UPDATE call SET frist_abfrage_at = $2, frist_abfrage_versuche = 0 WHERE id = $1 AND status = 'active'",
  uebergabe: "UPDATE call SET frist_uebergabe_at = $2, frist_uebergabe_versuche = 0 WHERE id = $1 AND status = 'active'",
};
const ALTE_FASSUNG_HAELT = {
  hoechstdauer: "UPDATE call SET frist_lease_bis = $2, frist_versuche = frist_versuche + 1 WHERE id = $1",
  geld: "UPDATE call SET frist_geld_lease_bis = $2, frist_geld_versuche = frist_geld_versuche + 1 WHERE id = $1",
  abfrage: "UPDATE call SET frist_abfrage_lease_bis = $2, frist_abfrage_versuche = frist_abfrage_versuche + 1 WHERE id = $1",
  uebergabe: "UPDATE call SET frist_uebergabe_lease_bis = $2, frist_uebergabe_versuche = frist_uebergabe_versuche + 1 WHERE id = $1",
};

for (const art of VIER_ARTEN) {
  test(`Kriterium 7 ${art}: setzt die alte Fassung beim Ausrollen die Frist in call, holt die neue sie zum selben Zeitpunkt`, async () => {
    const callId = await abgehobenUm((await datenbankJetzt()) - MS_JE_MIN);
    const gesetzt = await vonJetzt(-NACHHER_MS);
    await kontext(A);
    await db.query(ALTE_FASSUNG_SETZT[art], [callId, gesetzt]);
    const eintrag = await geholt(art, callId);
    assert.ok(eintrag, `${art}: von der alten Fassung gesetzt, muss die neue die Frist holen`);
    assert.equal(eintrag.faelligAt, gesetzt);
  });

  test(`Kriterium 7 ${art}: haelt die alte Fassung beim Ausrollen eine Lease, holt die neue die Frist nicht und zaehlt danach weiter`, async () => {
    const callId = await abgehobenUm((await datenbankJetzt()) - MS_JE_MIN);
    await kontext(A);
    await db.query(ALTE_FASSUNG_SETZT[art], [callId, await vonJetzt(-NACHHER_MS)]);
    await db.query(ALTE_FASSUNG_HAELT[art], [callId, ZUKUNFT]);
    assert.equal(await geholt(art, callId), undefined, `${art}: waehrend der Lease der alten Fassung nicht faellig`);
    await kontext(A);
    await db.query(ALTE_FASSUNG_HAELT[art], [callId, await vonJetzt(-NACHHER_MS)]);
    const eintrag = await geholt(art, callId);
    assert.equal(eintrag?.versuche, 3, `${art}: zwei Versuche der alten Fassung, einer der neuen`);
  });
}
