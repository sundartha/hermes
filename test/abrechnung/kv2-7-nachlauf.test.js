import { test } from "node:test";
import assert from "node:assert/strict";

import {
  NACHLAUF_SKIP,
  istImPhasenschnittGelatcht,
  oeffneGelatchteElAnrufe,
} from "../../src/billing/nachlauf-phasenschnitt.ts";
import {
  makeDefaultState,
  createCall,
  recordCallCostEvidence,
  callCostEvidence,
  schliesseKostenAbgleich,
  oeffneKostenAbgleichErneut,
} from "../../src/store/state-ops.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { REIFE } from "../../src/begriffe/abrechnung.ts";
import { KOSTENPROFIL } from "../../src/billing/kostenarten.ts";
import { legeMandantAn, makePgTestStore } from "../pg-helpers.js";

function makeStore(state) {
  return {
    load: () => state,
    callCostEvidence: (callId) => callCostEvidence(state, callId),
    oeffneKostenAbgleichErneut: (callId) => oeffneKostenAbgleichErneut(state, callId),
  };
}

function seedCall(state, { costProfile, costTruedAtIso }) {
  const call = createCall(state, {
    direction: "outbound", from: "+49", to: "+49", tenantId: BOOTSTRAP_TENANT_ID, provider: "telnyx",
  });
  call.status = "completed";
  call.endedAt = new Date().toISOString();
  if (costProfile !== undefined) call.costProfile = costProfile;
  if (costTruedAtIso !== undefined) schliesseKostenAbgleich(state, call.id, { closedAt: costTruedAtIso });
  return call;
}

function seedSipBeleg(state, callId) {
  recordCallCostEvidence(state, {
    callId, traeger: "telnyx_sip", reife: REIFE.BELEGT, betragMikroCents: 40_100, waehrung: "USD", quelle: "sweep_kostenbeleg",
  });
}

const JETZT_ISO = () => new Date().toISOString();
const ZWEI_TREFFER = 2;

test("(g) Treffer: el_convai_sip, costTruedAt gesetzt, telnyx_sip-Beleg, KEINE elevenlabs_convai-Zeile -> wird wieder geoeffnet", async () => {
  const state = makeDefaultState();
  const call = seedCall(state, { costProfile: KOSTENPROFIL.EL_CONVAI_SIP, costTruedAtIso: JETZT_ISO() });
  seedSipBeleg(state, call.id);
  const store = makeStore(state);

  const { treffer, grund } = istImPhasenschnittGelatcht({ call, belege: store.callCostEvidence(call.id) });
  assert.equal(treffer, true);
  assert.equal(grund, undefined);

  const dryRun = await oeffneGelatchteElAnrufe({ store, apply: false });
  assert.equal(dryRun.treffer.length, 1);
  assert.equal(dryRun.treffer[0].id, call.id);
  assert.notEqual(call.costTruedAt, null, "Dry-Run mutiert nichts");

  const applyRun = await oeffneGelatchteElAnrufe({ store, apply: true });
  assert.equal(applyRun.treffer.length, 1);
  assert.equal(call.costTruedAt, null, "nach dem Nachlauf ist der Anruf wieder offen");
});

test("(g) zweiter Lauf auf demselben Datensatz ist ein No-Op (bereits null)", async () => {
  const state = makeDefaultState();
  const call = seedCall(state, { costProfile: KOSTENPROFIL.EL_CONVAI_SIP, costTruedAtIso: JETZT_ISO() });
  seedSipBeleg(state, call.id);
  const store = makeStore(state);

  await oeffneGelatchteElAnrufe({ store, apply: true });
  assert.equal(call.costTruedAt, null);

  const zweiterLauf = await oeffneGelatchteElAnrufe({ store, apply: true });
  assert.equal(zweiterLauf.treffer.length, 0, "kein Treffer mehr");
  assert.equal(
    zweiterLauf.skipped.find((eintrag) => eintrag.id === call.id)?.reason,
    NACHLAUF_SKIP.NICHT_GELATCHT,
  );
});

test("Gegenprobe: el_convai_sip mit costTruedAt, aber OHNE jede call_cost_evidence-Zeile, bleibt unveraendert", async () => {
  const state = makeDefaultState();
  const call = seedCall(state, { costProfile: KOSTENPROFIL.EL_CONVAI_SIP, costTruedAtIso: JETZT_ISO() });
  const store = makeStore(state);
  const gesetztCostTruedAt = call.costTruedAt;

  const { treffer, grund } = istImPhasenschnittGelatcht({ call, belege: store.callCostEvidence(call.id) });
  assert.equal(treffer, false);
  assert.equal(grund, NACHLAUF_SKIP.KEIN_SIP_BELEG);

  const report = await oeffneGelatchteElAnrufe({ store, apply: true });
  assert.equal(report.treffer.length, 0);
  assert.equal(call.costTruedAt, gesetztCostTruedAt, "unveraendert");
});

test("Gegenprobe: Dry-Run (apply=false) mutiert keinen Datensatz, auch bei mehreren Treffern", async () => {
  const state = makeDefaultState();
  const callA = seedCall(state, { costProfile: KOSTENPROFIL.EL_CONVAI_SIP, costTruedAtIso: JETZT_ISO() });
  seedSipBeleg(state, callA.id);
  const callB = seedCall(state, { costProfile: KOSTENPROFIL.EL_CONVAI_SIP, costTruedAtIso: JETZT_ISO() });
  seedSipBeleg(state, callB.id);
  const store = makeStore(state);

  const report = await oeffneGelatchteElAnrufe({ store, apply: false });
  assert.equal(report.treffer.length, ZWEI_TREFFER);
  assert.notEqual(callA.costTruedAt, null);
  assert.notEqual(callB.costTruedAt, null);
});

test("Gegenprobe: eine vorhandene elevenlabs_convai-Zeile (vorlaeufig) verhindert den Treffer", async () => {
  const state = makeDefaultState();
  const call = seedCall(state, { costProfile: KOSTENPROFIL.EL_CONVAI_SIP, costTruedAtIso: JETZT_ISO() });
  seedSipBeleg(state, call.id);
  recordCallCostEvidence(state, {
    callId: call.id, traeger: "elevenlabs_convai", reife: REIFE.VORLAEUFIG,
    betragMikroCents: 10_000_000, waehrung: "USD", quelle: "el_kosten_beleg",
  });
  const store = makeStore(state);

  const { treffer, grund } = istImPhasenschnittGelatcht({ call, belege: store.callCostEvidence(call.id) });
  assert.equal(treffer, false);
  assert.equal(grund, NACHLAUF_SKIP.EL_BELEG_VORHANDEN);

  const report = await oeffneGelatchteElAnrufe({ store, apply: true });
  assert.equal(report.treffer.length, 0);
  assert.notEqual(call.costTruedAt, null, "bleibt geschlossen");
});

test("rein: kein el_convai_sip-Profil -> KEIN_EL_PROFIL", () => {
  const state = makeDefaultState();
  const call = seedCall(state, { costProfile: KOSTENPROFIL.TELNYX_BUDGET, costTruedAtIso: JETZT_ISO() });
  const { treffer, grund } = istImPhasenschnittGelatcht({ call, belege: [] });
  assert.equal(treffer, false);
  assert.equal(grund, NACHLAUF_SKIP.KEIN_EL_PROFIL);
});

test("rein: costTruedAt bereits null -> NICHT_GELATCHT", () => {
  const state = makeDefaultState();
  const call = seedCall(state, { costProfile: KOSTENPROFIL.EL_CONVAI_SIP });
  const { treffer, grund } = istImPhasenschnittGelatcht({ call, belege: [] });
  assert.equal(treffer, false);
  assert.equal(grund, NACHLAUF_SKIP.NICHT_GELATCHT);
});

test("h5a KV2-7-Nachlauf ohne apply ist ein Trockenlauf: nichts wird geoeffnet, der Bericht ist exakt", async () => {
  const state = makeDefaultState();
  const call = seedCall(state, { costProfile: KOSTENPROFIL.EL_CONVAI_SIP, costTruedAtIso: JETZT_ISO() });
  seedSipBeleg(state, call.id);
  const bericht = await oeffneGelatchteElAnrufe({ store: makeStore(state) });
  assert.deepEqual(bericht, { apply: false, scanned: 1, treffer: [{ id: call.id }], skipped: [] });
  assert.notEqual(call.costTruedAt, null);
});

test("h5a Bericht eines leeren Bestands hat leere Listen", async () => {
  const bericht = await oeffneGelatchteElAnrufe({ store: makeStore(makeDefaultState()) });
  assert.deepEqual(bericht, { apply: false, scanned: 0, treffer: [], skipped: [] });
});

test("6759 K9: der Nachlauf mit apply am pg-Speicher wartet das Wiederoeffnen ab, cost_trued_at ist danach in der Datenbank leer", async () => {
  const mandant = "t_6759_nachlauf_kunde";
  const { store, db } = await makePgTestStore();
  await legeMandantAn(store, mandant);
  await store.ensureTenant(mandant);
  const call = store.createCall({ direction: "outbound", from: "+4930555016759", to: "+4915112356761", goal: "Termin", tenantId: mandant, provider: "telnyx" });
  await store.persistCall(call.id);
  await store.recordCostProfile(call.id, KOSTENPROFIL.EL_CONVAI_SIP);
  await store.schliesseKostenAbgleich(call.id, { closedAt: JETZT_ISO() });
  await store.recordCallCostEvidence({
    callId: call.id, traeger: "telnyx_sip", reife: REIFE.BELEGT, betragMikroCents: 40_100, waehrung: "USD", quelle: "sweep_kostenbeleg",
  });
  await store.drainFlushes();

  const bericht = await oeffneGelatchteElAnrufe({ store, apply: true });

  assert.deepEqual(bericht.treffer, [{ id: call.id }]);
  await db.query("SELECT set_config('app.current_tenant', $1, false)", [mandant]);
  const { rows } = await db.query("SELECT cost_trued_at FROM call WHERE id = $1", [call.id]);
  assert.deepEqual(rows, [{ cost_trued_at: null }], "wenn der Nachlauf fertig ist, steht der wiedergeoeffnete Abgleich leer in der Datenbank");
});

test("6759 K9 (10): der Nachlauf mit apply ist erst fertig, wenn das Wiederoeffnen des Kostenabgleichs geschrieben ist", async () => {
  const state = makeDefaultState();
  const call = seedCall(state, { costProfile: KOSTENPROFIL.EL_CONVAI_SIP, costTruedAtIso: JETZT_ISO() });
  seedSipBeleg(state, call.id);
  let schreibenFreigeben;
  const schreibenOffen = new Promise((weiter) => {
    schreibenFreigeben = weiter;
  });
  const wiederoeffnet = [];
  const store = {
    ...makeStore(state),
    oeffneKostenAbgleichErneut: async (callId) => {
      await schreibenOffen;
      wiederoeffnet.push(callId);
      return oeffneKostenAbgleichErneut(state, callId);
    },
  };
  let fertig = false;

  const lauf = oeffneGelatchteElAnrufe({ store, apply: true }).then((bericht) => {
    fertig = true;
    return bericht;
  });
  await new Promise((weiter) => setImmediate(weiter));

  assert.equal(fertig, false, "solange das Wiederoeffnen nicht geschrieben ist, ist der Nachlauf nicht fertig");
  schreibenFreigeben();
  const bericht = await lauf;
  assert.deepEqual(bericht.treffer, [{ id: call.id }]);
  assert.deepEqual(wiederoeffnet, [call.id], "wenn der Nachlauf fertig ist, ist der Treffer wiedergeoeffnet");
  assert.equal(call.costTruedAt, null);
});
