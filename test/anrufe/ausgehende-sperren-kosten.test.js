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

const E164_FEHLER = "'to' must be E.164, e.g. +4917212345678";
const SPEND_MONAT_ENDE = /Aktueller Spend-Monat endet am \d{4}-\d{2}-\d{2}\.$/;

test("3395-R4: Zielnummer - Gesperrte Bereiche vor Format, Laengengrenzen der E.164-Nummer", async () => {
  await mitServer({ seed: aufbau([{ name: "a" }]) }, async (srv) => {
    abgelehnt(await rufe(srv, "a", { to: "+4918012345678" }), [HTTP_FORBIDDEN, "denylist"], "Nummer +4918012345678 ist gesperrt (Notruf-/Premium-/Service-Nummer). Anruf verweigert.",
    );
    for (const zu of ["+431234", "+4312345678901234"]) {
      const antwort = await rufe(srv, "a", { to: zu });
      assert.equal(antwort.status, HTTP_BAD_REQUEST, zu);
      assert.deepEqual(antwort.body, { error: E164_FEHLER }, zu);
    }
    for (const zu of ["+431234567", "+431234567890123"]) {
      const antwort = await rufe(srv, "a", { to: zu });
      assert.equal(antwort.status, HTTP_OK, `${zu}: ${JSON.stringify(antwort.body)}`);
    }
    assert.equal((await anrufeVon(srv, "a")).length, 2);
  });
});

test("3395-R4: Tenant-Budget - Decke 0, Reserve knapp ueber dem Rest, genau passend, danach erschoepft", async () => {
  const nr = "+15005550006";
  const zeilen = [{ name: "null", nr }, { name: "knapp", nr }, { name: "genau", nr }];
  const decke = { null: 0, knapp: 59, genau: 60 };
  const budgets = Object.entries(decke).map(([name, cents]) => ({
    tenantId: `t-${name}`,
    budgetCents: cents,
    hardCapCents: cents,
  }));
  await mitServer({ seed: aufbau(zeilen, { budgets }), env: { ...TARIFE, DEFAULT_TENANT_BUDGET_CENTS: "5000" } }, async (srv) => {
    abgelehnt(await rufe(srv, "null"), [HTTP_PAYMENT_REQUIRED, "budget_tenant"], "Dein Budget-Limit ist erreicht: 0.00 von 0.00 EUR verbraucht.",
    );
    abgelehnt(await rufe(srv, "knapp"), [HTTP_PAYMENT_REQUIRED, "reserve_ueber_rest"], /^Dieser Anruf passt nicht mehr in dein Budget: es fehlen 0\.01 EUR\. /,
    );
    const knapp = await rufe(srv, "knapp");
    assert.match(knapp.body.error, SPEND_MONAT_ENDE);
    assert.equal((await rufe(srv, "genau")).status, HTTP_OK);
    const danach = await rufe(srv, "genau", { to: "+4915112340001" });
    abgelehnt(danach, [HTTP_PAYMENT_REQUIRED, "reserve_erschoepft"], /^Dein Budget ist erschoepft: es fehlen 0\.60 EUR\. /);
    assert.match(danach.body.error, SPEND_MONAT_ENDE);
    for (const name of ["null", "knapp"]) assert.deepEqual(await anrufeVon(srv, name), []);
    assert.equal((await anrufeVon(srv, "genau")).length, 1);
  });
});

test("3395-R4: Plan-Minuten - ohne Tarif, ohne Periode oder mit entzogenem Guthaben gesperrt, Betreiber-Mandant ausgenommen", async () => {
  const periode = { stripePlanSlug: "starter", stripeCurrentPeriodStart: nowSeconds() - STUNDE_S };
  const zeilen = [
    { name: "ohneplan" },
    { name: "ohneperiode", tenant: { stripePlanSlug: "starter" } },
    { name: "entzogen", tenant: { ...periode, stripePeriodCreditRevoked: true } },
    { name: "gueltig", tenant: periode },
  ];
  const sperre =
    "Inkludierte Plan-Minuten aufgebraucht. Bitte Tarif anpassen oder neue Abrechnungsperiode abwarten.";
  await mitServer({ seed: aufbau(zeilen), env: ZAHLUNG_ENV }, async (srv) => {
    for (const name of ["ohneplan", "ohneperiode", "entzogen"]) {
      abgelehnt(await rufe(srv, name), [HTTP_PAYMENT_REQUIRED, "minutes"], sperre);
      assert.deepEqual(await anrufeVon(srv, name), [], name);
    }
    assert.equal((await rufe(srv, "gueltig")).status, HTTP_OK);
    const betreiber = await rufe(srv, null);
    assert.equal(betreiber.status, HTTP_OK, JSON.stringify(betreiber.body));
  });
  await mitServer({ seed: aufbau([{ name: "ohneplan" }]) }, async (srv) => {
    assert.equal((await rufe(srv, "ohneplan")).status, HTTP_OK);
  });
});

test("3395-R4: Herkunft - die Absendernummer muss im Zielland des Mandanten zugelassen sein", async () => {
  const zeilen = [
    { name: "heimisch", nr: "+4930111222333", tenant: { country: "DE" } },
    { name: "fremd", nr: "+436601234567", tenant: { country: "DE" } },
    { name: "auslandsziel", nr: "+436601234568", tenant: { country: "DE" } },
    { name: "plattform", nr: "+15005550006", tenant: { country: "DE" } },
    { name: "ohneland", nr: "+436601234569" },
  ];
  await mitServer({ seed: aufbau(zeilen) }, async (srv) => {
    assert.equal((await rufe(srv, "heimisch")).status, HTTP_OK);
    abgelehnt(await rufe(srv, "fremd"), [HTTP_FORBIDDEN, "herkunft"], "Outbound blocked: the active number of this tenant is not registered in the destination country.",
    );
    assert.deepEqual(await anrufeVon(srv, "fremd"), []);
    assert.equal((await rufe(srv, "auslandsziel", { to: AT_ZIEL })).status, HTTP_OK);
    assert.equal((await rufe(srv, "plattform")).status, HTTP_OK);
    assert.equal((await rufe(srv, "ohneland")).status, HTTP_OK);
  });
});
