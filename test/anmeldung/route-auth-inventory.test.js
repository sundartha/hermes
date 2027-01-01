import { after, test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "fs";
import os from "os";
import path from "path";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { importNachKonfiguration } from "../gemeinsam/umgebung-import.js";
import { kundeKommtVomTestSelbst } from "../helpers/mandant-aufloesen.js";

const TEMP_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "route-auth-inventory-"));

const [
  { config },
  { GATE_ONLY_ROUTES, PUBLIC_ROUTES, ROUTE_CLASS, classifyRoute, routeKey },
  { SESSION_COOKIE_NAME, makeAccounts, makeSessions, signValue },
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
  () => import("../../src/kundenkonto/web-auth.js"),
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

const PROD_GRAPH = await graphFor();

const keysOf = (graph) => new Set(graph.map((route) => routeKey(route.method, route.path)));
const PROD_KEYS = keysOf(PROD_GRAPH);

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
  "POST /api/self-service/billing/checkout-pruefung",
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

test("Routen-Inventar: jede Route verlangt selbst eine Anmeldung oder steht mit Grund in der Oeffentlich-Liste", () => {
  const unprotected = PROD_GRAPH.filter(
    (route) => ![ROUTE_CLASS.AUTH, ROUTE_CLASS.PUBLIC].includes(classifyRoute(route)),
  ).map((route) => routeKey(route.method, route.path));
  assert.deepEqual(
    unprotected,
    [],
    "Diese Routen tragen keine Auth-Middleware und stehen nicht in PUBLIC_ROUTES in " +
      "src/kundenkonto/route-policy.js. Entweder eine Auth-Middleware davorsetzen oder den Eintrag mit " +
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

test("Routen-Inventar: der Routen-Fingerprint ist unveraendert", () => {
  assert.deepEqual(
    [...PROD_KEYS].sort(),
    ROUTE_FINGERPRINT,
    "Der Routenbestand hat sich geaendert. Das ist erlaubt - aber nur bewusst: Liste hier " +
      "nachziehen UND die neue/entfallene Route in src/kundenkonto/route-policy.js einordnen.",
  );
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

const OPERATOR_ROUTE_KEYS = [
  "GET /api/billing/platform-costs",
  "POST /api/onboard",
  "POST /api/onboard/retry",
  "GET /api/admin/deploy-info",
];

const { makePgTestStore } = await import("../pg-helpers.js");
const { runner } = await makePgTestStore();

async function cookieEinesKunden() {
  const accounts = makeAccounts(runner);
  await accounts.upsertOnFirstLogin({ sub: "kunde-p67", email: "kunde-p67@example.test" });
  await accounts.setStatus("t_kunde-p67", "active");
  const { id } = await makeSessions(runner).create({ sub: "kunde-p67", tenantId: "t_kunde-p67", ttlSeconds: 3600 });
  return `${SESSION_COOKIE_NAME}=${encodeURIComponent(signValue(id, config.auth.sessionSecret))}`;
}

const echteApp = (await buildAppFor({ ...inventoryDeps(), createPortalRunner: async () => runner })).listen(0, "127.0.0.1");
await once(echteApp, "listening");
after(() => {
  echteApp.closeAllConnections();
  echteApp.close();
});

async function betreiberAntworten(headers) {
  const ergebnis = {};
  for (const route of OPERATOR_ROUTE_KEYS) {
    const [method, pfad] = route.split(" ");
    const antwort = await withSilencedConsole(() => abrufMitFrist(`http://127.0.0.1:${echteApp.address().port}${pfad}`, { method, headers }));
    ergebnis[route] = [antwort.status, await antwort.json()];
  }
  return ergebnis;
}

test("AUTH-P6-7: ein Besucher ohne Sitzung bekommt auf jeder Betreiber-Route 401", async () => {
  assert.deepEqual(await betreiberAntworten({}), {
    "GET /api/billing/platform-costs": [401, { error: "unauthorized" }],
    "POST /api/onboard": [401, { error: "unauthorized" }],
    "POST /api/onboard/retry": [401, { error: "unauthorized" }],
    "GET /api/admin/deploy-info": [401, { error: "unauthorized" }],
  });
});

test("AUTH-P6-7: ein angemeldeter Kunde, der kein Admin ist, bekommt auf jeder Betreiber-Route 403", async () => {
  assert.deepEqual(await betreiberAntworten({ cookie: await cookieEinesKunden() }), {
    "GET /api/billing/platform-costs": [403, { error: "forbidden" }],
    "POST /api/onboard": [403, { error: "forbidden" }],
    "POST /api/onboard/retry": [403, { error: "forbidden" }],
    "GET /api/admin/deploy-info": [403, { error: "forbidden" }],
  });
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
