import assert from "node:assert/strict";
import test from "node:test";
import { elevenlabsOutbound } from "../../src/elevenlabs/registry.ts";
import { consultAllowedForCall } from "../../src/consult/eingang.ts";
import { pinCallMitZeile, pinStore, sendeAnrufstart } from "../helpers/elevenlabs-anrufstart-attrappe.mjs";

const { makeElevenLabsOutbound } = elevenlabsOutbound();

const VARIABLE = "inbound_situation";
const OWNER_ZIEL = Object.freeze({ calleeIsOwner: true });

const gesendet = (call = pinCallMitZeile()) =>
  sendeAnrufstart({ makeElevenLabsOutbound, consultAllowedForCall, store: pinStore(), call });

test("IEL-B3-2: Fremd-Ziel - inbound_situation ist der leere String", async () => {
  const variablen = await gesendet();

  assert.equal(variablen[VARIABLE], "");
});

test("IEL-B3-3: Owner-Ziel - inbound_situation ist ebenfalls leer", async () => {
  const variablen = await gesendet({ ...pinCallMitZeile(), ...OWNER_ZIEL });

  assert.equal(variablen[VARIABLE], "");
});
