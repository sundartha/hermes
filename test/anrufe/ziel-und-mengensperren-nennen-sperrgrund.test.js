import assert from "node:assert/strict";
import { test } from "node:test";

import { seedCall } from "../helpers.js";
import { isoVor } from "../_iel-inbound-harness.js";
import {
  HTTP_BAD_REQUEST,
  HTTP_FORBIDDEN,
  HTTP_TOO_MANY,
  MIN_S,
  ZIEL,
  aufbau,
  mitServer,
  rufe,
  anrufeVon,
} from "../helpers/ausgehende-sperren.js";

const KENNUNG = /^[a-z0-9_]+$/;
const GESPERRTE_SONDERNUMMER = "+4918012345678";
const ZIEL_AUSSERHALB_DER_LAENDER = "+33612345678";
const FRUEHERES_ZIEL = "+4915199990000";

const frueherAnruf = (name, to) =>
  seedCall({ id: `alt_${name}`, tenantId: `t-${name}`, status: "completed", to, startedAt: isoVor(MIN_S) });

const SPERREN_AM_EINGANG = [
  { fall: "Sondernummer auf der Sperrliste", mandant: "sonder", koerper: { to: GESPERRTE_SONDERNUMMER }, status: HTTP_FORBIDDEN, kennung: "denylist" },
  { fall: "Land nicht freigegeben", mandant: "land", koerper: { to: ZIEL_AUSSERHALB_DER_LAENDER }, status: HTTP_FORBIDDEN, kennung: "land" },
  { fall: "Stundenlimit erreicht", mandant: "stunde", status: HTTP_TOO_MANY, kennung: "stundenlimit" },
  { fall: "Wiederhol-Limit je Ziel erreicht", mandant: "ziel", status: HTTP_TOO_MANY, kennung: "ziel_limit" },
  { fall: "eckige Klammern im gespeicherten Namen", mandant: "klammer", status: HTTP_BAD_REQUEST, kennung: "klammer_im_sprechtext" },
];

function saat() {
  return aufbau(
    [
      { name: "sonder" },
      { name: "land" },
      { name: "stunde" },
      { name: "ziel" },
      { name: "klammer", tenant: { ownerName: "Jonas [calm] Beispiel" } },
    ],
    {
      profile: { stunde: { maxCallsPerHour: 1 } },
      calls: [frueherAnruf("stunde", FRUEHERES_ZIEL), frueherAnruf("ziel", ZIEL)],
    },
  );
}

function erwarteKennung(antwort, { fall, status, kennung }, zielnummer) {
  assert.equal(antwort.status, status, `${fall}: Status wie heute (${JSON.stringify(antwort.body)})`);
  assert.equal(antwort.body.reason, kennung, `${fall}: reason wie heute`);
  assert.equal(antwort.body.error, kennung, `${fall}: error ist die Kennung des Sperrgrunds, kein Satz`);
  assert.match(antwort.body.error, KENNUNG, `${fall}: error besteht nur aus Kleinbuchstaben, Ziffern und _`);
  assert.ok(!antwort.body.error.includes(zielnummer), `${fall}: error nennt die Zielnummer nicht`);
}

test("POST /api/calls: Ziel- und Mengensperren nennen in error den Sperrgrund aus reason, ohne Zielnummer, Status bleibt, kein neuer Anruf", async () => {
  await mitServer({ seed: saat(), env: { ALLOWED_COUNTRY_CODES: "+43,+49", PER_TARGET_CALL_CAP: "1" } }, async (srv) => {
    for (const zeile of SPERREN_AM_EINGANG) {
      const zielnummer = zeile.koerper?.to ?? ZIEL;
      erwarteKennung(await rufe(srv, zeile.mandant, zeile.koerper), zeile, zielnummer);
      const neue = (await anrufeVon(srv, zeile.mandant)).filter((anruf) => !anruf.id.startsWith("alt_"));
      assert.deepEqual(neue, [], `${zeile.fall}: kein neuer Call-Datensatz`);
    }
  });
});
