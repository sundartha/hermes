import assert from "node:assert/strict";
import { test } from "node:test";

import { seedCall, seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const HTTP_NOT_FOUND = 404;
const KENNUNG = /^[a-z0-9_]+$/;
const UNBEKANNT = "call_gibt_es_nicht";
const FREMD = "call_fremd";
const EIGEN_OHNE_RUECKFRAGE = "call_eigen";
const MANDANTEN = [
  { id: BOOTSTRAP_TENANT_ID, status: "active", ownerName: "Jonas" },
  { id: "fremder-mandant", status: "active", ownerName: "Fremder" },
];

const ROUTEN = [
  { route: "GET /api/calls/:id", methode: "GET", pfad: (id) => `/api/calls/${id}` },
  { route: "GET /api/calls/:id/consult", methode: "GET", pfad: (id) => `/api/calls/${id}/consult` },
  {
    route: "POST /api/calls/:id/consult/answer",
    methode: "POST",
    pfad: (id) => `/api/calls/${id}/consult/answer`,
    koerper: { event_id: "c0", answers: ["a"] },
  },
  { route: "POST /api/calls/:id/cancel", methode: "POST", pfad: (id) => `/api/calls/${id}/cancel` },
];

const FAELLE = ROUTEN.flatMap((r) => [
  { ...r, ausloeser: "unbekannter Anruf", id: UNBEKANNT, status: HTTP_NOT_FOUND, kennung: "not_found" },
  { ...r, ausloeser: "Anruf eines fremden Mandanten", id: FREMD, status: HTTP_NOT_FOUND, kennung: "not_found" },
]);

const rufe = (srv, fall, id) =>
  abrufMitFrist(`${srv.localUrl}${fall.pfad(id)}`, {
    method: fall.methode,
    headers: { "Content-Type": "application/json" },
    body: fall.koerper === undefined ? undefined : JSON.stringify(fall.koerper),
  });

async function mitServer(env, profiles, run) {
  const srv = await starteHermesAufTestdatenbank({
    env: { FAKE_ORIGINATE: "true", ...env },
    seed: seedState({
      calls: [
        seedCall({ id: FREMD, status: "active", tenantId: "fremder-mandant" }),
        seedCall({ id: EIGEN_OHNE_RUECKFRAGE, status: "completed" }),
      ],
      tenants: MANDANTEN,
      profiles,
    }),
  });
  try {
    await run(srv);
  } finally {
    await srv.stop();
  }
}

test("unbekannter-anruf-not-found: unbekannter oder fremder Anruf liefert an jeder Anruf-Route 404 mit der Kennung not_found", async () => {
  await mitServer(
    { CONSULT_ENABLED: "true", ASSISTANT_CONTEXT_ENABLED: "true" },
    { [BOOTSTRAP_TENANT_ID]: { allowConsult: true } },
    async (srv) => {
      for (const fall of FAELLE) {
        const beschreibung = `${fall.route} – ${fall.ausloeser}`;
        const res = await rufe(srv, fall, fall.id);
        assert.equal(res.status, fall.status, beschreibung);
        const koerper = await res.json();
        assert.match(koerper.error, KENNUNG, `${beschreibung}: error ist eine Kennung, kein Satz`);
        assert.deepEqual(koerper, { error: fall.kennung }, `${beschreibung}: erwartet { error: "${fall.kennung}" }`);
      }
    },
  );
});

test("unbekannter-anruf-not-found: Rueckfrage-Abfrage ohne Freigabe fuer den Mandanten liefert 404 mit der Kennung not_found", async () => {
  await mitServer({}, { [BOOTSTRAP_TENANT_ID]: { allowConsult: false } }, async (srv) => {
    const res = await abrufMitFrist(`${srv.localUrl}/api/calls/${EIGEN_OHNE_RUECKFRAGE}/consult`);
    assert.equal(res.status, HTTP_NOT_FOUND);
    assert.deepEqual(await res.json(), { error: "not_found" }, "ohne Rueckfrage-Freigabe erwartet { error: \"not_found\" }");
  });
});
