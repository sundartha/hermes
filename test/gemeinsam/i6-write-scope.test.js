import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { seedState, seedCall } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const GRENZE = { timeout: 120_000 };
const TENANT_B = "B";
const SUB_B = "sub-b";
const SUB_UNKNOWN = "sub-unbekannt";

const postJson = (url, body, headers = {}) =>
  abrufMitFrist(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
const getJson = (url, headers = {}) => abrufMitFrist(url, { headers });
const asTenant = (sub) => ({ "X-Internal-Identity": sub });
const tenantB = () => ({ id: TENANT_B, status: "active", idpSubject: SUB_B });

const KUNDE_ABBRUCH = "t_abbruch";
const SUB_ABBRUCH = "sub-abbruch";

let srv;

before(async () => {
  srv = await starteHermesAufTestdatenbank({
    env: { MULTI_TENANT: "true" },
    seed: seedState({
      tenants: [tenantB(), { id: KUNDE_ABBRUCH, status: "active", idpSubject: SUB_ABBRUCH }],
      calls: [
        seedCall({
          id: "call_owner",
          tenantId: BOOTSTRAP_TENANT_ID,
          streamToken: "owner-geheim",
          summary: "Owner-Sum",
        }),
        seedCall({ id: "call_b", tenantId: TENANT_B, streamToken: "b-geheim", summary: "B-Sum" }),
        seedCall({ id: "call_abbruch_betreiber", tenantId: BOOTSTRAP_TENANT_ID, status: "active" }),
        seedCall({ id: "call_abbruch_kunde", tenantId: KUNDE_ABBRUCH, status: "active" }),
      ],
    }),
  });
}, GRENZE);

after(() => srv?.stop());

const gespeicherterAnruf = async (id) => (await srv.leseSpeicher()).calls.find((call) => call.id === id);

for (const { wer, anruf, kopf } of [
  { wer: "Der Betreiber", anruf: "call_abbruch_betreiber", kopf: {} },
  { wer: "Ein Kunde", anruf: "call_abbruch_kunde", kopf: asTenant(SUB_ABBRUCH) },
]) {
  test(`${wer} bricht seinen eigenen laufenden Anruf ab: 200, und der Anruf ist beendet`, GRENZE, async () => {
    const res = await postJson(`${srv.localUrl}/api/calls/${anruf}/cancel`, {}, kopf);
    assert.equal(res.status, 200);
    assert.equal((await res.json()).status, "cancelled");
    const gespeichert = await gespeicherterAnruf(anruf);
    assert.equal(gespeichert.status, "cancelled");
    assert.ok(gespeichert.endedAt, "das Ende des Anrufs ist gespeichert");
  });
}

test("B exportiert NUR B's Call, ohne streamToken", GRENZE, async () => {
  const res = await getJson(`${srv.localUrl}/api/tenant-data/export`, asTenant(SUB_B));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.tenantId, TENANT_B);
  assert.equal(body.calls.length, 1, "nur B's Call");
  assert.equal(body.calls[0].id, "call_b");
  assert.equal("streamToken" in body.calls[0], false, "streamToken NIE geleakt (publicCall)");
  assert.equal(body.calls[0].summary, "B-Sum");
});

test("unbekannte Identitaet -> 403", GRENZE, async () => {
  assert.equal(
    (await getJson(`${srv.localUrl}/api/tenant-data/export`, asTenant(SUB_UNKNOWN))).status,
    403,
  );
});
