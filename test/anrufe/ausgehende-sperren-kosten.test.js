import { test } from "node:test";
import assert from "node:assert/strict";
import { nowSeconds } from "../helpers.js";
import {
  HTTP_OK,
  HTTP_BAD_REQUEST,
  HTTP_PAYMENT_REQUIRED,
  HTTP_FORBIDDEN,
  STUNDE_S,
  TARIFE,
  ZAHLUNG_ENV,
  AT_ZIEL,
  aufbau,
  mitServer,
  rufe,
  anrufeVon,
  abgelehnt,
} from "../helpers/ausgehende-sperren.js";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";

const E164_FEHLER = "invalid_e164";

test("3395-R4: Zielnummer - Gesperrte Bereiche vor Format, Laengengrenzen der E.164-Nummer", async () => {
  await mitServer({ seed: aufbau([{ name: "a", tenant: kontingentSaat() }]) }, async (srv) => {
    abgelehnt(await rufe(srv, "a", { to: "+4918012345678" }), [HTTP_FORBIDDEN, "denylist"], "denylist",
    );
    for (const zu of ["+431234", "+4312345678901234"]) {
      const antwort = await rufe(srv, "a", { to: zu });
      assert.equal(antwort.status, HTTP_BAD_REQUEST, zu);
      assert.deepEqual(antwort.body, { error: E164_FEHLER }, zu);
    }
    for (const zu of ["+43123/4567", "+43123:4567", "+43123abc4567", "+4312345678/"]) {
      const antwort = await rufe(srv, "a", { to: zu });
      assert.equal(antwort.status, HTTP_BAD_REQUEST, `${zu} hat ein Zeichen, das keine Ziffer ist, und wird abgelehnt`);
      assert.deepEqual(antwort.body, { error: E164_FEHLER }, zu);
    }
    for (const zu of ["+431234567", "+431234567890123"]) {
      const antwort = await rufe(srv, "a", { to: zu });
      assert.equal(antwort.status, HTTP_OK, `${zu}: ${JSON.stringify(antwort.body)}`);
    }
    assert.equal((await anrufeVon(srv, "a")).length, 2);
  });
});

test("3395-R4: Kostendecke - Decke 0, knapp unter der Reserve oder genau passend sperrt keinen aktiven Kunden mit Restminuten", async () => {
  const nr = "+15005550006";
  const zeilen = [
    { name: "null", nr, tenant: kontingentSaat() },
    { name: "knapp", nr, tenant: kontingentSaat() },
    { name: "genau", nr, tenant: kontingentSaat() },
  ];
  const decke = { null: 0, knapp: 59, genau: 60 };
  const budgets = Object.entries(decke).map(([name, cents]) => ({
    tenantId: `t-${name}`,
    budgetCents: cents,
    hardCapCents: cents,
  }));
  await mitServer({ seed: aufbau(zeilen, { budgets }), env: { ...TARIFE, DEFAULT_TENANT_BUDGET_CENTS: "5000" } }, async (srv) => {
    for (const name of ["null", "knapp", "genau"]) {
      const antwort = await rufe(srv, name);
      assert.equal(antwort.status, HTTP_OK, `Decke ${decke[name]} Cent darf den Anruf von ${name} nicht sperren: ${JSON.stringify(antwort.body)}`);
    }
    const zweiter = await rufe(srv, "genau", { to: "+4915112340001" });
    assert.equal(zweiter.status, HTTP_OK, `ein zweiter Anruf wird nicht wegen der Reserve des ersten abgelehnt: ${JSON.stringify(zweiter.body)}`);
    for (const name of ["null", "knapp"]) assert.equal((await anrufeVon(srv, name)).length, 1, name);
    assert.equal((await anrufeVon(srv, "genau")).length, 2);
  });
});

test("3395-R4: Plan-Minuten - ohne Tarif oder ohne Periode gesperrt, Betreiber-Mandant ausgenommen", async () => {
  const periode = { stripePlanSlug: "starter", stripeCurrentPeriodStart: nowSeconds() - STUNDE_S };
  const zeilen = [
    { name: "ohneplan" },
    { name: "ohneperiode", tenant: { stripePlanSlug: "starter" } },
    { name: "gueltig", tenant: periode },
  ];
  await mitServer({ seed: aufbau(zeilen), env: ZAHLUNG_ENV }, async (srv) => {
    for (const name of ["ohneplan", "ohneperiode"]) {
      abgelehnt(await rufe(srv, name), [HTTP_PAYMENT_REQUIRED, "minutes"], "minutes");
      assert.deepEqual(await anrufeVon(srv, name), [], name);
    }
    assert.equal((await rufe(srv, "gueltig")).status, HTTP_OK);
    const betreiber = await rufe(srv, null);
    assert.equal(betreiber.status, HTTP_OK, JSON.stringify(betreiber.body));
  });
  await mitServer({ seed: aufbau([{ name: "ohneplan" }]) }, async (srv) => {
    abgelehnt(await rufe(srv, "ohneplan"), [HTTP_PAYMENT_REQUIRED, "minutes"], "minutes");
    assert.deepEqual(await anrufeVon(srv, "ohneplan"), [], "ohne Plan auch ohne Zahlungs-Umgebung kein Anruf");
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
