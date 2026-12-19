import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import os from "os";
import path from "path";
import { importNachKonfiguration } from "../gemeinsam/umgebung-import.js";
import { TELNYX_RESERVIERUNG_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";

const TEMP_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "zeitplan-app-nummern-"));
const TELNYX_BASIS = "https://api.telnyx.test";
const EIGENE_VERBINDUNG = "conn_zeitplan_app";
const KUNDE = "t_zeitplan_app_nummern";
const NUMMER_ID = "num_zeitplan_app";
const ANBIETER_NUMMER_ID = "pnum_zeitplan_app";
const NUMMER = "+4930555000881";
const VERTRAGSENDE_LAUF = "contract-end";
const NUMMERN_ABGLEICH_LAUF = "abgleich-nummern";
const TAG_MS = 24 * 60 * 60 * 1000;
const HTTP_OK = 200;
const HTTP_NICHT_GEFUNDEN = 404;

const [{ config }, { buildApp }, { makePgTestStore }] = await importNachKonfiguration(
  { DATA_DIR: TEMP_DATA_DIR },
  {
    auth: { sessionSecret: "zeitplan-app-nummern-secret" },
    tenancy: { multiTenant: true, selfServiceEnabled: true },
    server: { webDistDir: path.join(TEMP_DATA_DIR, "web-dist"), publicUrl: "https://zeitplan.test" },
    telephony: { telnyxApiKey: TELNYX_RESERVIERUNG_SCHLUESSEL, telnyxApiBase: TELNYX_BASIS, telnyxConnectionId: EIGENE_VERBINDUNG },
  },
  () => import("../../src/config.ts"),
  () => import("../../src/app.js"),
  () => import("../pg-helpers.js"),
);

after(() => fs.rmSync(TEMP_DATA_DIR, { recursive: true, force: true }));

const noop = () => {};
const asyncNoop = async () => {};

function telnyxAttrappe() {
  const stand = { freigaben: [], listenAbrufe: 0 };
  stand.fetch = async (url, optionen = {}) => {
    const ziel = new URL(String(url));
    const methode = (optionen.method ?? "GET").toUpperCase();
    if (ziel.origin !== TELNYX_BASIS) return new Response("{}", { status: HTTP_NICHT_GEFUNDEN });
    if (methode === "DELETE") {
      stand.freigaben.push(ziel.pathname.split("/").pop());
      return Response.json({}, { status: HTTP_OK });
    }
    if (ziel.pathname === "/v2/phone_numbers") stand.listenAbrufe += 1;
    return Response.json({ data: [], meta: { page_number: 1, page_size: 1, total_pages: 1, total_results: 0 } });
  };
  return stand;
}

function abhaengigkeiten({ store, runner }, laeufe) {
  return {
    config,
    store,
    audit: noop,
    callFinish: { finishCall: asyncNoop },
    lifecycle: { armMaxDurationTimer: noop, armReserveReleaseTimer: noop, reattachActiveCallByControlId: asyncNoop },
    provisioning: {
      triggerTenantProvisioning: asyncNoop,
      plane: async (name, intervallMs, lauf) => laeufe.set(name, { intervallMs, lauf }),
    },
    outboundGates: [],
    requestTenant: noop,
    requireTenant: noop,
    conversationWatchdog: {},
    ttsStore: {},
    directiveSynth: {},
    voiceRender: { render: noop, turnDirectives: noop, sayInCallVoice: noop, followupTurnDirectives: noop },
    costTruing: {},
    messaging: {},
    consultDelivery: {},
    createPortalRunner: async () => runner,
  };
}

async function hermesStarten(t) {
  const telnyx = telnyxAttrappe();
  const echtesFetch = globalThis.fetch;
  globalThis.fetch = telnyx.fetch;
  t.after(() => {
    globalThis.fetch = echtesFetch;
  });
  const pg = await makePgTestStore();
  const laeufe = new Map();
  const { log, error, warn } = console;
  Object.assign(console, { log: noop, error: noop, warn: noop });
  t.after(() => Object.assign(console, { log, error, warn }));
  const { zeitplaeneAnmelden } = await buildApp(abhaengigkeiten(pg, laeufe));
  await zeitplaeneAnmelden();
  return { ...pg, telnyx, laeufe };
}

async function kundeMitBeendetemVertrag({ store, db }) {
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [KUNDE]);
  await db.query(`INSERT INTO tenant (id, status) VALUES ($1, 'active') ON CONFLICT (id) DO NOTHING`, [KUNDE]);
  await db.query(
    `INSERT INTO number (id, tenant_id, e164, provider, status, provider_number_id) VALUES ($1, $2, $3, 'telnyx', 'active', $4)`,
    [NUMMER_ID, KUNDE, NUMMER, ANBIETER_NUMMER_ID],
  );
  await store.init();
  await store.setTenantSubscription(KUNDE, { dauerhaft: true, zustand: "beendet" });
  await store.setContractEndCleanupPending(KUNDE, { numberReleasePending: true });
  await store.drainFlushes();
}

test("Zeitplan-App-Nummern-1: vom echten Start aus gibt der Lauf contract-end die Nummer bei Telnyx frei, danach ist keine Freigabe offen", async (t) => {
  const hermes = await hermesStarten(t);
  await kundeMitBeendetemVertrag(hermes);

  const { lauf } = hermes.laeufe.get(VERTRAGSENDE_LAUF);
  await lauf.lauf();

  assert.deepEqual(hermes.telnyx.freigaben, [ANBIETER_NUMMER_ID], "Telnyx bekommt die Freigabe der Nummer");
  const offen = hermes.store.tenantsPendingContractEndCleanup().some((eintrag) => eintrag.id === KUNDE);
  assert.equal(offen, false, "nach gelungener Freigabe ist numberReleasePending: false");
});

test("Zeitplan-App-Nummern-2: vom echten Start aus ist abgleich-nummern täglich geplant, läuft nicht beim Start und fragt im Lauf die Nummern bei Telnyx ab", async (t) => {
  const hermes = await hermesStarten(t);
  const plan = hermes.laeufe.get(NUMMERN_ABGLEICH_LAUF);
  assert.equal(plan.intervallMs, TAG_MS, "abgleich-nummern läuft alle 24 h");
  assert.equal(hermes.telnyx.listenAbrufe, 0, "abgleich-nummern läuft nicht beim Start");

  await plan.lauf.lauf();

  assert.equal(hermes.telnyx.listenAbrufe, 1, "der Lauf abgleich-nummern ruft den Abgleich, der die Nummern bei Telnyx liest");
});
