import { test, after } from "node:test";
import assert from "node:assert/strict";
import { EL_OUTBOUND_BOOT_ENV, seedState } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufPglite } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { starteAttrappe } from "./attrappen-server.js";
import { vorspannMandantenUmgebung, vorspannSeedNummer } from "../gemeinsam/vorspann-fahrzeug.js";
import { EXA_SCHLUESSEL_BEISPIEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";
import { planProfileFor } from "../../src/begriffe/plans.ts";

const HTTP_OK = 200;
const ZIEL = "+4915112345678";
const KANN_NICHT_NACHSCHLAGEN = /Er kann nichts\s+nachschlagen/;
const WERKZEUGZEILE = /Der Assistent hat NUR diese Werkzeuge: ([^.]*)\./;
const WERKZEUGE_HEUTE = "Der Assistent hat NUR diese Werkzeuge: end_call, take_message.";
const KANN_FAKTEN_NACHSCHLAGEN = /Er kann im Gespräch\s+öffentlich prüfbare Fakten nachschlagen, aber nichts über Personen\./;
const MANDANT_OHNE_LOOKUP = "mandant-ohne-lookup";
const ANRUFE_JE_STUNDE = 5;
const ABSENDER_OHNE_LOOKUP = "+4930901820";

let anfragen = [];

const hintergrundAntwort = {
  id: "msg_lookup",
  type: "message",
  role: "assistant",
  model: "claude-sonnet-5",
  content: [{ type: "tool_use", id: "tu_h", name: "hintergrund", input: { summary: "Kurz." } }],
  stop_reason: "tool_use",
  stop_sequence: null,
  usage: { input_tokens: 11, output_tokens: 7 },
};

const attrappe = await starteAttrappe((req, res) => {
  let raw = "";
  req.on("data", (teil) => (raw += teil));
  req.on("end", () => {
    anfragen.push(JSON.parse(raw));
    res.writeHead(HTTP_OK, { "content-type": "application/json" });
    res.end(JSON.stringify(hintergrundAntwort));
  });
});
after(() => attrappe.close());

const BRIEFING_ENV = {
  ...vorspannMandantenUmgebung([BOOTSTRAP_TENANT_ID]),
  ALLOWED_COUNTRY_CODES: "*",
  ...EL_OUTBOUND_BOOT_ENV,
  ELEVENLABS_OPENING_LINE_LLM_ENABLED: "false",
  PRECALL_BRIEFING_ENABLED: "true",
  ASSISTANT_CONTEXT_ENABLED: "true",
  LLM_MAX_RETRIES: "2",
  LLM_BACKOFF_MS: "1",
};

const LOOKUP_VERFUEGBAR = { LOOKUP_ENABLED: "true", EXA_API_KEY: EXA_SCHLUESSEL_BEISPIEL };

async function systemtextDesBriefings(env, { kopfzeilen = {} } = {}) {
  anfragen = [];
  const srv = await starteHermesAufPglite({
    env: { ANTHROPIC_BASE_URL: attrappe.url, ...BRIEFING_ENV, ...env },
    seed: seedState({
      tenants: [
        { id: BOOTSTRAP_TENANT_ID, status: "active", ownerName: "Jonas Beispiel" },
        { id: MANDANT_OHNE_LOOKUP, status: "active", ownerName: "Kunde ohne Nachschlagen", kycLevel: "id_verified", ...kontingentSaat() },
      ],
      numbers: [vorspannSeedNummer({ tenantId: MANDANT_OHNE_LOOKUP, nummer: ABSENDER_OHNE_LOOKUP })],
      profiles: { [MANDANT_OHNE_LOOKUP]: { ...planProfileFor("starter"), allowLookup: false, maxCallsPerHour: ANRUFE_JE_STUNDE } },
    }),
  });
  try {
    const res = await abrufMitFrist(`${srv.localUrl}/api/calls`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...kopfzeilen },
      body: JSON.stringify({ to: ZIEL, objective: "Oeffnungszeiten erfragen", opening_sentence: satzAusAuftrag("Oeffnungszeiten erfragen") }),
    });
    assert.equal(res.status, HTTP_OK, await res.clone().text());
    assert.equal(anfragen.length, 1);
    return anfragen[0].system;
  } finally {
    await srv.stop();
  }
}

function werkzeugeIn(system) {
  const treffer = system.match(WERKZEUGZEILE);
  assert.ok(treffer, "der Systemtext nennt die Werkzeugliste des Assistenten");
  return treffer[1].split(",").map((name) => name.trim());
}

test("Briefing-Lookup-1: look_up verfuegbar (Schalter an, Exa-Schluessel gesetzt, Mandant darf nachschlagen) - Werkzeugliste nennt look_up, kein Satz 'Er kann nichts nachschlagen'", async () => {
  const system = await systemtextDesBriefings(LOOKUP_VERFUEGBAR);
  const werkzeuge = werkzeugeIn(system);
  assert.ok(
    werkzeuge.includes("look_up"),
    `bei verfuegbarem look_up nennt die Werkzeugliste look_up, war: ${werkzeuge.join(", ")}`,
  );
  assert.ok(werkzeuge.includes("end_call"));
  assert.ok(werkzeuge.includes("take_message"));
  assert.doesNotMatch(
    system,
    KANN_NICHT_NACHSCHLAGEN,
    "bei verfuegbarem look_up steht 'Er kann nichts nachschlagen' nicht im Systemtext",
  );
  assert.match(
    system,
    KANN_FAKTEN_NACHSCHLAGEN,
    "bei verfuegbarem look_up sagt der Systemtext, dass der Assistent oeffentlich pruefbare Fakten nachschlagen kann, aber nichts ueber Personen",
  );
});

test("Briefing-Lookup-2: look_up-Schalter aus - Systemtext wie heute: nur end_call und take_message, 'Er kann nichts nachschlagen'", async () => {
  const system = await systemtextDesBriefings({ ...LOOKUP_VERFUEGBAR, LOOKUP_ENABLED: "false" });
  assert.ok(system.includes(WERKZEUGE_HEUTE));
  assert.match(system, KANN_NICHT_NACHSCHLAGEN);
  assert.doesNotMatch(system, /look_up/);
});

test("Briefing-Lookup-3: Exa-Schluessel fehlt - Systemtext wie heute: nur end_call und take_message, 'Er kann nichts nachschlagen'", async () => {
  const system = await systemtextDesBriefings({ ...LOOKUP_VERFUEGBAR, EXA_API_KEY: "" });
  assert.ok(system.includes(WERKZEUGE_HEUTE));
  assert.match(system, KANN_NICHT_NACHSCHLAGEN);
  assert.doesNotMatch(system, /look_up/);
});

test("Briefing-Lookup-4: ohne look_up ist der Systemtext Zeichen fuer Zeichen gleich, egal welcher Grund es sperrt", async () => {
  const schalterAus = await systemtextDesBriefings({ ...LOOKUP_VERFUEGBAR, LOOKUP_ENABLED: "false" });
  const ohneSchluessel = await systemtextDesBriefings({ ...LOOKUP_VERFUEGBAR, EXA_API_KEY: "" });
  const grundzustand = await systemtextDesBriefings({});
  assert.equal(schalterAus, grundzustand);
  assert.equal(ohneSchluessel, grundzustand);
});

test("Briefing-Lookup-5 (#8549): Konto mit Tarif-Profil und gespeichertem allowLookup: false startet einen Anruf mit Briefing - Werkzeugliste nennt look_up, kein Satz 'Er kann nichts nachschlagen'", async () => {
  const system = await systemtextDesBriefings(
    { ...LOOKUP_VERFUEGBAR, ...vorspannMandantenUmgebung([BOOTSTRAP_TENANT_ID, MANDANT_OHNE_LOOKUP]) },
    { kopfzeilen: { "x-internal-identity": "kunde", "x-internal-tenant": MANDANT_OHNE_LOOKUP } },
  );
  const werkzeuge = werkzeugeIn(system);
  assert.ok(
    werkzeuge.includes("look_up"),
    `ein Kunde mit altem allowLookup: false im Profil bekommt look_up im Briefing, Werkzeugliste war: ${werkzeuge.join(", ")}`,
  );
  assert.doesNotMatch(system, KANN_NICHT_NACHSCHLAGEN, "beim Kunden steht nicht mehr 'Er kann nichts nachschlagen' im Systemtext");
});
