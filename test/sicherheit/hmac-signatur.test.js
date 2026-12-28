import assert from "node:assert/strict";
import crypto from "node:crypto";
import { test } from "node:test";

import { hmacSignaturGueltig } from "../../src/utils/eingang.ts";
import { STRIPE_FALSCHES_GEHEIMNIS, STRIPE_SIGNATUR_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";

const JETZT_S = 1_800_000_000;
const TOLERANZ_S = 300;
const ROHTEXT = '{"meldung":"Grüße"}';
const KEIN_HEX = "z".repeat(64);

function signatur(zeitstempel, geheimnis = STRIPE_SIGNATUR_GEHEIMNIS) {
  return crypto.createHmac("sha256", geheimnis).update(`${zeitstempel}.${ROHTEXT}`).digest("hex");
}

const RICHTIG = signatur(JETZT_S);

const FAELLE = [
  { fall: "richtig signiert im Schema v1", kopf: `t=${JETZT_S},v1=${RICHTIG}`, gueltig: true },
  { fall: "richtig signiert im Schema v0", schema: "v0", kopf: `t=${JETZT_S},v0=${RICHTIG}`, gueltig: true },
  { fall: "genau 300 Sekunden alt", kopf: `t=${JETZT_S - 300},v1=${signatur(JETZT_S - 300)}`, gueltig: true },
  { fall: "301 Sekunden alt", kopf: `t=${JETZT_S - 301},v1=${signatur(JETZT_S - 301)}`, gueltig: false },
  { fall: "301 Sekunden in der Zukunft", kopf: `t=${JETZT_S + 301},v1=${signatur(JETZT_S + 301)}`, gueltig: false },
  { fall: "alte Signatur mit neuem Zeitstempel", kopf: `t=${JETZT_S},v1=${signatur(JETZT_S - 301)}`, gueltig: false },
  { fall: "mit anderem Geheimnis signiert", kopf: `t=${JETZT_S},v1=${signatur(JETZT_S, STRIPE_FALSCHES_GEHEIMNIS)}`, gueltig: false },
  { fall: "Rohtext nach dem Signieren geändert", rohtext: Buffer.from('{"meldung":"Grüsse"}'), kopf: `t=${JETZT_S},v1=${RICHTIG}`, gueltig: false },
  { fall: "Kopf fehlt", kopf: undefined, gueltig: false },
  { fall: "Kopf ohne Zeitstempel", kopf: `v1=${RICHTIG}`, gueltig: false },
  { fall: "Zeitstempel ist keine Zahl", kopf: `t=gestern,v1=${signatur("gestern")}`, gueltig: false },
  { fall: "nur Signatur eines anderen Schemas", kopf: `t=${JETZT_S},v0=${RICHTIG}`, gueltig: false },
  { fall: "Geheimnis ist leer", geheimnis: "", kopf: `t=${JETZT_S},v1=${signatur(JETZT_S, "")}`, gueltig: false },
  { fall: "Rohtext fehlt", rohtext: undefined, kopf: `t=${JETZT_S},v1=${RICHTIG}`, gueltig: false },
  { fall: "64 Zeichen, die kein Hex sind", kopf: `t=${JETZT_S},v1=${KEIN_HEX}`, gueltig: false },
  { fall: "62 richtige Zeichen und zwei, die kein Hex sind", kopf: `t=${JETZT_S},v1=${RICHTIG.slice(0, 62)}zz`, gueltig: false },
  { fall: "zwei Signaturen, die zweite stimmt", kopf: `t=${JETZT_S},v1=${signatur(JETZT_S, STRIPE_FALSCHES_GEHEIMNIS)},v1=${RICHTIG}`, gueltig: true },
  { fall: "zwei Signaturen, die erste ist kein Hex, die zweite stimmt", kopf: `t=${JETZT_S},v1=${KEIN_HEX},v1=${RICHTIG}`, gueltig: true },
];

for (const { fall, gueltig, ...eingabe } of FAELLE) {
  test(`Eine signierte Meldung wird ${gueltig ? "angenommen" : "abgelehnt"}: ${fall}`, () => {
    const ergebnis = hmacSignaturGueltig({
      rohtext: Buffer.from(ROHTEXT),
      geheimnis: STRIPE_SIGNATUR_GEHEIMNIS,
      schema: "v1",
      toleranzS: TOLERANZ_S,
      jetztS: JETZT_S,
      ...eingabe,
    });

    assert.equal(ergebnis, gueltig);
  });
}
