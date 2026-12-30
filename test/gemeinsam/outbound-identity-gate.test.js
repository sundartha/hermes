import { after, test } from "node:test";
import assert from "node:assert/strict";
import { seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { starteAbbrechendeAttrappe, vorspannSeedNummer } from "./vorspann-fahrzeug.js";
import { kontingentSaat } from "./kontingent-saat.js";

const TO = "+4915112345678";
const A = "tenant-a",
  SUB_A = "sub-a",
  NUM_A = "+4915110000001";

const activeNumber = (id, e164, tenantId) => vorspannSeedNummer({ tenantId, nummer: e164, id });

const abbrechend = await starteAbbrechendeAttrappe("ident", [BOOTSTRAP_TENANT_ID, A]);
after(() => abbrechend.close());

const PROVISIONED_PROFILE = { maxCallsPerHour: null };

function seedIdentity(ownerName) {
  return seedState({
    tenants: [
      { id: BOOTSTRAP_TENANT_ID, status: "active" },
      {
        id: A,
        status: "active",
        idpSubject: SUB_A,
        kycLevel: "card",
        ...kontingentSaat(),
        ...(ownerName ? { ownerName } : {}),
      },
    ],
    numbers: [activeNumber("num_a", NUM_A, A)],
    profiles: { [A]: PROVISIONED_PROFILE },
  });
}

const placeCall = (srv, identity) =>
  abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(identity ? { "X-Internal-Identity": identity } : {}),
    },
    body: JSON.stringify({ to: TO, objective: "Termin vereinbaren", opening_sentence: "Es geht um Folgendes: Termin vereinbaren." }),
  });

const FLAG_ON = { ...abbrechend.env, MULTI_TENANT: "true", ALLOWED_NUMBERS: TO };
const outboundCalls = async (srv) =>
  (await srv.leseSpeicher()).calls.filter((c) => c.direction === "outbound" && c.to === TO);

test("Flag an: Tenant MIT ownerName passiert das Identitaets-Gate (erreicht Originate, offline 500)", async () => {
  const srv = await starteHermesAufTestdatenbank({ env: FLAG_ON, seed: seedIdentity("Alice Anwender") });
  try {
    const res = await placeCall(srv, SUB_A);
    assert.equal(
      res.status,
      500,
      "registrierter Name passiert Identitaet+KYC+Gates+Budget -> scheitert erst am Offline-Originate",
    );
    const call = (await outboundCalls(srv)).find((c) => c.tenantId === A);
    assert.ok(call, "Call mit tenantId=A erzeugt (Identitaets-Gate passiert)");
    assert.equal(call.from, NUM_A, "unter eigener Nummer");
  } finally {
    await srv.stop();
  }
});

test("Flag an: Tenant OHNE ownerName -> 403 keine_identitaet, KEIN Call (fail-closed)", async () => {
  const srv = await starteHermesAufTestdatenbank({ env: FLAG_ON, seed: seedIdentity(null) });
  try {
    const res = await placeCall(srv, SUB_A);
    assert.equal(res.status, 403, "kein registrierter Auftraggeber-Name -> Reject");
    assert.equal((await res.json()).error, "keine_identitaet", "error ist die Kennung des Sperrgrunds keine_identitaet");
    assert.equal((await outboundCalls(srv)).length, 0, "Reject VOR createCall -> kein Call");
  } finally {
    await srv.stop();
  }
});
