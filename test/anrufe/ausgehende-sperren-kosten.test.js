import { test } from "node:test";
import assert from "node:assert/strict";
import { nowSeconds } from "../helpers.js";
import { USAGE_EVENT_KIND } from "../../src/begriffe/abrechnung.ts";
import { findPlan } from "../../src/begriffe/plans.ts";
import {
  ANBIETER_WIRD_GEWAEHLT,
  HTTP_OK,
  HTTP_BAD_REQUEST,
  HTTP_PAYMENT_REQUIRED,
  HTTP_FORBIDDEN,
  MIN_S,
  STUNDE_S,
  ZAHLUNG_ENV,
  AT_ZIEL,
  aufbau,
  mitServer,
  rufe,
  anrufeVon,
  neueAnrufe,
  nurErlaubteWerdenGewaehlt,
  abgelehnt,
  wahlenBeimAnbieter,
} from "../helpers/ausgehende-sperren.js";
import { isoVor } from "../_iel-inbound-harness.js";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";

const E164_FEHLER = "invalid_e164";
const MINUTEN_GEBUCHT_SQL = `INSERT INTO usage_event (id, tenant_id, kind, quantity, cost_cents, occurred_at)
  VALUES ($1, $2, $3, $4, 0, $5)`;

test("3395-R4: Zielnummer - Gesperrte Bereiche vor Format, Laengengrenzen der E.164-Nummer", async () => {
  await mitServer({ seed: aufbau([{ name: "a", tenant: kontingentSaat() }]) }, async (srv) => {
    abgelehnt(await rufe(srv, "a", { to: "+4918012345678" }), [HTTP_FORBIDDEN, "denylist"], "denylist",
    );
    for (const zu of ["+431234", "+4312345678901234"]) {
      const antwort = await rufe(srv, "a", { to: zu });
      assert.equal(antwort.status, HTTP_BAD_REQUEST, zu);
      assert.deepEqual(antwort.body, { error: E164_FEHLER, reason: "format" }, zu);
    }
    for (const zu of ["+43123/4567", "+43123:4567", "+43123abc4567", "+4312345678/"]) {
      const antwort = await rufe(srv, "a", { to: zu });
      assert.equal(antwort.status, HTTP_BAD_REQUEST, `${zu} hat ein Zeichen, das keine Ziffer ist, und wird abgelehnt`);
      assert.deepEqual(antwort.body, { error: E164_FEHLER, reason: "format" }, zu);
    }
    for (const zu of ["+431234567", "+431234567890123"]) {
      const antwort = await rufe(srv, "a", { to: zu });
      assert.equal(antwort.status, HTTP_OK, `${zu}: ${JSON.stringify(antwort.body)}`);
    }
    assert.equal((await anrufeVon(srv, "a")).length, 2);
  });
});

test("3395-R4: Plan-Minuten - verbraucht, ohne Tarif oder ohne Periode gesperrt und nicht gewaehlt, Betreiber-Mandant ausgenommen", async (t) => {
  const periode = { stripePlanSlug: "starter", stripeCurrentPeriodStart: nowSeconds() - STUNDE_S };
  const zeilen = [
    { name: "verbraucht", tenant: periode },
    { name: "ohneplan" },
    { name: "ohneperiode", tenant: { stripePlanSlug: "starter" } },
    { name: "gueltig", tenant: periode },
  ];
  await mitServer({ seed: aufbau(zeilen), env: { ...ZAHLUNG_ENV, ...ANBIETER_WIRD_GEWAEHLT } }, async (srv) => {
    await srv.sql(MINUTEN_GEBUCHT_SQL, ["ue_verbraucht", "t-verbraucht", USAGE_EVENT_KIND.VOICE_MINUTE, findPlan("starter").includedMinutes, isoVor(MIN_S)]);
    for (const name of ["verbraucht", "ohneplan", "ohneperiode"]) {
      abgelehnt(await rufe(srv, name), [HTTP_PAYMENT_REQUIRED, "minutes"], "minutes");
      assert.deepEqual(await neueAnrufe(srv), [], name);
    }
    assert.equal(wahlenBeimAnbieter(srv), 0, "ohne Minuten wird beim Anbieter nicht gewaehlt");
    await nurErlaubteWerdenGewaehlt(t, srv, ["gueltig", null]);
  });
  await mitServer({ seed: aufbau([{ name: "ohneplan" }, { name: "gueltig", tenant: periode }]), env: ANBIETER_WIRD_GEWAEHLT }, async (srv) => {
    abgelehnt(await rufe(srv, "ohneplan"), [HTTP_PAYMENT_REQUIRED, "minutes"], "minutes");
    assert.deepEqual(await neueAnrufe(srv), [], "ohne Plan auch ohne Zahlungs-Umgebung kein Anruf");
    await nurErlaubteWerdenGewaehlt(t, srv, ["gueltig"]);
  });
});

test("3395-R4: Herkunft - die Absendernummer muss im Zielland des Mandanten zugelassen sein", async () => {
  const zeilen = [
    { name: "heimisch", nr: "+4930111222333", tenant: { country: "DE", ...kontingentSaat() } },
    { name: "fremd", nr: "+436601234567", tenant: { country: "DE", ...kontingentSaat() } },
    { name: "auslandsziel", nr: "+436601234568", tenant: { country: "DE", ...kontingentSaat() } },
    { name: "plattform", nr: "+15005550006", tenant: { country: "DE", ...kontingentSaat() } },
    { name: "ohneland", nr: "+436601234569", tenant: kontingentSaat() },
  ];
  await mitServer({ seed: aufbau(zeilen) }, async (srv) => {
    assert.equal((await rufe(srv, "heimisch")).status, HTTP_OK);
    abgelehnt(await rufe(srv, "fremd"), [HTTP_FORBIDDEN, "herkunft"], "herkunft",
    );
    assert.deepEqual(await anrufeVon(srv, "fremd"), []);
    assert.equal((await rufe(srv, "auslandsziel", { to: AT_ZIEL })).status, HTTP_OK);
    assert.equal((await rufe(srv, "plattform")).status, HTTP_OK);
    assert.equal((await rufe(srv, "ohneland")).status, HTTP_OK);
  });
});
