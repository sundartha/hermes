import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";

import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { seedState, EL_OUTBOUND_BOOT_ENV } from "../helpers.js";
import { elVon, setzeVorAuflegenHaken } from "./el-bein-attrappe.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";
import { beinLegtAuf, vorspannMandantenUmgebung } from "../gemeinsam/vorspann-fahrzeug.js";
import { initInhaltAufTestdatenbank } from "./init-inhalt-testdatenbank.js";

const HTTP_OK = 200;
const WARTERUNDEN_MS = 2_500;
const ZEITGRENZE_MS = 120_000;
const AUFTRAG = "Tisch fuer zwei reservieren (EL-Freigabe)";
const EL_PLAETZE_NUTZBAR = 4;
const KUNDEN = EL_PLAETZE_NUTZBAR + 1;
const EL_ENV = Object.freeze({
  ...EL_OUTBOUND_BOOT_ENV,
  ELEVENLABS_AGENT_ID: "agent_elf",
  ELEVENLABS_API_KEY: "el-elf-schluessel",
  ELEVENLABS_RESULT_POLL_MS: "60000",
});

const kundeVon = (index) => `t_elf_${index}`;
const zielVon = (nummer) => `+1202555${String(6000 + nummer).padStart(4, "0")}`;

const LAUFENDER_ANRUF_MS = (9 * 60 + 5) * 1000;

function laufenderAnruf(kunde) {
  const beginn = new Date(Date.now() - LAUFENDER_ANRUF_MS).toISOString();
  return {
    id: "call_elf_laufend",
    direction: "outbound",
    status: "active",
    tenantId: kunde,
    from: "+12025553000",
    to: "+4915112340002",
    goal: "Laufender Anruf (EL-Freigabe)",
    startedAt: beginn,
    answeredAt: beginn,
    maxDurationS: 1800,
  };
}

function seedKunden(verbrauchtJeKunde = {}) {
  const indizes = Array.from({ length: KUNDEN }, (_, index) => index);
  const seed = seedState({
    calls: Object.keys(verbrauchtJeKunde).map((index) => laufenderAnruf(kundeVon(index))),
    tenants: indizes.map((index) => ({
      id: kundeVon(index),
      status: "active",
      kycLevel: "card",
      ownerName: "Eve Example",
      country: "US",
      ...kontingentSaat(),
    })),
    numbers: indizes.map((index) => ({
      id: `num_elf_${index}`,
      e164: `+1202555${String(3000 + index).padStart(4, "0")}`,
      tenantId: kundeVon(index),
      provider: "telnyx",
      status: "active",
      providerNumberId: null,
      providerAgentPhoneNumberId: `phnum_elf_${index}`,
    })),
    profiles: Object.fromEntries(indizes.map((index) => [kundeVon(index), { maxCallsPerHour: 100 }])),
  });
  seed.usage = Object.fromEntries(Object.entries(verbrauchtJeKunde).map(([index, costCents]) => [kundeVon(index), { costCents }]));
  return seed;
}

async function rufeAn(srv, index, nummer) {
  const res = await abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Internal-Tenant": kundeVon(index) },
    body: JSON.stringify({ to: zielVon(nummer), objective: AUFTRAG, opening_sentence: satzAusAuftrag(AUFTRAG) }),
  });
  return { status: res.status, body: await res.json() };
}

async function fuelleElPlaetze(srv, { nachErstem = async () => {} } = {}) {
  for (let index = 0; index < EL_PLAETZE_NUTZBAR; index += 1) {
    assert.equal((await rufeAn(srv, index, index + 1)).status, HTTP_OK, `Anruf ${index + 1} muss angenommen werden`);
    if (index === 0) await nachErstem();
  }
}

async function assertWartet(srv, nummer) {
  const antwort = await rufeAn(srv, KUNDEN - 1, nummer);
  assert.equal(antwort.status, HTTP_OK);
  assert.equal(antwort.body.status, "dialing");
  assert.equal(antwort.body.deduplicated, false);
  const { calls } = await srv.leseSpeicher();
  const wartend = calls.find((call) => call.id === antwort.body.callId);
  assert.equal(wartend.status, "active");
  assert.equal(wartend.callControlId, null, "bei belegten Plaetzen wird nicht gewaehlt");
  return antwort.body.callId;
}

async function aufDemElWeg(t, { env = {}, seed }, lauf) {
  const kunden = Array.from({ length: KUNDEN }, (_, index) => kundeVon(index));
  const srv = await starteHermesAufTestdatenbank({ env: { ...EL_ENV, ...vorspannMandantenUmgebung(kunden), ...env }, seed });
  const auflegen = new EventEmitter();
  setzeVorAuflegenHaken(async () => auflegen.emit("aenderung", "auflegen"));
  t.after(() => setzeVorAuflegenHaken(async () => {}));
  const anbieter = {
    auflegen,
    beendetGespraech: (callId) => {
      assert.ok(callId, "ohne Anruf-ID laesst sich das Beenden keinem Anruf zuordnen");
      return srv.vorspannAttrappe.anfragen.some((a) => a.methode === "POST" && a.pfad === `/v2/calls/${elVon(callId)}/actions/hangup`);
    },
  };
  try {
    return await lauf({ srv, anbieter });
  } finally {
    await srv.stop();
  }
}

test("S17: cancel_call bei einem ElevenLabs-Anruf mit laufendem Gespraech gibt den Platz frei, sobald Telnyx das Ende beider Leitungen gemeldet hat, nicht schon mit dem angenommenen Auflegebefehl", { timeout: ZEITGRENZE_MS }, async (t) => {
  await aufDemElWeg(t, { env: { ELEVENLABS_RESULT_POLL_MS: "100" }, seed: seedKunden() }, async ({ srv }) => {
    await fuelleElPlaetze(srv);
    const wartendeId = await assertWartet(srv, 900);
    const { calls } = await srv.leseSpeicher();
    const erster = calls.find((call) => call.tenantId === kundeVon(0));
    await initInhaltAufTestdatenbank(srv, { callId: erster.id, agentId: EL_ENV.ELEVENLABS_AGENT_ID });
    const abbruch = await abrufMitFrist(`${srv.localUrl}/api/calls/${erster.id}/cancel`, {
      method: "POST",
      headers: { "X-Internal-Tenant": erster.tenantId },
    });
    assert.equal(abbruch.status, HTTP_OK);
    const antwort = await abbruch.json();
    assert.equal(antwort.status, "cancelled");
    assert.equal("line_hangup_confirmed" in antwort, false);
    await srv.warteBis(t, async () => {
      const { calls } = await srv.leseSpeicher();
      return calls.find((call) => call.id === erster.id).status === "cancelled";
    });
    await new Promise((weiter) => AbortSignal.timeout(WARTERUNDEN_MS).addEventListener("abort", weiter, { once: true }));
    const vorDemEnde = (await srv.leseSpeicher()).calls.find((call) => call.id === wartendeId);
    assert.equal(vorDemEnde.callControlId, null, "Telnyx hat das Auflegen nur angenommen: die Leitungen bestehen noch, der Wartende wird nicht gewaehlt");
    await beinLegtAuf(srv, erster.id);
    await beinLegtAuf(srv, erster.id, { vomElBein: true });
    const gewaehlt = await srv.warteBis(t, async () => {
      const stand = await srv.leseSpeicher();
      return Boolean(stand.calls.find((call) => call.id === wartendeId).callControlId) && stand;
    });
    assert.equal(gewaehlt.calls.find((call) => call.id === wartendeId).status, "active");
  });
});
