import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { seedCall, seedState } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { vorspannMandantenUmgebung } from "../gemeinsam/vorspann-fahrzeug.js";

const HTTP_OK = 200;
const HTTP_FORBIDDEN = 403;
const HTTP_NOT_FOUND = 404;
const MANDANT = "kunde";
const KOPF = { "x-internal-identity": "alice", "x-internal-tenant": MANDANT };
const RUECKFRAGE = "/api/calls/call_h1/consult";

let srv;

before(async () => {
  srv = await starteHermesAufTestdatenbank({
    env: { ...vorspannMandantenUmgebung([MANDANT]), CONSULT_ENABLED: "true", ASSISTANT_CONTEXT_ENABLED: "true" },
    seed: seedState({
      tenants: [
        { id: BOOTSTRAP_TENANT_ID, status: "active", ownerName: "Jonas" },
        { id: MANDANT, status: "active", ownerName: "Kunde" },
      ],
      calls: [seedCall({ id: "call_h1", tenantId: MANDANT, status: "completed", endedAt: "2026-07-04T10:01:00.000Z" })],
      profiles: { [MANDANT]: { allowConsult: true } },
    }),
  });
});

after(() => srv?.stop());

const holeFrage = () => abrufMitFrist(`${srv.localUrl}${RUECKFRAGE}`, { headers: KOPF });
const beantworteFrage = () =>
  abrufMitFrist(`${srv.localUrl}${RUECKFRAGE}/answer`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...KOPF },
    body: JSON.stringify({ event_id: "c0", answers: ["a"], status: "working" }),
  });

test("Hat der Kunde Rückfragen freigegeben, meldet die Abfrage zu einem beendeten Anruf dessen Ende", async () => {
  const res = await holeFrage();
  assert.equal(res.status, HTTP_OK);
  assert.equal((await res.json()).event, "done");
});

test("Ist das Profil des Kunden nicht lesbar, bleiben Rückfragen trotz Freigabe verwehrt", async (t) => {
  const stoerung = await stoereDatenbank(t, srv.sql, { tabelle: "profile", bei: "lesen" });
  const abfrage = await holeFrage();
  const antwort = await beantworteFrage();
  await stoerung.beheben();

  assert.equal(abfrage.status, HTTP_NOT_FOUND);
  assert.deepEqual(await abfrage.json(), { error: "not_found" });
  assert.equal(antwort.status, HTTP_FORBIDDEN);
  assert.deepEqual(await antwort.json(), { error: "consult_not_enabled" });
});
