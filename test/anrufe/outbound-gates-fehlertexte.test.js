import assert from "node:assert/strict";
import { before, test } from "node:test";

import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { makePgTestStore } from "../pg-helpers.js";
import { starteBetterStackAttrappe } from "../gemeinsam/better-stack-attrappe.mjs";
import {
  GATE_ERROR_GRUND,
  gateTexteVon,
  makeOutboundGates,
  runOutboundGates,
} from "../../src/telephony/outbound-gates.ts";

const TENANT = "T";
const WURF_TEXT = "defekter-datenspeicher";
const RESERVE_CENTS = 60;
const REST_CENTS = 25;

let echterSpeicher;

before(async () => {
  ({ store: echterSpeicher } = await makePgTestStore());
});

function baseCtx() {
  return {
    to: "+491711234567",
    tenantId: TENANT,
    requestedBy: "owner",
    reserveCents: RESERVE_CENTS,
    fromNumber: "+491700000000",
    outboundProvider: "telnyx",
  };
}

function gateDeps({ store = {}, config = {}, budgetReservierung } = {}) {
  return {
    store: {
      ...echterSpeicher,
      tryReserveOutboundBudget: () => true,
      reserveExceedsBudget: () => false,
      releaseOutboundReserveCents: () => {},
      tenantBudgetSnapshot: () => ({ capCents: 1000, spentCents: 0, remainingCents: 1000 }),
      claimPlatformSpendWarning: () => null,
      ...store,
    },
    config: withConfigNamespaces({ platformAlertSmsTo: "", ...config }),
    requestTenant: () => TENANT,
    internalIdentity: () => null,
    OWNER_ID: "owner",
    TENANT_REJECT: "reject",
    audit: () => {},
    ...(budgetReservierung && { budgetReservierung }),
  };
}

const reserveGate = (deps) => makeOutboundGates(deps).gates.find((gate) => gate.name === "reserve_budget");

async function mitProtokoll(arbeit, { wirfBei, bisZeile } = {}) {
  const zeilen = [];
  const original = console.error;
  let gesehen;
  const erwartet = new Promise((bereit) => {
    gesehen = bereit;
  });
  console.error = (...teile) => {
    const zeile = teile.map(String).join(" ");
    zeilen.push(zeile);
    if (bisZeile && zeile.startsWith(bisZeile)) gesehen();
    if (wirfBei && zeile.includes(wirfBei)) throw new Error("log-senke-defekt");
  };
  try {
    await arbeit();
    if (bisZeile) await erwartet;
  } finally {
    console.error = original;
  }
  return zeilen;
}

test("ein Tor, das einen Text statt eines Fehlers wirft, steht mit diesem Text im Betreiber-Log und lehnt mit gate_error ab", async () => {
  const tore = [
    {
      name: "kaputtes_tor",
      run: () => {
        throw WURF_TEXT;
      },
    },
  ];
  let ablehnung;
  const zeilen = await mitProtokoll(async () => {
    ablehnung = await runOutboundGates({ gates: tore, ctx: { to: "+491711234567" } });
  });
  assert.equal(ablehnung.audit.grund, GATE_ERROR_GRUND);
  assert.deepEqual(zeilen, [`[place_call] Gate kaputtes_tor fehlgeschlagen: ${WURF_TEXT}`]);
});

test("scheitert die Reservierung mit einem Text statt eines Fehlers, steht der Text im Log und der Anruf wird mit reserve_error abgelehnt", async () => {
  const deps = gateDeps({
    store: {
      tryReserveOutboundBudget: () => {
        throw WURF_TEXT;
      },
    },
  });
  let ergebnis;
  const zeilen = await mitProtokoll(async () => {
    ergebnis = await reserveGate(deps).run(baseCtx());
  });
  assert.equal(ergebnis.status, 402);
  assert.equal(ergebnis.audit.grund, "reserve_error");
  assert.deepEqual(zeilen, [`[place_call] reserve fehlgeschlagen tenant=${TENANT}: ${WURF_TEXT}`]);
});

test("meldet die Datenbank-Reservierung die Decke ohne Restwert, bleibt es bei der Meldung, dass der Stand nicht lesbar ist", async () => {
  const deps = gateDeps({
    budgetReservierung: { reservieren: async () => ({ reserviert: false, grund: "decke" }) },
  });
  const ergebnis = await reserveGate(deps).run(baseCtx());
  assert.equal(ergebnis.status, 402);
  assert.equal(ergebnis.audit.grund, "reserve_erschoepft");
  assert.equal(ergebnis.body.error, gateTexteVon().budgetUnreadable);
});

test("meldet die Datenbank-Reservierung die Decke mit Restwert, lehnt der Anruf mit reserve_ueber_rest ab", async () => {
  const deps = gateDeps({
    budgetReservierung: {
      reservieren: async () => ({ reserviert: false, grund: "decke", verbleibendCents: REST_CENTS }),
    },
  });
  const ergebnis = await reserveGate(deps).run(baseCtx());
  assert.equal(ergebnis.status, 402);
  assert.equal(ergebnis.audit.grund, "reserve_ueber_rest");
});

test("scheitert die Meldung der Ausgabenwarnung samt Log-Ausgabe, steht der Fehler im Log und der Anruf läuft weiter", async () => {
  const eingang = await starteBetterStackAttrappe({ antwortStatus: 500 });
  try {
    const deps = gateDeps({
      config: { betterstackAlertUrl: eingang.url },
      store: { claimPlatformSpendWarning: () => ({ totalCents: 1005, monthKey: "2026-07" }) },
    });
    let ergebnis;
    const zeilen = await mitProtokoll(
      async () => {
        ergebnis = await reserveGate(deps).run(baseCtx());
      },
      { wirfBei: "nicht zugestellt", bisZeile: "[platform_spend_warning]" },
    );
    assert.equal(ergebnis, null);
    assert.ok(zeilen.includes("[platform_spend_warning] log-senke-defekt"));
  } finally {
    await eingang.close();
  }
});
