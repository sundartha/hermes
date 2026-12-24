import assert from "node:assert/strict";
import { test } from "node:test";

import {
  HTTP_PAYMENT_REQUIRED,
  ZAHLUNG_ENV,
  aufbau,
  mitServer,
  rufe,
  anrufeVon,
} from "../helpers/ausgehende-sperren.js";

const KENNUNG = /^[a-z0-9_]+$/;
const ZIFFER = /\d/;

function erwarteKennung(antwort, { fall, status, kennung }) {
  assert.equal(antwort.status, status, `${fall}: Status wie heute (${JSON.stringify(antwort.body)})`);
  assert.equal(antwort.body.reason, kennung, `${fall}: reason wie heute`);
  assert.equal(antwort.body.error, kennung, `${fall}: error ist die Kennung des Sperrgrunds, kein Satz`);
  assert.match(antwort.body.error, KENNUNG, `${fall}: error besteht nur aus Kleinbuchstaben, Ziffern und _`);
  assert.ok(!ZIFFER.test(antwort.body.error), `${fall}: error nennt keinen Betrag und kein Datum`);
}

test("POST /api/calls: aufgebrauchte Plan-Minuten nennen in error den Sperrgrund minutes, kein Anruf entsteht", async () => {
  await mitServer({ seed: aufbau([{ name: "ohneplan" }]), env: ZAHLUNG_ENV }, async (srv) => {
    erwarteKennung(await rufe(srv, "ohneplan"), { fall: "Plan-Minuten aufgebraucht", status: HTTP_PAYMENT_REQUIRED, kennung: "minutes" });
    assert.deepEqual(await anrufeVon(srv, "ohneplan"), [], "kein Call-Datensatz");
  });
});
