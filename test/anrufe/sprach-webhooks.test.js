import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { seedState, seedCall } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const HTTP_OK = 200;
const HTTP_NICHT_ERREICHBAR = 503;
const GRENZE = { timeout: 120_000 };
const ENDET_NICHT_WAEHREND_DES_TESTS_S = 3600;

const ABSENDER = "+15005550006";
const ANGERUFENER = "+4915112345678";
const ANSAGE_ABSENDER = "+15005550117";
const ANSAGE_ANGERUFENER = "+4915112340117";

const laufenderAnruf = (id, angaben = { provider: "telnyx" }) =>
  seedCall({ id, from: ABSENDER, to: ANGERUFENER, status: "active", maxDurationS: ENDET_NICHT_WAEHREND_DES_TESTS_S, ...angaben });

const LAEUFT_WEITER = ["answered", "in-progress", "ringing"];
const BEENDET = [
  {
    fall: "completed nach normalem Auflegen, auch mit SIP 486,",
    callId: "st_completed",
    meldung: { CallStatus: "completed", CallDuration: "45", HangupCause: "normal_clearing", HangupSource: "callee", SipHangupCause: "486" },
    ende: { status: "completed", failureReason: null },
  },
  {
    fall: "no-answer mit SIP 487",
    callId: "st_no_answer",
    meldung: { CallStatus: "no-answer", SipHangupCause: "487" },
    ende: { status: "failed", failureReason: "no-answer" },
  },
  {
    fall: "failed mit SIP 603",
    callId: "st_failed",
    meldung: { CallStatus: "failed", SipHangupCause: "603" },
    ende: { status: "failed", failureReason: "unreachable:invite-603" },
  },
];

let srv;

before(async () => {
  srv = await starteHermesAufTestdatenbank({
    seed: seedState({
      calls: [
        ...LAEUFT_WEITER.map((status) => laufenderAnruf(`st_${status}`)),
        ...BEENDET.map(({ callId }) => laufenderAnruf(callId)),
        laufenderAnruf("st_ohne_anbieter", {}),
        laufenderAnruf("st_persoenliches"),
        laufenderAnruf("st_altanbieter", { provider: "altanbieter" }),
        laufenderAnruf("st_nach_altanbieter"),
        laufenderAnruf("st_ansage_gescheitert", { provider: "telnyx", from: ANSAGE_ABSENDER, to: ANSAGE_ANGERUFENER }),
      ],
    }),
  });
}, GRENZE);

after(() => srv?.stop());

async function melde(callId, felder) {
  const { status } = await abrufMitFrist(`${srv.localUrl}/voice/status?callId=${callId}`, { method: "POST", body: new URLSearchParams(felder) });
  await srv.hintergrund.abwarten();
  return status;
}

const anruf = async (callId) => (await srv.leseSpeicher()).calls.find(({ id }) => id === callId);

for (const { fall, callId, meldung, ende } of BEENDET)
  test(`Meldet Telnyx ${fall} endet der Anruf als ${ende.status} mit dem Fehlergrund ${ende.failureReason ?? "keiner"}`, GRENZE, async () => {
    assert.equal(await melde(callId, meldung), HTTP_OK);
    const { status, failureReason, endedAt } = await anruf(callId);
    assert.deepEqual({ status, failureReason: failureReason ?? null }, ende);
    assert.ok(endedAt, "das Ende des Anrufs ist gespeichert");
  });

for (const meldung of LAEUFT_WEITER)
  test(`Meldet Telnyx ${meldung}, laeuft der Anruf weiter, und die Zeit zaehlt noch nicht als Gespraech`, GRENZE, async () => {
    assert.equal(await melde(`st_${meldung}`, { CallStatus: meldung, CallDuration: "12" }), HTTP_OK);
    const { status, answeredAt, endedAt } = await anruf(`st_${meldung}`);
    assert.deepEqual({ status, answeredAt, endedAt }, { status: "active", answeredAt: null, endedAt: null });
  });

test("Ist zu einem Anruf kein Anbieter gespeichert, gilt die Meldung von Telnyx trotzdem, und der Anruf endet", GRENZE, async () => {
  assert.equal(await melde("st_ohne_anbieter", { CallStatus: "completed" }), HTTP_OK);
  assert.equal((await anruf("st_ohne_anbieter")).status, "completed");
});

test("Kennt Hermes den gemeldeten Anruf nicht, bekommt Telnyx 200 und wiederholt die Meldung nicht", GRENZE, async () => {
  assert.equal(await melde("st_unbekannt", { CallStatus: "completed", CallDuration: "99" }), HTTP_OK);
});

test("Gehoert ein Anruf zu einem Anbieter, den Hermes nicht mehr kennt, bekommt die Meldung 503, der Anruf bleibt unveraendert, und der naechste Anruf endet normal", GRENZE, async () => {
  assert.equal(await melde("st_altanbieter", { CallStatus: "completed", CallDuration: "45" }), HTTP_NICHT_ERREICHBAR);
  const { status, endedAt, answeredAt } = await anruf("st_altanbieter");
  assert.deepEqual({ status, endedAt, answeredAt }, { status: "active", endedAt: null, answeredAt: null });

  assert.equal(await melde("st_nach_altanbieter", { CallStatus: "completed", CallDuration: "5" }), HTTP_OK);
  assert.equal((await anruf("st_nach_altanbieter")).status, "completed");
});

test("Schickt Telnyx beim Auflegen eine Rufnummer oder einen Namen mit, steht beides nicht im Protokoll, ebenso wenig die Nummern des Anrufs", GRENZE, async () => {
  const meldung = { CallStatus: "failed", HangupCause: `+491511234 ${"x".repeat(60)}`, HangupSource: "Erika Mustermann", SipHangupCause: "603" };
  assert.equal(await melde("st_persoenliches", meldung), HTTP_OK);
  assert.ok((await anruf("st_persoenliches")).endedAt, "Vorbedingung: Hermes hat die Meldung verarbeitet");
  for (const persoenlich of ["491511234", "Erika Mustermann", ABSENDER, ANGERUFENER])
    assert.ok(!srv.stdout.includes(persoenlich), `das Protokoll des Servers enthaelt ${persoenlich}`);
});

test("Kann Telnyx eine Ansage nicht sprechen, laeuft der Anruf weiter, und die Nummern des Anrufs stehen nicht im Protokoll", GRENZE, async (t) => {
  const antwort = await abrufMitFrist(`${srv.localUrl}/voice/status?callId=st_ansage_gescheitert`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ data: { event_type: "call.speak.failed", payload: { status: "failed" } } }),
  });
  await srv.hintergrund.abwarten();
  assert.equal(antwort.status, HTTP_OK);
  const { status, answeredAt, endedAt } = await anruf("st_ansage_gescheitert");
  assert.deepEqual({ status, answeredAt, endedAt }, { status: "active", answeredAt: null, endedAt: null });
  await srv.warteBis(t, () => srv.stdout.includes("st_ansage_gescheitert"));
  for (const nummer of [ANSAGE_ABSENDER, ANSAGE_ANGERUFENER])
    assert.ok(!srv.stdout.includes(nummer), `das Protokoll des Servers enthaelt ${nummer}`);
});
