import assert from "node:assert/strict";
import { test } from "node:test";

import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";
import {
  ANBIETER_WIRD_GEWAEHLT,
  HTTP_FORBIDDEN,
  aufbau,
  gewaehlteAbsender,
  mitServer,
  neueAnrufe,
  nurErlaubteWerdenGewaehlt,
  rufe,
} from "../helpers/ausgehende-sperren.js";

const KENNUNG = /^[a-z0-9_]+$/;
const KOPIE_SETZEN_SQL = "UPDATE tenant SET abo_zustand = $2 WHERE id = $1";

const SPERREN_AM_EINGANG = [
  { fall: "KYC-Stufe zu niedrig", mandant: "otp", tenant: { kycLevel: "otp" }, status: HTTP_FORBIDDEN, kennung: "kyc" },
  { fall: "Abo gesperrt", mandant: "gesperrt", tenant: { status: "suspended" }, status: HTTP_FORBIDDEN, kennung: "abo" },
  { fall: "Zahlung offen", mandant: "offen", kopie: "zahlung_offen", status: HTTP_FORBIDDEN, kennung: "abo" },
  { fall: "kein Auftraggeber-Name", mandant: "ohnename", tenant: { ownerName: "" }, status: HTTP_FORBIDDEN, kennung: "keine_identitaet" },
  { fall: "keine aktive Absendernummer", mandant: "ohnenummer", nr: null, status: HTTP_FORBIDDEN, kennung: "keine_tenant_nummer" },
  { fall: "Absendernummer nicht im Zielland", mandant: "fremd", nr: "+436601234567", tenant: { country: "DE" }, status: HTTP_FORBIDDEN, kennung: "herkunft" },
  { fall: "unbekannte Identitaet", mandant: "unbekannt", ohneSaat: true, status: HTTP_FORBIDDEN, kennung: "tenant_unbekannt" },
];

function erwarteKennung(antwort, { fall, status, kennung }) {
  assert.equal(antwort.status, status, `${fall}: Status wie heute (${JSON.stringify(antwort.body)})`);
  assert.equal(antwort.body.reason, kennung, `${fall}: reason wie heute`);
  assert.equal(antwort.body.error, kennung, `${fall}: error ist die Kennung des Sperrgrunds, kein Satz`);
  assert.match(antwort.body.error, KENNUNG, `${fall}: error besteht nur aus Kleinbuchstaben, Ziffern und _`);
}

test("POST /api/calls: Kontosperren nennen in error den Sperrgrund aus reason, Status bleibt, kein Anruf entsteht und keiner geht an den Anbieter", async (t) => {
  const zeilen = SPERREN_AM_EINGANG.filter((zeile) => !zeile.ohneSaat).map(({ mandant, nr, tenant }) => ({
    name: mandant,
    ...(nr === undefined ? {} : { nr }),
    tenant: { ...kontingentSaat(), ...tenant },
  }));
  const seed = aufbau([...zeilen, { name: "erlaubt", tenant: kontingentSaat() }]);
  await mitServer({ seed, env: ANBIETER_WIRD_GEWAEHLT }, async (srv) => {
    for (const { mandant, kopie } of SPERREN_AM_EINGANG.filter((zeile) => zeile.kopie))
      await srv.sql(KOPIE_SETZEN_SQL, [`t-${mandant}`, kopie]);
    for (const zeile of SPERREN_AM_EINGANG) {
      erwarteKennung(await rufe(srv, zeile.mandant), zeile);
      assert.deepEqual(await neueAnrufe(srv), [], `${zeile.fall}: kein Call-Datensatz, bei keinem Mandanten`);
    }
    await nurErlaubteWerdenGewaehlt(t, srv, ["erlaubt"]);
  });
});

test("POST /api/calls: der Kill-Switch OUTBOUND_FROZEN nennt in error den Sperrgrund frozen, kein Anruf geht an den Anbieter", async () => {
  const seed = aufbau([{ name: "a", tenant: kontingentSaat() }]);
  await mitServer({ seed, env: { ...ANBIETER_WIRD_GEWAEHLT, OUTBOUND_FROZEN: "true" } }, async (srv) => {
    erwarteKennung(await rufe(srv, "a"), { fall: "Kill-Switch", status: HTTP_FORBIDDEN, kennung: "frozen" });
    assert.deepEqual(await neueAnrufe(srv), [], "Kill-Switch: kein Call-Datensatz");
    assert.deepEqual(gewaehlteAbsender(srv), [], "Kill-Switch: kein Anruf beim Anbieter");
  });
});
