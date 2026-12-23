import { test, before } from "node:test";
import assert from "node:assert/strict";
import { seedState, seedCall, mitFesterUhr } from "../helpers.js";
import { oeffneFassadeAufPglite } from "../pg-helpers.js";
import { saeeBestand } from "../gemeinsam/pglite-bestand.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { DEFAULT_TIMEZONE } from "../../src/begriffe/sprache-zeit.ts";

const T_AUCKLAND = "t_auckland";
const T_BERLIN = "t_berlin";
const T_GARBAGE = "t_garbage";
const T_NO_TZ = "t_no_tz";

let systemPrompt, store;
before(async () => {
  const { speicher, db } = await oeffneFassadeAufPglite();
  await saeeBestand(
    db,
    seedState({
      calls: [],
      tenants: [
        { id: BOOTSTRAP_TENANT_ID, status: "active", ownerName: "Owner" },
        { id: T_AUCKLAND, status: "active", ownerName: "Owner", timezone: "Pacific/Auckland" },
        { id: T_BERLIN, status: "active", ownerName: "Owner", timezone: "Europe/Berlin" },
        { id: T_GARBAGE, status: "active", ownerName: "Owner", timezone: "Mars/Olympus" },
        { id: T_NO_TZ, status: "active", ownerName: "Owner" },
      ],
    }),
  );
  await speicher.zustandNachladen();
  store = await import("../../src/store.js");
  ({ systemPrompt } = await import("../../src/claude.js"));
});

const nowLine = (prompt) => prompt.match(/Heute ist [^\n]+\./)?.[0];
const call = (tenantId) => seedCall({ tenantId });

test("unterschiedliche Tenant-Zeitzonen faerben die 'Heute ist'-Zeile unterschiedlich", async () => {
  const auckland = nowLine(await systemPrompt(call(T_AUCKLAND)));
  const berlin = nowLine(await systemPrompt(call(T_BERLIN)));
  assert.ok(auckland);
  assert.ok(berlin);
  assert.notEqual(auckland, berlin, "unterschiedliche IANA-Zonen muessen unterschiedliche Uhrzeiten ergeben");
});

test("Muell-Zeitzone -> Prompt baut ohne Throw, Ergebnis stimmt mit DEFAULT_TIMEZONE ueberein", mitFesterUhr(async () => {
  await assert.doesNotReject(async () => systemPrompt(call(T_GARBAGE)));
  const garbage = nowLine(await systemPrompt(call(T_GARBAGE)));
  const expected = new Date().toLocaleString("de-DE", {
    timeZone: DEFAULT_TIMEZONE,
    weekday: "long", day: "2-digit", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit",
  });
  assert.equal(garbage, `Heute ist ${expected}.`);
}));

test("Tenant ohne timezone -> identisch zu Europe/Berlin (Bestands-Neutralitaet fuer DE)", mitFesterUhr(async () => {
  const noTz = nowLine(await systemPrompt(call(T_NO_TZ)));
  const berlin = nowLine(await systemPrompt(call(T_BERLIN)));
  assert.equal(noTz, berlin);
}));
