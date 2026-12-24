import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import os from "os";
import path from "path";
import { importNachKonfiguration } from "../gemeinsam/umgebung-import.js";
import { kundeKommtVomTestSelbst } from "../helpers/mandant-aufloesen.js";

const TEMP_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "zeitplan-app-uebergabe-"));

const [{ config }, { buildApp }, { mitTexterzeugung }, { mitAbrechnungsverfolgung }] = await importNachKonfiguration(
  { DATA_DIR: TEMP_DATA_DIR },
  {
    auth: { sessionSecret: "zeitplan-app-uebergabe-secret" },
    tenancy: { multiTenant: true, selfServiceEnabled: true },
    server: { webDistDir: path.join(TEMP_DATA_DIR, "web-dist"), publicUrl: "https://zeitplan.test" },
  },
  () => import("../../src/config.ts"),
  () => import("../../src/app.js"),
  () => import("../helpers/texterzeugung.js"),
  () => import("../helpers/abrechnungsverfolgung.js"),
);

after(() => fs.rmSync(TEMP_DATA_DIR, { recursive: true, force: true }));

const noop = () => {};
const asyncNoop = async () => {};

function abhaengigkeiten(provisioning) {
  return {
    config,
    store: { load: () => ({ numbers: [], calls: [], tenants: {} }) },
    audit: noop,
    callFinish: { finishCall: asyncNoop },
    lifecycle: { armMaxDurationTimer: noop, armReserveReleaseTimer: noop, reattachActiveCallByControlId: asyncNoop },
    provisioning,
    outboundGates: [],
    requestTenant: noop,
    requireTenant: noop,
    mandantAufloesen: kundeKommtVomTestSelbst,
    conversationWatchdog: {},
    ttsStore: {},
    directiveSynth: {},
    voiceRender: { render: noop, turnDirectives: noop, sayInCallVoice: noop, followupTurnDirectives: noop },
    costTruing: {},
    messaging: {},
    consultDelivery: {},
    createPortalRunner: async () => ({
      withClient: async (fn) => fn({ query: async () => ({ rows: [] }) }),
      _pool: null,
    }),
  };
}

async function baue(provisioning) {
  const { oeffneFassadeAufPglite } = await import("../pg-helpers.js");
  await oeffneFassadeAufPglite();
  const { log, error } = console;
  console.log = noop;
  console.error = noop;
  try {
    return await buildApp(mitAbrechnungsverfolgung(mitTexterzeugung(abhaengigkeiten(provisioning))));
  } finally {
    console.log = log;
    console.error = error;
  }
}

test("Zeitplan-App-1: ein Zeitplan in provisioning bekommt die Web-Login-Sweeps und die Session-Aufbewahrung", async () => {
  const plaene = [];
  const { zeitplaeneAnmelden } = await baue({
    triggerTenantProvisioning: asyncNoop,
    plane: async (name) => {
      plaene.push(name);
    },
  });
  assert.deepEqual(plaene, []);
  await zeitplaeneAnmelden();
  assert.deepEqual(plaene.sort(), ["abgleich", "abgleich-nummern", "cancellation-mail", "contract-end", "konto-loeschen", "kundenmail", "session-aufbewahrung", "widerruf"]);
});
