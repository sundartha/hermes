import { before, test } from "node:test";
import assert from "node:assert/strict";
import { nowSeconds } from "../helpers.js";
import { USAGE_EVENT_KIND } from "../../src/begriffe/abrechnung.ts";
import {
  ANBIETER_WIRD_GEWAEHLT,
  HTTP_OK,
  HTTP_BAD_REQUEST,
  HTTP_PAYMENT_REQUIRED,
  HTTP_FORBIDDEN,
  MIN_S,
  STUNDE_S,
  AT_ZIEL,
  aufbau,
  starteServer,
  rufe,
  anrufeVon,
  abgelehnt,
  gewaehlteAbsender,
} from "../helpers/ausgehende-sperren.js";
import { isoVor } from "../_iel-inbound-harness.js";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";

const E164_FEHLER = "invalid_e164";
const MINUTEN_GEBUCHT_SQL = `INSERT INTO usage_event (id, tenant_id, kind, quantity, cost_cents, occurred_at)
  VALUES ($1, $2, $3, $4, 0, $5)`;

const IN_PERIODE = { stripePlanSlug: "starter", stripeCurrentPeriodStart: nowSeconds() - STUNDE_S };
const DEUTSCHER_KUNDE = { country: "DE", ...kontingentSaat() };
const SAAT = aufbau([
  { name: "zielnummer", tenant: kontingentSaat() },
  { name: "verbraucht", tenant: IN_PERIODE },
  { name: "ohneplan" },
  { name: "ohneperiode", tenant: { stripePlanSlug: "starter" } },
  { name: "gueltig", tenant: IN_PERIODE },
  { name: "heimisch", tenant: DEUTSCHER_KUNDE },
  { name: "fremd", nr: "+436601234567", tenant: DEUTSCHER_KUNDE },
  { name: "auslandsziel", nr: "+436601234567", tenant: DEUTSCHER_KUNDE },
  { name: "plattform", nr: "+15005550006", tenant: DEUTSCHER_KUNDE },
  { name: "ohneland", nr: "+436601234567", tenant: kontingentSaat() },
]);
const BETREIBER = null;

let srv;
before(async (t) => {
  srv = await starteServer(t, { seed: SAAT, env: ANBIETER_WIRD_GEWAEHLT });
  await srv.sql(MINUTEN_GEBUCHT_SQL, ["ue_verbraucht", "t-verbraucht", USAGE_EVENT_KIND.VOICE_MINUTE, 30, isoVor(MIN_S)]);
});

const wahlenVon = (absender) => gewaehlteAbsender(srv).filter((from) => from === absender).length;
const absenderVon = (name) => SAAT.numbers.find(({ tenantId }) => tenantId === `t-${name}`).e164;

async function wirdGewaehlt(t, name) {
  const { status, body } = await rufe(srv, name);
  assert.equal(status, HTTP_OK, JSON.stringify(body));
  const { from } = (await srv.leseSpeicher()).calls.find(({ id }) => id === body.callId);
  await srv.warteBis(t, () => wahlenVon(from) === 1, [srv.vorspannAttrappe.ereignisse]);
}

test("3395-R4: Zielnummer - Gesperrte Bereiche vor Format, Laengengrenzen der E.164-Nummer", async () => {
  abgelehnt(await rufe(srv, "zielnummer", { to: "+4918012345678" }), [HTTP_FORBIDDEN, "denylist"], "denylist");
  for (const zu of ["+431234", "+4312345678901234"]) {
    const antwort = await rufe(srv, "zielnummer", { to: zu });
    assert.equal(antwort.status, HTTP_BAD_REQUEST, zu);
    assert.deepEqual(antwort.body, { error: E164_FEHLER, reason: "format" }, zu);
  }
  for (const zu of ["+43123/4567", "+43123:4567", "+43123abc4567", "+4312345678/"]) {
    const antwort = await rufe(srv, "zielnummer", { to: zu });
    assert.equal(antwort.status, HTTP_BAD_REQUEST, `${zu} hat ein Zeichen, das keine Ziffer ist, und wird abgelehnt`);
    assert.deepEqual(antwort.body, { error: E164_FEHLER, reason: "format" }, zu);
  }
  for (const zu of ["+431234567", "+431234567890123"]) {
    const antwort = await rufe(srv, "zielnummer", { to: zu });
    assert.equal(antwort.status, HTTP_OK, `${zu}: ${JSON.stringify(antwort.body)}`);
  }
  assert.equal((await anrufeVon(srv, "zielnummer")).length, 2);
});

for (const { wer, name } of [
  { wer: "Ein Kunde mit verbrauchten Plan-Minuten", name: "verbraucht" },
  { wer: "Ein Kunde ohne Tarif", name: "ohneplan" },
  { wer: "Ein Kunde ohne Abrechnungsperiode", name: "ohneperiode" },
])
  test(`${wer} kann nicht anrufen: 402 minutes, kein gespeicherter Anruf, keine Wahl beim Anbieter`, async () => {
    abgelehnt(await rufe(srv, name), [HTTP_PAYMENT_REQUIRED, "minutes"], "minutes");

    assert.deepEqual(await anrufeVon(srv, name), []);
    assert.equal(wahlenVon(absenderVon(name)), 0);
  });

for (const { wer, name } of [
  { wer: "Ein Kunde mit freien Plan-Minuten", name: "gueltig" },
  { wer: "Das Betreiberkonto ohne Tarif", name: BETREIBER },
])
  test(`${wer} kann anrufen, und beim Anbieter wird genau einmal gewählt`, async (t) => {
    await wirdGewaehlt(t, name);
  });

test("3395-R4: Herkunft - die Absendernummer muss im Zielland des Mandanten zugelassen sein", async () => {
  assert.equal((await rufe(srv, "heimisch")).status, HTTP_OK);
  abgelehnt(await rufe(srv, "fremd"), [HTTP_FORBIDDEN, "herkunft"], "herkunft");
  assert.deepEqual(await anrufeVon(srv, "fremd"), []);
  assert.equal((await rufe(srv, "auslandsziel", { to: AT_ZIEL })).status, HTTP_OK);
  assert.equal((await rufe(srv, "plattform")).status, HTTP_OK);
  assert.equal((await rufe(srv, "ohneland")).status, HTTP_OK);
});
