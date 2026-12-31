import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { abhebenBisElGewaehlt, angerufenerHebtAb, beinLegtAuf, meldeEreignis, vorspannMandanten } from "../gemeinsam/vorspann-fahrzeug.js";
import { seedState } from "../helpers.js";
import { uhrAnhalten, uhrVorstellen } from "../helpers/test-uhr.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { calleeVon, elVon, legeAnruf, neueAnrufNummer } from "./el-bein-attrappe.js";

const GRENZE = { timeout: 120_000 };
const WIEDERGABE_FRIST_MS = 1_500;
const GRUND = "vorspann_nicht_abgespielt";
const STATUS_LAENGE_MAX = 48;
const OFFENE_WIEDERGABEFRIST = "SELECT 1 FROM anruf_frist WHERE call_id = $1 AND art = 'wiedergabe'";

const GEMELDETE_ENDEN = [
  { name: "mit Status failed", status: "failed", ursache: "status_failed" },
  { name: "ohne Status", status: undefined, ursache: "status_null" },
  { name: "mit erlaubten Sonderzeichen im Status", status: "a.b:c-d_E9", ursache: "status_a.b:c-d_E9" },
  { name: "mit unerlaubten Zeichen im Status", status: "x y/z!", ursache: "status_x_y_z_" },
  { name: "mit überlangem Status", status: "a".repeat(STATUS_LAENGE_MAX + 12), ursache: `status_${"a".repeat(STATUS_LAENGE_MAX)}` },
];
const WEITERE_ANRUFE = 4;

describe("Der Angerufene hört die Ansage mit dem KI-Hinweis nicht: Hermes legt auf und nennt den Grund", () => {
  const mandanten = vorspannMandanten({ kennung: "nicht_abgespielt", anzahl: GEMELDETE_ENDEN.length + WEITERE_ANRUFE, angaben: { ownerName: "Jonas Beispiel" } });
  let srv;
  let nummer = 0;

  before(async () => {
    srv = await starteHermesAufTestdatenbank({
      env: { ELEVENLABS_OUTBOUND_ENABLED: "true", VORSPANN_WIEDERGABE_FRIST_MS: String(WIEDERGABE_FRIST_MS), FRISTEN_TAKT_MS: "200", ...mandanten.env },
      seed: seedState(mandanten.saat),
    });
    await uhrAnhalten(srv);
  }, GRENZE);

  after(() => srv?.stop(), GRENZE);

  const warteAuf = (t, bedingung) => srv.warteBis(t, bedingung, [srv.vorspannAttrappe.ereignisse]);
  const aktionen = (bein, aktion) => {
    const { pfade } = srv.vorspannAttrappe;
    return pfade.filter((pfad) => pfad === `/v2/calls/${bein}/actions/${aktion}`).length;
  };
  const aufgelegt = (callId) => [calleeVon(callId), elVon(callId)].map((bein) => aktionen(bein, "hangup") >= 1);
  const gespeicherterAnruf = async (callId) => (await srv.leseSpeicher()).calls.find(({ id }) => id === callId);
  const neuerAnruf = () => legeAnruf(srv, neueAnrufNummer((nummer += 1)), mandanten.naechster());
  const rueckfaelle = (callId) => srv.stdout.split("\n").filter((zeile) => zeile.includes("[el-vorspann] rueckfall ") && zeile.includes(`call=${callId} `));

  async function anrufInDerAnsage(t) {
    const callId = await neuerAnruf();
    await abhebenBisElGewaehlt(srv, callId, t.signal);
    await warteAuf(t, () => aktionen(calleeVon(callId), "playback_start") === 1);
    return callId;
  }

  async function bisHermesAuflegt(t, callId) {
    await warteAuf(t, () => aufgelegt(callId).every(Boolean));
    await warteAuf(t, async () => Boolean((await gespeicherterAnruf(callId)).failureReason));
  }

  async function pruefeGescheitert(t, callId, ursache) {
    await beinLegtAuf(srv, callId);
    await beinLegtAuf(srv, callId, { vomElBein: true });
    await warteAuf(t, async () => (await gespeicherterAnruf(callId)).status !== "active");
    const { status, failureReason } = await gespeicherterAnruf(callId);
    assert.equal(status, "failed");
    assert.equal(failureReason, GRUND);
    assert.equal(aktionen(calleeVon(callId), "bridge"), 0, "ohne gehörten KI-Hinweis wird niemand verbunden");
    const zeilen = rueckfaelle(callId);
    assert.equal(zeilen.length, 1, `genau eine Ursache im Log: ${zeilen.join("\n")}`);
    assert.ok(`${zeilen[0]} `.includes(`grund=${GRUND} call=${callId} ursache=${ursache} `), zeilen[0]);
  }

  it("der Anbieter lehnt die Wiedergabe ab: beide Leitungen aufgelegt, Anruf gescheitert", GRENZE, async (t) => {
    const callId = await neuerAnruf();
    srv.vorspannAttrappe.lehneWiedergabeAb(callId);
    await angerufenerHebtAb(srv, callId, t.signal);
    await bisHermesAuflegt(t, callId);
    await pruefeGescheitert(t, callId, "start_abgelehnt");
  });

  it("der Anbieter meldet kein Ende der Ansage: 1 ms vor der Frist läuft der Anruf noch, mit Ablauf wird aufgelegt", GRENZE, async (t) => {
    const eineMillisekundeFrueher = await anrufInDerAnsage(t);
    await uhrVorstellen(srv, 1);
    const callId = await anrufInDerAnsage(t);

    await uhrVorstellen(srv, WIEDERGABE_FRIST_MS - 1);
    await bisHermesAuflegt(t, eineMillisekundeFrueher);
    assert.deepEqual(aufgelegt(callId), [false, false], "1 ms vor Ablauf ist noch keine Leitung aufgelegt");
    const { status, failureReason } = await gespeicherterAnruf(callId);
    assert.equal(status, "active");
    assert.equal(failureReason ?? null, null);

    await uhrVorstellen(srv, 1);
    await bisHermesAuflegt(t, callId);
    await pruefeGescheitert(t, callId, "kein_ende_ereignis");
  });

  for (const { name, status, ursache } of GEMELDETE_ENDEN)
    it(`der Anbieter meldet das Ende der Ansage ${name}, ElevenLabs hat schon abgehoben: niemand wird verbunden, sofort aufgelegt, die Frist meldet keine zweite Ursache`, GRENZE, async (t) => {
      const callId = await anrufInDerAnsage(t);
      await meldeEreignis(srv, callId, { typ: "call.answered", bein: elVon(callId) });
      await srv.hintergrund.abwarten();
      await meldeEreignis(srv, callId, { typ: "call.playback.ended", bein: calleeVon(callId), status });
      await warteAuf(t, () => aufgelegt(callId).every(Boolean) || aktionen(calleeVon(callId), "bridge") > 0);
      assert.equal(aktionen(calleeVon(callId), "bridge"), 0, "ohne gehörten KI-Hinweis wird niemand verbunden");
      await bisHermesAuflegt(t, callId);

      await uhrVorstellen(srv, WIEDERGABE_FRIST_MS);
      await warteAuf(t, async () => (await srv.sql(OFFENE_WIEDERGABEFRIST, [callId])).rows.length === 0);
      await pruefeGescheitert(t, callId, ursache);
    });

  it("legt ElevenLabs vor der Verbindung auf, behauptet das Log keine Ursache bei der Ansage", GRENZE, async (t) => {
    const callId = await anrufInDerAnsage(t);
    await beinLegtAuf(srv, callId, { vomElBein: true });
    await warteAuf(t, () => rueckfaelle(callId).length === 1);
    const [zeile] = rueckfaelle(callId);
    assert.ok(zeile.includes("grund=el_nicht_angenommen "), zeile);
    assert.ok(!zeile.includes("ursache="), zeile);
  });
});
