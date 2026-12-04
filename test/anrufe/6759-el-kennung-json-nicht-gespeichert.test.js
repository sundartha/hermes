import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";

const NUR_LESEN = 0o500;
const SCHREIBBAR = 0o700;
const EL_KENNUNG = "cc_el_6759";

let speicher;
let datenordner;

before(async () => {
  datenordner = fs.mkdtempSync(path.join(os.tmpdir(), "hermes-6759-json-"));
  process.env.DATA_DIR = datenordner;
  await import("../../src/config.ts");
  speicher = await import("../../src/store/json.js");
});

after(() => {
  fs.chmodSync(datenordner, SCHREIBBAR);
});

test("6759 K6: scheitert das Speichern der EL-Bein-Kennung im JSON-Speicher, bekommt der Aufrufer den Fehler und der Anruf kennt das Bein nicht", async () => {
  const call = speicher.createCall({ direction: "outbound", from: "+4930111222333", to: "+491713920012", tenantId: BOOTSTRAP_TENANT_ID });
  fs.chmodSync(datenordner, NUR_LESEN);
  assert.throws(() => speicher.recordElCallControlId(call.id, EL_KENNUNG), /EACCES|EPERM|permission/i);
  fs.chmodSync(datenordner, SCHREIBBAR);
  assert.equal(speicher.getCall(call.id).elCallControlId, null);
  speicher.recordElCallControlId(call.id, EL_KENNUNG);
  assert.equal(speicher.getCall(call.id).elCallControlId, EL_KENNUNG);
});
