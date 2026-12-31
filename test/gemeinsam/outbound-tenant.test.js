import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { kontingentSaat } from "./kontingent-saat.js";
import { starteAbbrechendeAttrappe, vorspannSeedNummer } from "./vorspann-fahrzeug.js";

const TO = "+4915112345678";
const GRENZE = { timeout: 120_000 };
const abbrechend = await starteAbbrechendeAttrappe("tenant", [BOOTSTRAP_TENANT_ID, "tenant-a", "tenant-b", "tenant-c"]);

const A = "tenant-a",
  SUB_A = "sub-a",
  NUM_A = "+4915110000001";
const B = "tenant-b",
  SUB_B = "sub-b",
  NUM_B = "+4915110000002";
const C = "tenant-c",
  SUB_C = "sub-c",
  NUM_C = "+4915110000003";

const nummer = (id, e164, tenantId) => vorspannSeedNummer({ tenantId, nummer: e164, id });

const PROFIL = { maxCallsPerHour: null };

const SAAT = seedState({
  tenants: [
    { id: BOOTSTRAP_TENANT_ID, status: "active" },
    { id: A, status: "active", idpSubject: SUB_A, ownerName: "Alice", kycLevel: "card", ...kontingentSaat() },
    { id: B, status: "active", idpSubject: SUB_B, ownerName: "Bob", kycLevel: "card", ...kontingentSaat() },
    { id: C, status: "active", idpSubject: SUB_C, ownerName: "Carol", kycLevel: "card", ...kontingentSaat() },
  ],
  numbers: [nummer("num_a", NUM_A, A), nummer("num_b", NUM_B, B), { ...nummer("num_c", NUM_C, C), status: "suspended" }],
  profiles: { [A]: PROFIL, [B]: PROFIL, [C]: PROFIL },
});

let srv;

before(async () => {
  srv = await starteHermesAufTestdatenbank({ env: abbrechend.env, seed: SAAT });
}, GRENZE);

after(async () => {
  await srv?.stop();
  await abbrechend.close();
}, GRENZE);

function rufeAn(identitaet) {
  return abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Internal-Identity": identitaet },
    body: JSON.stringify({ to: TO, objective: "Termin vereinbaren", opening_sentence: "Es geht um Folgendes: Termin vereinbaren." }),
  });
}

async function absenderDerAnrufe(mandant) {
  const { calls } = await srv.leseSpeicher();
  return calls.filter(({ tenantId }) => tenantId === mandant).map(({ from }) => from);
}

for (const { kunde, sub, mandant, eigeneNummer } of [
  { kunde: "Alice", sub: SUB_A, mandant: A, eigeneNummer: NUM_A },
  { kunde: "Bob", sub: SUB_B, mandant: B, eigeneNummer: NUM_B },
]) {
  test(`${kunde} ruft mit der eigenen Nummer an, nie mit der des Betreibers oder eines anderen Kunden`, GRENZE, async () => {
    const res = await rufeAn(sub);
    assert.equal(res.status, 500, "die Sperren lassen den Anruf durch, erst der nachgestellte Anbieter bricht ab");
    assert.deepEqual(await absenderDerAnrufe(mandant), [eigeneNummer]);
  });
}

test("Hat ein Kunde nur eine stillgelegte Nummer, wird sein Anruf mit 403 abgelehnt und nicht angelegt", GRENZE, async () => {
  const res = await rufeAn(SUB_C);
  assert.equal(res.status, 403);
  assert.match((await res.json()).error, /Nummer/i);
  assert.deepEqual(await absenderDerAnrufe(C), []);
});
