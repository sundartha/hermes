import { test, before } from "node:test";
import assert from "node:assert/strict";
import { seedState, seedCall } from "../helpers.js";
import { oeffneFassadeAufPglite } from "../pg-helpers.js";
import { saeeBestand } from "../gemeinsam/pglite-bestand.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { DEFAULT_GREETING } from "../../src/store.js";
import { ALL_GREETING_TEMPLATES } from "../../src/i18n/greeting-catalog.ts";

const OWNER = "Jonas Beispiel";
const EXPECTED_TOOL_NAMES = ["end_call", "take_message"];
const REMOVED_PROMPT_MARKERS = [
  "book_appointment",
  "get_calendar",
  "KALENDER DEINES AUFTRAGGEBERS",
  "Buchung",
];
const UNCONDITIONAL_LINES = [
  "- Du hast KEINEN Kalenderzugriff und siehst keine Termine von ",
  "- Du buchst KEINE Termine fest.",
];

let systemPrompt, toolDefs, store;
before(async () => {
  const { speicher, db } = await oeffneFassadeAufPglite();
  await saeeBestand(
    db,
    seedState({
      calls: [],
      tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active", ownerName: OWNER }],
    }),
  );
  await speicher.zustandNachladen();
  store = await import("../../src/store.js");
  ({ systemPrompt, toolDefs } = await import("../../src/claude.js"));
});

test("P1b-1 Bestands-Settings tragen weiterhin true/true (Vorbedingung des Beweises)", async () => {
  const s = (await store.tenantContext(BOOTSTRAP_TENANT_ID)).settings;
  assert.equal(s.allowCalendar, true, "Seed muss den Bestandszustand abbilden");
  assert.equal(s.allowBooking, true, "Seed muss den Bestandszustand abbilden");
});

test("P1b-2 toolDefs liefert genau end_call + take_message", () => {
  assert.deepEqual(
    toolDefs().map((t) => t.name),
    EXPECTED_TOOL_NAMES,
  );
});

test("P1b-3 systemPrompt nennt inbound wie outbound keine Kalender-/Buchungsflaeche", async () => {
  for (const direction of ["inbound", "outbound"]) {
    const prompt = await systemPrompt(
      seedCall({ tenantId: BOOTSTRAP_TENANT_ID, direction, language: "de" }),
    );
    for (const marker of REMOVED_PROMPT_MARKERS) {
      assert.ok(!prompt.includes(marker), `${direction}: "${marker}" steht noch im Prompt`);
    }
    for (const line of UNCONDITIONAL_LINES) {
      assert.ok(prompt.includes(line), `${direction}: unbedingte Zeile fehlt: ${line}`);
    }
  }
});

test("P1b-5 gesprochene Begruessungs-Vorlagen versprechen keine Terminbuchung mehr", () => {
  const NO_BOOKING_PROMISE = /Termin|appointment|rendez-vous/i;
  for (const greeting of [DEFAULT_GREETING, ...ALL_GREETING_TEMPLATES]) {
    assert.ok(!NO_BOOKING_PROMISE.test(greeting), `Terminversprechen in Vorlage: ${greeting}`);
  }
});
