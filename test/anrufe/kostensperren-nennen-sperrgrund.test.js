import assert from "node:assert/strict";
import { test } from "node:test";

import {
  HTTP_OK,
  HTTP_PAYMENT_REQUIRED,
  TARIFE,
  ZAHLUNG_ENV,
  aufbau,
  mitServer,
  rufe,
  anrufeVon,
} from "../helpers/ausgehende-sperren.js";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";

const KENNUNG = /^[a-z0-9_]+$/;
const ZIFFER = /\d/;
const ZWEITES_ZIEL = "+4915112340001";
const ABSENDER = "+15005550006";
const DECKE_NULL_CENT = 0;
const DECKE_EINEN_CENT_UNTER_RESERVE = 59;
const DECKE_GLEICH_RESERVE = 60;
const STANDARD_DECKE_CENT = "5000";

function erwarteKennung(antwort, { fall, status, kennung }) {
  assert.equal(antwort.status, status, `${fall}: Status wie heute (${JSON.stringify(antwort.body)})`);
  assert.equal(antwort.body.reason, kennung, `${fall}: reason wie heute`);
  assert.equal(antwort.body.error, kennung, `${fall}: error ist die Kennung des Sperrgrunds, kein Satz`);
  assert.match(antwort.body.error, KENNUNG, `${fall}: error besteht nur aus Kleinbuchstaben, Ziffern und _`);
  assert.ok(!ZIFFER.test(antwort.body.error), `${fall}: error nennt keinen Betrag und kein Datum`);
}

const budget = (name, cents) => ({ tenantId: `t-${name}`, budgetCents: cents, hardCapCents: cents });

test("POST /api/calls: Budget- und Reservierungssperren nennen in error den Sperrgrund aus reason, ohne Betrag und Datum, kein Anruf entsteht", async () => {
  const zeilen = [
    { name: "null", nr: ABSENDER, tenant: kontingentSaat() },
    { name: "knapp", nr: ABSENDER, tenant: kontingentSaat() },
    { name: "genau", nr: ABSENDER, tenant: kontingentSaat() },
  ];
  const budgets = [budget("null", DECKE_NULL_CENT), budget("knapp", DECKE_EINEN_CENT_UNTER_RESERVE), budget("genau", DECKE_GLEICH_RESERVE)];
  await mitServer({ seed: aufbau(zeilen, { budgets }), env: { ...TARIFE, DEFAULT_TENANT_BUDGET_CENTS: STANDARD_DECKE_CENT } }, async (srv) => {
    erwarteKennung(await rufe(srv, "null"), { fall: "Decke erreicht", status: HTTP_PAYMENT_REQUIRED, kennung: "budget_tenant" });
    erwarteKennung(await rufe(srv, "knapp"), { fall: "Reserve ueber dem Rest", status: HTTP_PAYMENT_REQUIRED, kennung: "reserve_ueber_rest" });
    for (const name of ["null", "knapp"]) assert.deepEqual(await anrufeVon(srv, name), [], `${name}: kein Call-Datensatz`);
    assert.equal((await rufe(srv, "genau")).status, HTTP_OK);
    erwarteKennung(await rufe(srv, "genau", { to: ZWEITES_ZIEL }), {
      fall: "Budget erschoepft",
      status: HTTP_PAYMENT_REQUIRED,
      kennung: "reserve_erschoepft",
    });
    assert.equal((await anrufeVon(srv, "genau")).length, 1, "nur der erste Anruf entsteht");
  });
});

test("POST /api/calls: aufgebrauchte Plan-Minuten nennen in error den Sperrgrund minutes, kein Anruf entsteht", async () => {
  await mitServer({ seed: aufbau([{ name: "ohneplan" }]), env: ZAHLUNG_ENV }, async (srv) => {
    erwarteKennung(await rufe(srv, "ohneplan"), { fall: "Plan-Minuten aufgebraucht", status: HTTP_PAYMENT_REQUIRED, kennung: "minutes" });
    assert.deepEqual(await anrufeVon(srv, "ohneplan"), [], "kein Call-Datensatz");
  });
});
