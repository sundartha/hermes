import assert from "node:assert/strict";
import { test } from "node:test";
import { seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank, starteHermesAufTestdatenbankBisAbbruch } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const FREMDER_MANDANT = "t_fremd_start";
const FREMDE_NUMMER = "+4930555123456";

function bestandMitFremderNummer(status) {
  return seedState({
    tenants: [{ id: FREMDER_MANDANT, status: "active", firstName: "Fremd", ownerName: "Fremd Start" }],
    numbers: [
      {
        id: "num_fremd_start",
        e164: FREMDE_NUMMER,
        tenantId: FREMDER_MANDANT,
        provider: "telnyx",
        status,
        providerNumberId: "ext_fremd_start",
        providerAgentPhoneNumberId: "phnum_fremd_start",
      },
    ],
  });
}

test("Start: steht in der Datenbank nur fuer einen anderen Mandanten als den Betreiber eine aktive Nummer, laeuft Hermes und antwortet", async () => {
  const srv = await starteHermesAufTestdatenbank({ seed: bestandMitFremderNummer("active"), ownerNumber: null });
  try {
    assert.equal((await abrufMitFrist(`${srv.localUrl}/healthz`)).status, 200);
    assert.doesNotMatch(srv.stdout, /Keine aktive Nummer im Store/, "eine aktive Nummer irgendeines Mandanten reicht fuer den Start");
  } finally {
    await srv.stop();
  }
});

test("Start: steht in der Datenbank keine aktive Nummer, nur eine freigegebene, endet Hermes mit Code 1 und lauscht nicht", async () => {
  const { code, output } = await starteHermesAufTestdatenbankBisAbbruch({
    seed: bestandMitFremderNummer("released"),
    ownerNumber: null,
  });
  assert.equal(code, 1, `erwartet exit 1, Output:\n${output}`);
  assert.match(output, /^\[boot\] Keine aktive Nummer im Store/m);
  assert.doesNotMatch(output, /Gateway laeuft/, "der Port darf nicht geoeffnet sein");
});
