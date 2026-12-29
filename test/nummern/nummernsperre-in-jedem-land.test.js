import assert from "node:assert/strict";
import { test } from "node:test";

import googleLibphonenumber from "google-libphonenumber";

import { nummernsperre } from "../../src/begriffe/eingang.ts";

const { PhoneNumberFormat, PhoneNumberType, PhoneNumberUtil } = googleLibphonenumber;
const GESPERRTE_ARTEN = ["PREMIUM_RATE", "SHARED_COST", "PERSONAL_NUMBER", "PAGER"];
const MINDESTENS_BEISPIELE = 200;

function beispielnummern() {
  const google = PhoneNumberUtil.getInstance();
  return google.getSupportedRegions().flatMap((land) =>
    GESPERRTE_ARTEN.flatMap((art) => {
      const beispiel = google.getExampleNumberForType(land, PhoneNumberType[art]);
      return beispiel ? [{ land, art, nummer: google.format(beispiel, PhoneNumberFormat.E164) }] : [];
    }),
  );
}

test("Hermes ruft in keinem Land Bezahlnummern, Servicenummern mit Aufpreis, persönliche Nummern oder Pager an", () => {
  const beispiele = beispielnummern();

  assert.ok(beispiele.length > MINDESTENS_BEISPIELE, `erwartet mehr als ${MINDESTENS_BEISPIELE} Beispielnummern, erhalten ${beispiele.length}`);
  assert.deepEqual(
    beispiele.filter(({ nummer }) => nummernsperre(nummer)?.grund !== "denylist"),
    [],
    "diese Beispielnummern sind nicht gesperrt",
  );
});
