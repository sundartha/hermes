import assert from "node:assert/strict";
import { test } from "node:test";

import { nummernsperre } from "../../src/begriffe/eingang.ts";

const KEINE_GUELTIGE_NUMMER = [
  { nummer: "110", was: "Notruf in Deutschland" },
  { nummer: "112", was: "Notruf in Europa" },
  { nummer: "911", was: "Notruf in Nordamerika" },
  { nummer: "999", was: "Notruf in Großbritannien" },
  { nummer: "111", was: "Kurzwahl des britischen Gesundheitsdienstes" },
  { nummer: "988", was: "Kurzwahl des US-Krisentelefons" },
  { nummer: "116117", was: "Kurzwahl des ärztlichen Bereitschaftsdienstes" },
  { nummer: "+49110", was: "Notruf mit Landesvorwahl" },
  { nummer: "+49116117", was: "Bereitschaftsdienst mit Landesvorwahl" },
  { nummer: "+44116123", was: "britische Telefonseelsorge mit Landesvorwahl" },
  { nummer: "+4911833", was: "deutsche Auskunft" },
  { nummer: "+19115551234", was: "US-Nummer mit der Ortsvorwahl 911" },
  { nummer: "+49015112345678", was: "überzählige Null nach der Landesvorwahl" },
  { nummer: "+4915112345678;ext=5", was: "Nummer mit angehängter Durchwahl" },
];

for (const { nummer, was } of KEINE_GUELTIGE_NUMMER) {
  test(`Hermes ruft ${nummer} nicht an, weil es keine gültige vollständige Nummer ist (${was})`, () => {
    assert.deepEqual(nummernsperre(nummer), { grund: "format" });
  });
}

const GESPERRTE_ART = [
  { nummer: "+4990090012345", art: "PREMIUM_RATE", was: "deutsche 0900" },
  { nummer: "+491378123456", art: "PREMIUM_RATE", was: "deutsche 0137" },
  { nummer: "+19005551234", art: "PREMIUM_RATE", was: "US 900" },
  { nummer: "+448431234567", art: "PREMIUM_RATE", was: "britische 0843" },
  { nummer: "+39899123456", art: "PREMIUM_RATE", was: "italienische 899" },
  { nummer: "+34803123456", art: "PREMIUM_RATE", was: "spanische 803" },
  { nummer: "+41900123456", art: "PREMIUM_RATE", was: "Schweizer 0900" },
  { nummer: "+43900123456", art: "PREMIUM_RATE", was: "österreichische 0900" },
  { nummer: "+31900123456", art: "PREMIUM_RATE", was: "niederländische 0900" },
  { nummer: "+611900123456", art: "PREMIUM_RATE", was: "australische 1900" },
  { nummer: "+491801234567", art: "SHARED_COST", was: "deutsche 0180" },
  { nummer: "+611300123456", art: "SHARED_COST", was: "australische 1300" },
  { nummer: "+4970012345678", art: "PERSONAL_NUMBER", was: "deutsche 0700" },
  { nummer: "+15005551234", art: "PERSONAL_NUMBER", was: "US 500" },
  { nummer: "+447012345678", art: "PERSONAL_NUMBER", was: "britische 070" },
  { nummer: "+870773123456", art: "NON_GEOGRAPHIC", was: "Satellitentelefon von Inmarsat" },
  { nummer: "+8816123456789", art: "NON_GEOGRAPHIC", was: "Satellitentelefon von Iridium" },
  { nummer: "+8821612345678", art: "NON_GEOGRAPHIC", was: "internationales Netz +882" },
  { nummer: "+979123456789", art: "NON_GEOGRAPHIC", was: "internationale Bezahlnummer" },
  { nummer: "+80012345678", art: "NON_GEOGRAPHIC", was: "internationale Servicenummer" },
];

for (const { nummer, art, was } of GESPERRTE_ART) {
  test(`Hermes ruft ${nummer} nicht an, weil die Art der Nummer gesperrt ist (${was})`, () => {
    assert.deepEqual(nummernsperre(nummer), { grund: "denylist", art });
  });
}

const ERLAUBT = [
  { nummer: "+4915112345678", was: "deutsches Handy" },
  { nummer: "+4930123456", was: "Festnetz in Berlin" },
  { nummer: "+498001234567", was: "gebührenfreie Nummer in Deutschland" },
  { nummer: "+16502530000", was: "Festnetz in Kalifornien" },
  { nummer: "+18005551234", was: "gebührenfreie Nummer in den USA" },
  { nummer: "+393331234567", was: "italienisches Handy" },
  { nummer: "+390612345678", was: "Festnetz in Rom, die Null gehört dort zur Nummer" },
  { nummer: "+443301234567", was: "landesweite Nummer in Großbritannien" },
  { nummer: "+441189390900", was: "Festnetz in Reading" },
  { nummer: "+33118001234", was: "Festnetz in Frankreich" },
  { nummer: "+18765551234", was: "Jamaika, hoher Preis" },
  { nummer: "+5352345678", was: "Kuba, hoher Preis" },
  { nummer: "+2521234567", was: "Somalia, hoher Preis" },
];

for (const { nummer, was } of ERLAUBT) {
  test(`Hermes darf ${nummer} anrufen (${was})`, () => {
    assert.equal(nummernsperre(nummer), null);
  });
}
