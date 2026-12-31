import { test, after } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "fs";
import os from "os";
import path from "path";
import { ANRUFE_LAUFEND_PATH } from "../../src/begriffe/betriebswege.ts";
import { DEPLOY_TOKEN_MIN_LENGTH } from "../../src/routes/intern-anrufe-laufend.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { importNachKonfiguration } from "../gemeinsam/umgebung-import.js";
import { ohneGrenzwerte } from "../gemeinsam/statusroute-hilfe.mjs";
import { mitRoutenServer } from "../anrufe/routen-server.js";
import { kundeKommtVomTestSelbst } from "../helpers/mandant-aufloesen.js";

const HTTP_OK = 200;
const HTTP_UNAUTHORIZED = 401;
const DEPLOY_TOKEN = "d".repeat(DEPLOY_TOKEN_MIN_LENGTH);
const EIN_LAUFENDER_ANRUF = Object.freeze({ id: "call_inventar_laufend", status: "active" });
const MAX_DAUER_S = 600;

const TEMP_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "route-auth-inventory-"));

const [
  { config },
  { AUTH_MIDDLEWARE_NAMES, GATE_ONLY_ROUTES, PUBLIC_ROUTES, ROUTE_CLASS, classifyRoute, routeKey },
  { buildApp },
  { mitTexterzeugung },
  { mitAbrechnungsverfolgung },
] = await importNachKonfiguration(
  { DATA_DIR: TEMP_DATA_DIR },
  {
    auth: { sessionSecret: "route-inventory-test-secret" },
    tenancy: { multiTenant: true, selfServiceEnabled: true },
    server: { webDistDir: path.join(TEMP_DATA_DIR, "web-dist"), publicUrl: "https://route-inventory.test" },
  },
  () => import("../../src/config.ts"),
  () => import("../../src/kundenkonto/eingang.ts"),
  () => import("../../src/app.js"),
  () => import("../helpers/texterzeugung.js"),
  () => import("../helpers/abrechnungsverfolgung.js"),
);

after(() => fs.rmSync(TEMP_DATA_DIR, { recursive: true, force: true }));

const noop = () => {};
const asyncNoop = async () => {};

const inventoryDeps = () => ({
  config,
  store: { load: () => ({ numbers: [], calls: [], tenants: {} }) },
  audit: noop,
  callFinish: { finishCall: asyncNoop },
  lifecycle: {
    armMaxDurationTimer: noop,
    armReserveReleaseTimer: noop,
    reattachActiveCallByControlId: asyncNoop,
  },
  provisioning: { triggerTenantProvisioning: asyncNoop },
  outboundGates: [],
  requestTenant: noop,
  mandantAufloesen: kundeKommtVomTestSelbst,
  requireTenant: noop,
  conversationWatchdog: {},
  ttsStore: {},
  directiveSynth: {},
  voiceRender: {
    render: noop,
    turnDirectives: noop,
    sayInCallVoice: noop,
    followupTurnDirectives: noop,
  },
  messaging: {},
  consultDelivery: {},
  createPortalRunner: async () => ({
    withClient: async (fn) => fn({ query: async () => ({ rows: [] }) }),
    _pool: null,
  }),
});

const speicherMitEinemLaufendenAnruf = () => ({
  load: () => ({ numbers: [], calls: [EIN_LAUFENDER_ANRUF], tenants: {} }),
  aktiveAnrufeAlle: async () => [EIN_LAUFENDER_ANRUF],
  classifyCallTime: () => ({ expired: false }),
  ELEVENLABS_HOECHSTDAUER_S: MAX_DAUER_S,
});

async function withSilencedConsole(fn) {
  const { log, error } = console;
  console.log = noop;
  console.error = noop;
  try {
    return await fn();
  } finally {
    console.log = log;
    console.error = error;
  }
}

function collectRoutes(app) {
  const routes = [];
  const walk = (stack) => {
    for (const layer of stack) {
      if (layer.route) {
        const handlerNames = layer.route.stack.map((entry) => entry.handle.name);
        for (const method of Object.keys(layer.route.methods)) {
          routes.push({ method: method.toUpperCase(), path: layer.route.path, handlerNames });
        }
      } else if (layer.handle && layer.handle.stack) {
        walk(layer.handle.stack);
      }
    }
  };
  walk(app._router.stack);
  return routes;
}

async function buildAppFor(deps) {
  const { app } = await withSilencedConsole(() => buildApp(mitAbrechnungsverfolgung(mitTexterzeugung(deps))));
  return app;
}

async function graphFor() {
  return collectRoutes(await buildAppFor(inventoryDeps()));
}

async function graphOhneSitzungsgeheimnis() {
  const vorher = config.auth.sessionSecret;
  config.auth.sessionSecret = "";
  try {
    return await graphFor();
  } finally {
    config.auth.sessionSecret = vorher;
  }
}

const PROD_GRAPH = await graphFor();
const LEAN_GRAPH = await graphOhneSitzungsgeheimnis();

const keysOf = (graph) => new Set(graph.map((route) => routeKey(route.method, route.path)));
const PROD_KEYS = keysOf(PROD_GRAPH);

const WEB_LOGIN_PROOF = [
  "GET /api/self-service/state",
  "GET /api/admin/tenants",
  "GET /api/portal/state",
  "POST /webhooks/stripe",
];

const ROUTE_FINGERPRINT = [
  "DELETE /mcp",
  "GET /.well-known/oauth-protected-resource",
  "GET /.well-known/oauth-protected-resource/mcp",
  "GET /.well-known/openai-apps-challenge",
  "GET /.well-known/security.txt",
  "GET /account",
  "GET /admin",
  "GET /api/admin/deploy-info",
  "GET /api/admin/tenants",
  "GET /api/admin/wuensche",
  "GET /api/billing/platform-costs",
  "GET /api/calls/:id",
  "GET /api/calls/:id/consult",
  "GET /api/minutenverbrauch",
  "GET /api/plans",
  "GET /api/portal/state",
  "GET /api/self-service/billing/return",
  "GET /api/self-service/billing/status",
  "GET /api/self-service/billing/subscription",
  "GET /api/self-service/billing/subscription/upgrade-preview",
  "GET /api/self-service/state",
  "GET /api/state",
  "GET /api/tenant-data/export",
  "GET /api/widerruf/angaben",
  "GET /app/*",
  "GET /auth/callback",
  "GET /auth/login",
  "GET /dashboard",
  "GET /healthz",
  "GET /intern/anrufe-laufend",
  "GET /intern/anrufpause",
  "GET /intern/status",
  "GET /login",
  "GET /mcp",
  "GET /portal",
  "GET /sign-in",
  "GET /signin",
  "GET /tenant.html",
  "GET /voice/tts/:token",
  "POST /api/admin/tenants/:id/approve",
  "POST /api/admin/tenants/:id/suspend",
  "POST /api/admin/wuensche/:id/loeschen",
  "POST /api/calls",
  "POST /api/calls/:id/cancel",
  "POST /api/calls/:id/consult/answer",
  "POST /api/cookie-consent",
  "POST /api/feedback",
  "POST /api/inbox/poll",
  "POST /api/onboard",
  "POST /api/onboard/retry",
  "POST /api/self-service/billing/checkout-bereit",
  "POST /api/self-service/billing/checkout-session",
  "POST /api/self-service/billing/minute-packs",
  "POST /api/self-service/billing/payment-method",
  "POST /api/self-service/billing/payment-method/confirm",
  "POST /api/self-service/billing/subscription/abort-upgrade",
  "POST /api/self-service/billing/subscription/cancel",
  "POST /api/self-service/billing/subscription/downgrade",
  "POST /api/self-service/billing/subscription/keep-pro",
  "POST /api/self-service/billing/subscription/resume",
  "POST /api/self-service/billing/subscription/upgrade",
  "POST /api/self-service/konto-email",
  "POST /api/self-service/private-number/confirm",
  "POST /api/self-service/private-number/connect",
  "POST /api/self-service/private-number/remove",
  "POST /api/self-service/settings",
  "POST /api/widerruf",
  "POST /api/widerruf/rueckgaengig",
  "POST /api/wunsch",
  "POST /auth/logout",
  "POST /intern/anrufpause",
  "POST /intern/probe/mcp",
  "POST /mcp",
  "POST /voice/el-bein",
  "POST /voice/el-rueckfall",
  "POST /voice/incoming",
  "POST /voice/status",
  "POST /voice/vorspann",
  "POST /webhooks/elevenlabs/consult",
  "POST /webhooks/elevenlabs/init",
  "POST /webhooks/elevenlabs/lookup",
  "POST /webhooks/elevenlabs/meldungen",
  "POST /webhooks/stripe",
];

test("Routen-Inventar: der gepruefte Graph ist der Produktions-Graph (Web-Login-Block gemountet)", () => {
  for (const key of WEB_LOGIN_PROOF) {
    assert.ok(
      PROD_KEYS.has(key),
      `${key} fehlt im geprueften Graph. Entweder ist der pg-Schalter wirkungslos ` +
        "geworden, oder guardedBoot hat den Web-Login-Block verschluckt - in beiden " +
        "Faellen prueft dieser Test nicht mehr, was er zu pruefen vorgibt.",
    );
  }
});

test("Routen-Inventar: jede Route hat Auth, steht in der Oeffentlich-Liste oder ist gemeldete Gate-Restarbeit", () => {
  const unprotected = PROD_GRAPH.filter(
    (route) => classifyRoute(route) === ROUTE_CLASS.UNPROTECTED,
  ).map((route) => routeKey(route.method, route.path));
  assert.deepEqual(
    unprotected,
    [],
    "Diese Routen tragen keine Auth-Middleware und sind in src/kundenkonto/route-policy.js nirgends " +
      "eingeordnet. Entweder eine Auth-Middleware davorsetzen oder den Eintrag mit " +
      "Begruendung ergaenzen (Absolute Regel 3).",
  );
});

test("Routen-Inventar: keine verwaisten Eintraege in Oeffentlich-Liste und Gate-Restliste", () => {
  const stale = [...PUBLIC_ROUTES, ...GATE_ONLY_ROUTES]
    .map((entry) => routeKey(entry.method, entry.path))
    .filter((key) => !PROD_KEYS.has(key));
  assert.deepEqual(
    stale,
    [],
    "Diese Eintraege in src/kundenkonto/route-policy.js zeigen auf Routen, die es nicht mehr gibt. " +
      "Eine verwaiste Ausnahme ist eine Ausnahme, die beim naechsten gleichnamigen " +
      "Endpunkt still wieder greift - loeschen.",
  );
});

test("Routen-Inventar: jede Ausnahme in der Oeffentlich-Liste traegt eine Begruendung", () => {
  const ohneBegruendung = PUBLIC_ROUTES.filter(
    ({ reason }) => typeof reason !== "string" || reason.trim() === "",
  ).map((entry) => routeKey(entry.method, entry.path));
  assert.deepEqual(ohneBegruendung, []);
});

test("Routen-Inventar: Kasse öffnen und Kaufknopf gelten als öffentlich, weil Besucher ohne Konto sie benutzen", () => {
  for (const path of ["/api/self-service/billing/checkout-session", "/api/self-service/billing/checkout-bereit"]) {
    const route = PROD_GRAPH.find((eine) => routeKey(eine.method, eine.path) === routeKey("POST", path));
    assert.equal(classifyRoute(route), ROUTE_CLASS.PUBLIC, `${path} steht mit Grund in src/kundenkonto/route-policy.js und gilt nicht als angemeldet`);
  }
});

test("Routen-Inventar: die echte App gibt /intern/anrufe-laufend Konfiguration und Speicher mit", async (kontext) => {
  const vorher = config.auth.deployToken;
  config.auth.deployToken = DEPLOY_TOKEN;
  kontext.after(() => {
    config.auth.deployToken = vorher;
  });
  const deps = { ...inventoryDeps(), store: speicherMitEinemLaufendenAnruf() };
  const app = await buildAppFor(deps);
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  kontext.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const adresse = `http://127.0.0.1:${server.address().port}${ANRUFE_LAUFEND_PATH}`;
  const ohneToken = await withSilencedConsole(() => abrufMitFrist(adresse));
  assert.equal(ohneToken.status, HTTP_UNAUTHORIZED);
  assert.deepEqual(await ohneToken.json(), { error: "unauthorized" });
  const mitToken = await abrufMitFrist(adresse, {
    headers: { authorization: `Bearer ${DEPLOY_TOKEN}` },
  });
  assert.equal(mitToken.status, HTTP_OK);
  assert.deepEqual(await mitToken.json(), { laufend: 1 });
});

test("Routen-Inventar: der Routen-Fingerprint ist unveraendert", () => {
  assert.deepEqual(
    [...PROD_KEYS].sort(),
    ROUTE_FINGERPRINT,
    "Der Routenbestand hat sich geaendert. Das ist erlaubt - aber nur bewusst: Liste hier " +
      "nachziehen UND die neue/entfallene Route in src/kundenkonto/route-policy.js einordnen.",
  );
});

test("Routen-Inventar: die vier Auth-Middlewares sind benannte Funktionen und im Graph sichtbar", () => {
  const seen = new Set(PROD_GRAPH.flatMap((route) => route.handlerNames));
  for (const name of AUTH_MIDDLEWARE_NAMES) {
    assert.ok(
      seen.has(name),
      `${name} taucht in keiner Handler-Kette auf. Wurde die Middleware in eine anonyme ` +
        "Funktion umgewandelt, ist sie im Express-Stack '<anonymous>' - dann haelt dieser " +
        "Test jede damit geschuetzte Route faelschlich fuer ungeschuetzt.",
    );
  }
});

test("Routen-Inventar: eine unbekannte Route ohne Auth wird als ungeschuetzt gemeldet", () => {
  assert.equal(
    classifyRoute({ method: "GET", path: "/probe-unbekannt-12345", handlerNames: [] }),
    ROUTE_CLASS.UNPROTECTED,
  );
  assert.equal(
    classifyRoute({
      method: "GET",
      path: "/probe-unbekannt-12345",
      handlerNames: ["webAuthGateMiddleware"],
    }),
    ROUTE_CLASS.AUTH,
  );
});

test("Routen-Inventar: ohne Sitzungsgeheimnis fehlt der Web-Login-Block (der Graph-Schalter wirkt)", () => {
  const leanKeys = keysOf(LEAN_GRAPH);
  for (const key of WEB_LOGIN_PROOF) {
    assert.ok(
      !leanKeys.has(key),
      `${key} existiert auch ohne pg-Backend. Dann ist die Positiv-Assertion oben ` +
        "wertlos, weil sie auch gegen den mageren Testgraph gruen waere.",
    );
  }
});

const OPERATOR_ROUTE_KEYS = [
  "GET /api/billing/platform-costs",
  "POST /api/onboard",
  "POST /api/onboard/retry",
  "GET /api/admin/deploy-info",
];

test("AUTH-P6-7: die Betreiber-Routen tragen webAuthGateMiddleware UND adminOnlyMiddleware", () => {
  const byKey = new Map(PROD_GRAPH.map((route) => [routeKey(route.method, route.path), route]));
  for (const key of OPERATOR_ROUTE_KEYS) {
    const route = byKey.get(key);
    assert.ok(route, `${key} fehlt im Produktions-Graph`);
    assert.ok(
      route.handlerNames.includes("webAuthGateMiddleware"),
      `${key}: webAuthGateMiddleware fehlt in der Handler-Kette (${route.handlerNames.join(",")})`,
    );
    assert.ok(
      route.handlerNames.includes("adminOnlyMiddleware"),
      `${key}: adminOnlyMiddleware fehlt in der Handler-Kette (${route.handlerNames.join(",")})`,
    );
  }
});

function pruefeOhneBetreiberRouten(routen) {
  const keys = keysOf(routen);
  assert.ok(keys.has("GET /healthz"), "ohne Routen im Graph prueft dieser Test nichts");
  assert.deepEqual(OPERATOR_ROUTE_KEYS.filter((key) => keys.has(key)), []);
}

test("AUTH-P6-8 mit pg: ohne Sitzungsgeheimnis sind die Betreiber-Routen gar nicht gemountet", async (kontext) => {
  const vorher = config.auth.sessionSecret;
  config.auth.sessionSecret = "";
  kontext.after(() => {
    config.auth.sessionSecret = vorher;
  });
  pruefeOhneBetreiberRouten(await graphFor());
});

test("AUTH-P6-8 mit pg: scheitert der Web-Login beim Start, sind die Betreiber-Routen gar nicht gemountet", async () => {
  const deps = {
    ...inventoryDeps(),
    createPortalRunner: async () => {
      throw new Error("Portal nicht erreichbar");
    },
  };
  pruefeOhneBetreiberRouten(collectRoutes(await buildAppFor(deps)));
});

const STATUS_PATH = "/intern/status";
const STATUS_TOKEN = "s".repeat(DEPLOY_TOKEN_MIN_LENGTH);

test("Routen-Inventar: die echte App gibt /intern/status Konfiguration und Speicher mit", async (kontext) => {
  const vorherigerSchluessel = config.auth.statusToken;
  config.auth.statusToken = STATUS_TOKEN;
  kontext.after(() => {
    config.auth.statusToken = vorherigerSchluessel;
  });
  const { oeffneFassadeAufTestdatenbank } = await import("../pg-helpers.js");
  const { speicher } = await oeffneFassadeAufTestdatenbank();
  const app = await buildAppFor({ ...inventoryDeps(), store: speicher });
  const [ohneSchluessel, mitSchluessel] = await mitRoutenServer(app, async (basis) => [
    await withSilencedConsole(() => abrufMitFrist(`${basis}${STATUS_PATH}`)),
    await abrufMitFrist(`${basis}${STATUS_PATH}`, {
      headers: { authorization: `Bearer ${STATUS_TOKEN}` },
    }),
  ]);
  assert.equal(ohneSchluessel.status, HTTP_UNAUTHORIZED);
  assert.deepEqual(await ohneSchluessel.json(), { error: "unauthorized" });
  assert.equal(mitSchluessel.status, HTTP_OK);
  assert.deepEqual(ohneGrenzwerte(await mitSchluessel.json()), {
    datenbank: true,
    commit: config.server.deployedCommit,
    instanz: config.telemetry.telemetryInstanceId,
    telnyxSignaturSchluessel: "fehlt",
    webhooksAbgewiesen: 0,
    anrufeUeberHoechstdauer: 0,
  });
});
