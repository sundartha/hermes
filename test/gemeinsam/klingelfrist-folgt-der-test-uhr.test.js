import assert from "node:assert/strict";
import { test } from "node:test";

import { pgSpeicherUmgebung } from "./pg-start-umgebung.js";
import { setzeFrist } from "./frist-setzen.js";
import { oeffneSpeicherAn } from "./speicher-oeffnen.js";
import { jetztMs, steuereTestUhr } from "../../src/utils/zeitquelle.ts";

const MANDANT = "t_kf_uhr";
const LEASE_MS = 60_000;
const KLINGELFRIST_MS = 2_000;
const UEBER_DAS_LEASE_ENDE_MS = LEASE_MS;
const ANFRAGE = { art: "vorspann", limitJeMandant: 10, leaseMs: LEASE_MS };

Object.assign(process.env, pgSpeicherUmgebung("postgres://attrappe.invalid/hermes"));
const { testdatenbankAlsRolleOhneSuperuser } = await import("../pg-helpers.js");
const { poolAufTestdatenbank } = await import("../abrechnung/server-mit-testdatenbank.js");
const db = await testdatenbankAlsRolleOhneSuperuser();
poolAufTestdatenbank(db);
const speicher = await import("../../src/store/eingang.js").then(oeffneSpeicherAn);

await db.query("SELECT set_config('app.current_tenant', $1, false)", [MANDANT]);
await db.query("INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)", [MANDANT]);

async function zeileMitKlingelfrist(callId, zeitpunkt) {
  await db.query(
    `INSERT INTO vorspann_zustand (call_id, tenant_id, token, text, expires_at)
     VALUES ($1, $2, 'tok', 'satz', now() + interval '1 day')`,
    [callId, MANDANT],
  );
  await setzeFrist((text, werte) => db.query(text, werte), { callId, art: "klingel", ...zeitpunkt });
}

const klingelTreffer = async (callId) =>
  (await speicher.faelligeFristen(ANFRAGE)).filter((treffer) => treffer.callId === callId && treffer.frist === "klingel");

const leaseEnde = async (callId) => {
  const { rows } = await db.query("SELECT lease_bis FROM anruf_frist WHERE call_id = $1 AND art = 'klingel'", [callId]);
  return new Date(rows[0].lease_bis).getTime();
};

test("klingelfrist-folgt-der-test-uhr: bei laufender Uhr ist eine Klingelfrist vor einer Minute faellig und eine in einer Stunde nicht, eine geholte kommt nicht gleich wieder", async () => {
  await zeileMitKlingelfrist("kf_vergangen", { inZeit: "-1 minute" });
  await zeileMitKlingelfrist("kf_kuenftig", { inZeit: "1 hour" });

  const vergangen = await klingelTreffer("kf_vergangen");
  assert.equal(vergangen.length, 1, "eine Klingelfrist vor einer Minute ist bei laufender Uhr nach now() der Datenbank faellig");
  assert.equal(vergangen[0].versuche, 1);
  assert.deepEqual(await klingelTreffer("kf_kuenftig"), [], "eine Klingelfrist in einer Stunde ist bei laufender Uhr nicht faellig");
  assert.deepEqual(await klingelTreffer("kf_vergangen"), [], "eine geholte Klingelfrist ist bis zum Ende ihrer Lease nicht wieder faellig");
});

test("klingelfrist-folgt-der-test-uhr: bei angehaltener Uhr wird eine Klingelfrist 2000 ms nach der angehaltenen Zeit erst nach Vorstellen um 2000 ms faellig, die Lease folgt der angehaltenen Uhr", async () => {
  steuereTestUhr({ art: "anhalten" });
  const angehaltenUm = jetztMs();
  await zeileMitKlingelfrist("kf_uhr", { um: new Date(angehaltenUm + KLINGELFRIST_MS).toISOString() });

  assert.deepEqual(await klingelTreffer("kf_uhr"), [], "vor dem Vorstellen der angehaltenen Uhr ist die Klingelfrist nicht faellig");

  steuereTestUhr({ art: "vorstellen", ms: KLINGELFRIST_MS });
  const vorgestellt = await klingelTreffer("kf_uhr");
  assert.equal(
    vorgestellt.length,
    1,
    "um 2000 ms vorgestellt ist die Klingelfrist faellig, ohne dass echte Zeit vergeht: die Abfrage vergleicht gegen die angehaltene Zeit der Zeitquelle statt gegen now() der Datenbank",
  );
  assert.equal(vorgestellt[0].versuche, 1);
  assert.equal(
    await leaseEnde("kf_uhr"),
    angehaltenUm + KLINGELFRIST_MS + LEASE_MS,
    "die Lease endet bei der angehaltenen Zeit plus leaseMs",
  );

  assert.deepEqual(await klingelTreffer("kf_uhr"), [], "gleich danach ist die geleaste Klingelfrist nicht wieder faellig");

  steuereTestUhr({ art: "vorstellen", ms: UEBER_DAS_LEASE_ENDE_MS });
  const nachLease = await klingelTreffer("kf_uhr");
  assert.equal(nachLease.length, 1, "ueber das Lease-Ende vorgestellt ist die Klingelfrist wieder faellig");
  assert.equal(nachLease[0].versuche, 2);
});
