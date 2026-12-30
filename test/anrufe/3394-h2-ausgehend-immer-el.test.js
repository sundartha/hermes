import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { vorspannMandanten } from "../gemeinsam/vorspann-fahrzeug.js";
import { seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { starteAnruf } from "./el-bein-attrappe.js";

const HTTP_OK = 200;
const ZIEL = "+4915112345678";

const mandanten = vorspannMandanten({ kennung: "3394_h2", anzahl: 2, angaben: { ownerName: "Eve Example" } });
let srv;

before(async () => {
  srv = await starteHermesAufTestdatenbank({ env: mandanten.env, seed: seedState(mandanten.saat) });
});

after(() => srv?.stop());

async function gespeicherterAnruf(auftrag) {
  const { kopf } = mandanten.naechster();
  const { status, koerper } = await starteAnruf(srv, ZIEL, { kopf, ...auftrag });
  assert.equal(status, HTTP_OK, JSON.stringify(koerper));
  return (await srv.leseSpeicher()).calls.find(({ id }) => id === koerper.callId);
}

test("Ausgehend: der Anruf startet ueber den ElevenLabs-Weg", async () => {
  const anruf = await gespeicherterAnruf({});
  assert.equal(anruf.costProfile, KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI);
});

test("Ausgehend: ein Sprachwunsch wird angenommen und gilt fuer den Anruf", async () => {
  const anruf = await gespeicherterAnruf({ language: "fr" });
  assert.equal(anruf.language, "fr");
  assert.equal(anruf.costProfile, KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI);
  assert.ok(anruf.openingLine.length > 0);
});
