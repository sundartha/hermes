import assert from "node:assert/strict";
import { test } from "node:test";

import { seedCall } from "../helpers.js";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";
import { isoVor } from "../_iel-inbound-harness.js";
import {
  ANBIETER_WIRD_GEWAEHLT,
  HTTP_BAD_REQUEST,
  HTTP_FORBIDDEN,
  HTTP_TOO_MANY,
  MIN_S,
  ZIEL,
  aufbau,
  mitServer,
  neueAnrufe,
  nurErlaubteWerdenGewaehlt,
  rufe,
} from "../helpers/ausgehende-sperren.js";

const KENNUNG = /^[a-z0-9_]+$/;
const NOTRUF = "112";
const GESPERRTE_SONDERNUMMER = "+4918012345678";
const ZIEL_AUSSERHALB_DER_LAENDER = "+33612345678";
const FRUEHERES_ZIEL = "+4915199990000";

const frueherAnruf = (name, to) =>
  seedCall({ id: `alt_${name}`, tenantId: `t-${name}`, status: "completed", to, startedAt: isoVor(MIN_S) });

const SPERREN_AM_EINGANG = [
  { fall: "Sondernummer auf der Sperrliste", mandant: "sonder", koerper: { to: GESPERRTE_SONDERNUMMER }, status: HTTP_FORBIDDEN, kennung: "denylist" },
  { fall: "Notruf", mandant: "notruf", koerper: { to: NOTRUF }, status: HTTP_BAD_REQUEST, kennung: "format", fehler: "invalid_e164" },
  { fall: "Land nicht freigegeben", mandant: "land", koerper: { to: ZIEL_AUSSERHALB_DER_LAENDER }, status: HTTP_FORBIDDEN, kennung: "land" },
  { fall: "Stundenlimit erreicht", mandant: "stunde", status: HTTP_TOO_MANY, kennung: "stundenlimit" },
  { fall: "Kunde ohne Profil", mandant: "ohneprofil", status: HTTP_TOO_MANY, kennung: "stundenlimit" },
  { fall: "Wiederhol-Limit je Ziel erreicht", mandant: "ziel", status: HTTP_TOO_MANY, kennung: "ziel_limit" },
  { fall: "eckige Klammern im gespeicherten Namen", mandant: "klammer", status: HTTP_BAD_REQUEST, kennung: "klammer_im_sprechtext" },
];

function saat() {
  const kunden = ["sonder", "notruf", "land", "stunde", "ohneprofil", "ziel", "erlaubt"];
  const seed = aufbau(
    [
      ...kunden.map((name) => ({ name, tenant: kontingentSaat() })),
      { name: "klammer", tenant: { ...kontingentSaat(), ownerName: "Jonas [calm] Beispiel" } },
    ],
    {
      profile: { stunde: { maxCallsPerHour: 1 } },
      calls: [frueherAnruf("stunde", FRUEHERES_ZIEL), frueherAnruf("ziel", ZIEL)],
    },
  );
  delete seed.profiles["t-ohneprofil"];
  return seed;
}

function erwarteKennung(antwort, { fall, status, kennung, fehler = kennung }, zielnummer) {
  assert.equal(antwort.status, status, `${fall}: Status wie heute (${JSON.stringify(antwort.body)})`);
  assert.equal(antwort.body.reason, kennung, `${fall}: reason wie heute`);
  assert.equal(antwort.body.error, fehler, `${fall}: error ist die Kennung der Ablehnung, kein Satz`);
  assert.match(antwort.body.error, KENNUNG, `${fall}: error besteht nur aus Kleinbuchstaben, Ziffern und _`);
  assert.ok(!antwort.body.error.includes(zielnummer), `${fall}: error nennt die Zielnummer nicht`);
}

test("POST /api/calls: Ziel- und Mengensperren nennen in error eine Kennung und in reason den Sperrgrund, ohne Zielnummer, Status bleibt, kein neuer Anruf entsteht und keiner geht an den Anbieter", async (t) => {
  await mitServer({ seed: saat(), env: { ...ANBIETER_WIRD_GEWAEHLT, ALLOWED_COUNTRY_CODES: "+43,+49", PER_TARGET_CALL_CAP: "1" } }, async (srv) => {
    for (const zeile of SPERREN_AM_EINGANG) {
      const zielnummer = zeile.koerper?.to ?? ZIEL;
      erwarteKennung(await rufe(srv, zeile.mandant, zeile.koerper), zeile, zielnummer);
      assert.deepEqual(await neueAnrufe(srv), [], `${zeile.fall}: kein neuer Call-Datensatz`);
    }
    await nurErlaubteWerdenGewaehlt(t, srv, ["erlaubt"]);
  });
});
