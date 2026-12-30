import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { seedState, seedCall } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { vorspannMandantenUmgebung } from "../gemeinsam/vorspann-fahrzeug.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const HTTP_NOT_FOUND = 404;
const GRENZE = 128;
const ZEITGRENZE = { timeout: 120_000 };
const HOECHSTDAUER_S = 7200;
const MANDANT = "owner";
const ZU_LANG = "y".repeat(GRENZE + 1);

const ABBRECHEN = ["POST", (id) => `/api/calls/${id}/cancel`, undefined];
const ROUTEN = [
  ABBRECHEN,
  ["GET", (id) => `/api/calls/${id}/consult`, undefined],
  ["POST", (id) => `/api/calls/${id}/consult/answer`, { event_id: "c0", answers: ["a"] }],
];

let srv;

before(async () => {
  srv = await starteHermesAufTestdatenbank({
    env: { ...vorspannMandantenUmgebung([MANDANT]), CONSULT_ENABLED: "true", ASSISTANT_CONTEXT_ENABLED: "true", ALLOWED_COUNTRY_CODES: "+49" },
    seed: seedState({
      calls: [
        seedCall({ id: "call_pfad", status: "completed" }),
        seedCall({ id: ZU_LANG, maxDurationS: HOECHSTDAUER_S }),
        seedCall({ id: "call_ohne_kennung", twilioSid: undefined, consultPolledAtMs: 0, maxDurationS: HOECHSTDAUER_S }),
      ],
      profiles: { [MANDANT]: { allowConsult: true } },
    }),
  });
}, ZEITGRENZE);

after(() => srv?.stop(), ZEITGRENZE);

const rufe = ([methode, pfad, body], id) =>
  abrufMitFrist(`${srv.localUrl}${pfad(id)}`, {
    method: methode,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

test("Eine Anruf-Kennung ueber der Grenze wird mit 400 invalid_body abgewiesen und aendert keinen Anruf", ZEITGRENZE, async () => {
  const logVorher = srv.stdout.length;
  for (const route of ROUTEN) {
    const res = await rufe(route, ZU_LANG);
    assert.equal(res.status, HTTP_BAD_REQUEST, route[1]("x"));
    assert.deepEqual(await res.json(), { error: "invalid_body" }, route[1]("x"));
  }
  assert.doesNotMatch(srv.stdout.slice(logVorher), /ERR_HTTP_HEADERS_SENT|ZodError|\[error\]/);
  const anrufe = (await srv.leseSpeicher()).calls;
  assert.equal(anrufe.find((c) => c.id === ZU_LANG).status, "active", "der Anruf mit der zu langen Kennung laeuft weiter");
  assert.equal(anrufe.find((c) => c.id === "call_ohne_kennung").consultPolledAtMs, 0, "kein anderer Anruf gilt als abgefragt");
});

test("Eine Kennung genau an der Grenze wird angenommen und als unbekannt mit 404 beantwortet", ZEITGRENZE, async () => {
  for (const route of ROUTEN) {
    const res = await rufe(route, "x".repeat(GRENZE));
    assert.equal(res.status, HTTP_NOT_FOUND, route[1]("x"));
    assert.deepEqual(await res.json(), { error: "not_found" }, route[1]("x"));
  }
});

test("Eine gueltige Kennung erreicht ihren Anruf", ZEITGRENZE, async () => {
  const res = await rufe(ABBRECHEN, "call_pfad");
  assert.equal(res.status, HTTP_OK);
  assert.deepEqual(await res.json(), { status: "completed" });
});
