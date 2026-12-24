import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";

import { registerTools } from "../../src/mcp/mcp-tools.js";
import { mitTexterzeugung } from "../helpers/texterzeugung.js";

const WERKZEUGE_MIT_TERMIN = ["get_call_result", "await_call_event"];
const TERMIN = { confirmed: true, at: "2026-12-16T10:00:00.000Z", confirmed_by: "Frau Berger" };

function terminSchema(werkzeug) {
  const configs = new Map();
  const scheinServer = {
    registerTool(name, config) {
      configs.set(name, config);
    },
    registerResource() {},
  };
  registerTools(scheinServer, mitTexterzeugung({ identity: null, scopedTenant: "tenant_termin", consultAllowed: true, language: "de" }));
  return z.object({ appointment: configs.get(werkzeug).outputSchema.appointment });
}

function terminOhne(feld) {
  return Object.fromEntries(Object.entries(TERMIN).filter(([name]) => name !== feld));
}

function angenommen(werkzeug, appointment) {
  return terminSchema(werkzeug).safeParse({ appointment }).success;
}

for (const werkzeug of WERKZEUGE_MIT_TERMIN) {
  test(`${werkzeug}: das Ausgabeschema nimmt einen bestaetigten Termin mit Zeitpunkt und Bestaetiger an`, () => {
    assert.ok(angenommen(werkzeug, TERMIN), "ein vollstaendiger Termin muss angenommen werden");
  });

  test(`${werkzeug}: das Ausgabeschema nimmt null als fehlenden Termin an`, () => {
    assert.ok(angenommen(werkzeug, null), "null muss als kein Termin angenommen werden");
  });

  test(`APPOINTMENT_OUTPUT: ${werkzeug} lehnt einen Termin ohne confirmed ab`, () => {
    assert.ok(!angenommen(werkzeug, terminOhne("confirmed")), "ein Termin ohne confirmed muss abgelehnt werden");
  });

  test(`APPOINTMENT_OUTPUT: ${werkzeug} lehnt confirmed als Text statt Wahrheitswert ab`, () => {
    assert.ok(!angenommen(werkzeug, { ...TERMIN, confirmed: "ja" }), "confirmed als Text muss abgelehnt werden");
  });

  test(`APPOINTMENT_OUTPUT: ${werkzeug} lehnt einen Termin ohne at ab`, () => {
    assert.ok(!angenommen(werkzeug, terminOhne("at")), "ein Termin ohne at muss abgelehnt werden");
  });

  test(`APPOINTMENT_OUTPUT: ${werkzeug} lehnt einen Termin ohne confirmed_by ab`, () => {
    assert.ok(!angenommen(werkzeug, terminOhne("confirmed_by")), "ein Termin ohne confirmed_by muss abgelehnt werden");
  });
}
