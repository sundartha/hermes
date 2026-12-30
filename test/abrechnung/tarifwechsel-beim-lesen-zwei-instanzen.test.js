import assert from "node:assert/strict";
import { test } from "node:test";

import { jetztMs } from "../../src/utils/zeitquelle.ts";
import { STRIPE_ROUTEN_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { PLAN_PRICE_BOOT_ENV } from "../helpers.js";
import { aboGemeldet, ABOS_LESEN, kaufGemeldet } from "../helpers/kauf-ohne-anmeldung-anbieter.js";
import { aufbau, bisVerarbeitet, KUNDE, melde, meldeUndVerarbeite, SPERREN_ABLAUFEN_LASSEN } from "../helpers/kauf-ohne-anmeldung-zwei-instanzen.js";
import { signiertSenden } from "../helpers/stripe-meldung-senden.js";
import { warteBis } from "../pg-helpers.js";

const ZEITGRENZE = { timeout: 240_000 };
const HTTP_OK = 200;
const ZEHN_MINUTEN_MS = 600_000;

function wechseltZuPro({ anbieter, kauf }) {
  const { abos } = anbieter.stripe;
  const stelle = abos.findIndex(({ id }) => id === kauf.abo.id);
  const [posten] = abos[stelle].items.data;
  abos[stelle] = { ...abos[stelle], items: { object: "list", data: [{ ...posten, price: { id: PLAN_PRICE_BOOT_ENV.STRIPE_BUSINESS_PRICE_ID } }] } };
}

const tarifVon = async ({ sql }) => (await sql("SELECT stripe_plan_slug AS tarif FROM tenant WHERE stripe_customer_id = $1", [KUNDE])).map(({ tarif }) => tarif);

const gemeldetAm = async ({ sql }) => (await sql("SELECT gemeldet_am::text AS zeit FROM stripe_kunde_abgleich WHERE kunde = $1", [KUNDE]))[0].zeit;

async function meldungBeimLesen(t, welt) {
  const bisher = await gemeldetAm(welt);
  wechseltZuPro(welt);
  const antwort = melde(welt.b, aboGemeldet(welt.kauf));
  await warteBis(t, { quellen: [welt.aenderungen] }, async () => (await gemeldetAm(welt)) !== bisher);
  return { antwort };
}

async function kundeMitStarter(t) {
  const welt = await aufbau(t);
  if (!welt) return null;
  assert.equal((await meldeUndVerarbeite(t, welt, { an: welt.b, ereignis: kaufGemeldet(welt.kauf) })).status, HTTP_OK);
  assert.deepEqual(await tarifVon(welt), ["starter"]);
  return welt;
}

test("Die Uhr des lesenden Servers geht zehn Minuten vor, der Tarif wechselt beim Lesen auf Pro, und der andere Server bekommt die Meldung: Hermes liest noch einmal, und der Kunde hat Pro", ZEITGRENZE, async (t) => {
  const welt = await kundeMitStarter(t);
  if (!welt) return;
  const { a, b, anbieter, kauf } = welt;
  await a.uhr.anhalten();
  await a.uhr.vorstellen(ZEHN_MINUTEN_MS);
  const lesen = anbieter.anhalten(ABOS_LESEN, { nachAusfuehrung: true });
  const vorgehend = { basis: a.localUrl, pfad: "/webhooks/stripe", geheimnis: STRIPE_ROUTEN_GEHEIMNIS, jetztMs: jetztMs() + ZEHN_MINUTEN_MS };
  const ersteMeldung = signiertSenden(vorgehend, aboGemeldet(kauf));
  await lesen.angekommen;
  const zweiteMeldung = await meldungBeimLesen(t, welt).finally(lesen.weiter);

  assert.deepEqual([(await ersteMeldung).status, (await zweiteMeldung.antwort).status], [HTTP_OK, HTTP_OK], `--- A ---\n${a.stdout}\n--- B ---\n${b.stdout}`);
  await bisVerarbeitet(t, welt);
  await a.stop();
  assert.deepEqual(await tarifVon(welt), ["business"]);
});

test("Ein Server wartet so lange auf Stripe, dass seine Sperre abläuft, und der andere liest inzwischen den Wechsel auf Pro: Das alte Starter überschreibt Pro nicht", ZEITGRENZE, async (t) => {
  const welt = await kundeMitStarter(t);
  if (!welt) return;
  const { a, b, sql, anbieter, kauf } = welt;
  const lesen = anbieter.anhalten(ABOS_LESEN, { nachAusfuehrung: true });
  const ersteMeldung = melde(a, aboGemeldet(kauf));
  await lesen.angekommen;
  await sql(SPERREN_ABLAUFEN_LASSEN);

  wechseltZuPro(welt);
  assert.equal((await meldeUndVerarbeite(t, welt, { an: b, ereignis: aboGemeldet(kauf) })).status, HTTP_OK);
  assert.deepEqual(await tarifVon(welt), ["business"], "der andere Server hat Pro übernommen");
  lesen.weiter();

  assert.equal((await ersteMeldung).status, HTTP_OK);
  await a.stop();
  assert.deepEqual(await tarifVon(welt), ["business"]);
});
