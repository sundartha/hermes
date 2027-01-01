import { test } from "node:test";
import assert from "node:assert/strict";

import {
  ApiError,
  AUTH_STATE,
  CALL_DIRECTION,
  agentInfo,
  callCounterparty,
  callStatusKind,
  callSummary,
  callsFrom,
  counterpartyNumber,
  fetchBillingStatus,
  fetchTenantState,
  isAgentTurn,
  logout,
  loadAuthState,
  NUMBER_STATUS,
  numberPlaceholderText,
  numberPollDelayMs,
  transcriptFrom,
} from "../src/lib/api.js";
import { withLang } from "./lang-helper.js";
import { getLang } from "../src/lib/i18n.js";
import { NUMBER_DISPLAY_STATUS } from "../../../src/begriffe/eingang.ts";

const SATZ_WIRD_EINGERICHTET_EN = "Your number is being set up.";
const SATZ_GESCHEITERT_EN = "We couldn't set up your number. We're on it and will get back to you.";

function stubFetch(responder) {
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (path, options) => {
    calls.push({ path, options });
    return responder(path, options);
  };
  return { calls, restore: () => (globalThis.fetch = original) };
}

function fakeResponse({ ok, status, json }) {
  return {
    ok,
    status,
    json: async () => json,
  };
}

test("fetchTenantState gibt JSON bei 200 zurueck und ruft same-origin ohne Auth-Header", async () => {
  const payload = { agent: { number: "+49123", owner: "Alex" } };
  const f = stubFetch(() => fakeResponse({ ok: true, status: 200, json: payload }));
  try {
    const data = await fetchTenantState();
    assert.deepEqual(data, payload);
    assert.equal(f.calls.length, 1);
    const { path, options } = f.calls[0];
    assert.equal(path, `/api/self-service/state?sprache=${getLang()}`, "der Zustand wird in der Sprache der Seite abgefragt");
    assert.equal(options.credentials, "same-origin");
    assert.equal(options.method, "GET");
    assert.equal(options.headers.Authorization, undefined);
  } finally {
    f.restore();
  }
});

for (const lang of ["de", "en"]) {
  test(`fetchBillingStatus fragt den Zahlungsstatus in der Sprache der Seite ab (${lang})`, async () => {
    const payload = { statusLine: "Beendet · Keine Nummer", planSlug: null };
    const fetchStub = stubFetch(() => fakeResponse({ ok: true, status: 200, json: payload }));
    try {
      let data;
      await withLangAsync(lang, async () => {
        data = await fetchBillingStatus();
      });
      assert.deepEqual(data, payload);
      assert.equal(fetchStub.calls.length, 1);
      const [{ path, options }] = fetchStub.calls;
      assert.equal(
        path,
        `/api/self-service/billing/status?sprache=${lang}`,
        "der Zahlungsstatus wird mit ?sprache=<Seitensprache> abgefragt, sonst kommt die Statuszeile immer englisch",
      );
      assert.equal(options.credentials, "same-origin");
    } finally {
      fetchStub.restore();
    }
  });
}

async function withLangAsync(lang, fn) {
  const had = Object.prototype.hasOwnProperty.call(globalThis, "localStorage");
  const original = globalThis.localStorage;
  globalThis.localStorage = { getItem: () => lang };
  try {
    await fn();
  } finally {
    if (had) globalThis.localStorage = original;
    else delete globalThis.localStorage;
  }
}

test("apiRequest wirft ApiError mit Status bei non-2xx", async () => {
  const f = stubFetch(() => fakeResponse({ ok: false, status: 500, json: {} }));
  try {
    await assert.rejects(fetchTenantState(), (err) => {
      assert.ok(err instanceof ApiError);
      assert.equal(err.status, 500);
      return true;
    });
  } finally {
    f.restore();
  }
});

test("logout schickt POST /auth/logout same-origin und liefert null bei 204", async () => {
  const f = stubFetch(() =>
    fakeResponse({
      ok: true,
      status: 204,
      json: () => {
        throw new Error("204 hat keinen Body");
      },
    }),
  );
  try {
    const result = await logout();
    assert.equal(result, null);
    const { path, options } = f.calls[0];
    assert.equal(path, "/auth/logout");
    assert.equal(options.method, "POST");
    assert.equal(options.credentials, "same-origin");
  } finally {
    f.restore();
  }
});

test("logout schickt POST /auth/logout same-origin und liefert logoutUrl bei 200+WorkOS-Session", async () => {
  const f = stubFetch(() =>
    fakeResponse({
      ok: true,
      status: 200,
      json: {
        logoutUrl: "https://api.workos.com/user_management/sessions/logout?session_id=sess_abc",
      },
    }),
  );
  try {
    const url = await logout();
    assert.equal(url, "https://api.workos.com/user_management/sessions/logout?session_id=sess_abc");
    const { path, options } = f.calls[0];
    assert.equal(path, "/auth/logout");
    assert.equal(options.method, "POST");
    assert.equal(options.credentials, "same-origin");
  } finally {
    f.restore();
  }
});

test("loadAuthState -> AUTHENTICATED mit Daten bei 200", async () => {
  const payload = { agent: { number: "+49123", owner: "Alex" } };
  const f = stubFetch(() => fakeResponse({ ok: true, status: 200, json: payload }));
  try {
    const result = await loadAuthState();
    assert.equal(result.state, AUTH_STATE.AUTHENTICATED);
    assert.deepEqual(result.data, payload);
  } finally {
    f.restore();
  }
});

test("loadAuthState -> ANONYMOUS bei 401", async () => {
  const f = stubFetch(() => fakeResponse({ ok: false, status: 401, json: {} }));
  try {
    const result = await loadAuthState();
    assert.equal(result.state, AUTH_STATE.ANONYMOUS);
    assert.equal(result.data, null);
  } finally {
    f.restore();
  }
});

test("loadAuthState -> PENDING bei 403", async () => {
  const f = stubFetch(() => fakeResponse({ ok: false, status: 403, json: {} }));
  try {
    const result = await loadAuthState();
    assert.equal(result.state, AUTH_STATE.PENDING);
    assert.equal(result.data, null);
  } finally {
    f.restore();
  }
});

test("loadAuthState -> ERROR bei 5xx und bei Netzwerkfehler", async () => {
  const f1 = stubFetch(() => fakeResponse({ ok: false, status: 503, json: {} }));
  try {
    assert.equal((await loadAuthState()).state, AUTH_STATE.ERROR);
  } finally {
    f1.restore();
  }

  const f2 = stubFetch(() => {
    throw new TypeError("network down");
  });
  try {
    assert.equal((await loadAuthState()).state, AUTH_STATE.ERROR);
  } finally {
    f2.restore();
  }
});

test("agentInfo liefert leere Strings bei fehlendem data oder agent", () => {
  const leer = { number: "", owner: "", numberStatus: "", numberStatusText: "", numberCountry: "" };
  assert.deepEqual(agentInfo(undefined), leer);
  assert.deepEqual(agentInfo(null), leer);
  assert.deepEqual(agentInfo({}), leer);
});

test("agentInfo faengt leere/null-Felder als leere Strings ab", () => {
  assert.deepEqual(agentInfo({ agent: { number: "", owner: null, numberStatus: null } }), {
    number: "",
    owner: "",
    numberStatus: "",
    numberStatusText: "",
    numberCountry: "",
  });
});

test("agentInfo reicht befuellte Felder unveraendert durch (inkl. numberStatus)", () => {
  assert.deepEqual(
    agentInfo({ agent: { number: "+49123", owner: "Alex", numberStatus: "active", numberCountry: "US" } }),
    {
      number: "+49123",
      owner: "Alex",
      numberStatus: "active",
      numberStatusText: "",
      numberCountry: "US",
    },
  );
  assert.deepEqual(
    agentInfo({
      agent: { number: "", owner: "Alex", numberStatus: "failed", numberStatusText: SATZ_GESCHEITERT_EN },
    }),
    {
      number: "",
      owner: "Alex",
      numberStatus: "failed",
      numberStatusText: SATZ_GESCHEITERT_EN,
      numberCountry: "",
    },
  );
});

test("numberPlaceholderText: zeigt den Satz des Servers zur Nummer, sonst eigenen Text je numberStatus", () => {
  assert.equal(
    numberPlaceholderText({ agent: { numberStatus: "provisioning", numberStatusText: SATZ_WIRD_EINGERICHTET_EN } }),
    SATZ_WIRD_EINGERICHTET_EN,
    "wird eingerichtet: das Web zeigt agent.numberStatusText",
  );
  assert.equal(
    numberPlaceholderText({ agent: { numberStatus: "failed", numberStatusText: SATZ_GESCHEITERT_EN } }),
    SATZ_GESCHEITERT_EN,
    "gescheitert: das Web zeigt agent.numberStatusText",
  );
  assert.equal(
    numberPlaceholderText({ agent: { numberStatus: "provisioning" } }),
    SATZ_WIRD_EINGERICHTET_EN,
    "ohne Satz vom Server fällt das Web auf denselben Wortlaut zurück",
  );
  withLang("de", () => {
    assert.equal(numberPlaceholderText({ agent: { numberStatus: "provisioning" } }), "Deine Nummer wird eingerichtet.");
  });
  assert.equal(
    numberPlaceholderText({ agent: { numberStatus: "active" } }),
    "No number assigned yet",
  );
  assert.equal(
    numberPlaceholderText({ agent: { numberStatus: "none" } }),
    "No number assigned yet",
  );
  assert.equal(numberPlaceholderText(undefined), "No number assigned yet");
});

test("NUMBER_STATUS spiegelt NUMBER_DISPLAY_STATUS (kein Drift)", () => {
  assert.deepEqual(NUMBER_STATUS, NUMBER_DISPLAY_STATUS);
});

const WAITING_FOR_CALL = { stand: "wartet", nummer: null };
const ACTIVE_NUMBER = { number: "+14155550123", numberStatus: "active" };
const NUMBER_COMING = { numberStatus: "provisioning" };
const LAST_TRY_IN_TEN_MINUTES = 150;
const FOUR_SECONDS = 4000;
const HALF_A_MINUTE = 30_000;

for (const [situation, zustand, agent, handyFenster, attempt, expected] of [
  ["Hermes wartet auf den Anruf des Kunden", "aktiv", ACTIVE_NUMBER, WAITING_FOR_CALL, 1, FOUR_SECONDS],
  ["Hermes wartet seit fast zehn Minuten auf den Anruf", "aktiv", ACTIVE_NUMBER, WAITING_FOR_CALL, LAST_TRY_IN_TEN_MINUTES, FOUR_SECONDS],
  ["Das Abo ist beendet, das Fenster aber noch offen", "beendet", ACTIVE_NUMBER, WAITING_FOR_CALL, 1, FOUR_SECONDS],
  ["Nichts steht aus", "aktiv", ACTIVE_NUMBER, null, 1, null],
  ["Die Hermes-Nummer kommt noch", "aktiv", NUMBER_COMING, null, 1, FOUR_SECONDS],
  ["Die Hermes-Nummer kommt schon lange nicht", "aktiv", NUMBER_COMING, null, LAST_TRY_IN_TEN_MINUTES, HALF_A_MINUTE],
]) {
  test(`Abstand bis zum nächsten Nachfragen: ${situation} → ${expected} ms`, () => {
    assert.equal(numberPollDelayMs({ subscription: { zustand }, agent, handyFenster }, attempt), expected);
  });
}

test("callsFrom: leere Liste bei fehlenden/null Feldern", () => {
  for (const input of [undefined, null, {}, { calls: null }, { calls: "x" }]) {
    assert.deepEqual(callsFrom(input), []);
  }
  const calls = [{ direction: "inbound" }];
  assert.equal(callsFrom({ calls }), calls);
});

test("callCounterparty: outbound -> to, inbound -> from, fehlend -> leer", () => {
  assert.equal(
    callCounterparty({ direction: CALL_DIRECTION.OUTBOUND, to: "+491", from: "+492" }),
    "+491",
  );
  assert.equal(
    callCounterparty({ direction: CALL_DIRECTION.INBOUND, to: "+491", from: "+492" }),
    "+492",
  );
  assert.equal(callCounterparty({ direction: CALL_DIRECTION.OUTBOUND }), "");
  assert.equal(callCounterparty(null), "");
});

for (const { direction, to, from, number } of [
  { direction: "outbound", to: "+493023125117", from: "+14155550123", number: "+493023125117" },
  { direction: "inbound", to: "+14155550123", from: "+493023125315", number: "+493023125315" },
  { direction: "inbound", to: "+14155550123", from: "+49 171 392-0012", number: "+491713920012" },
  { direction: "inbound", to: "+14155550123", from: null, number: "" },
  { direction: "inbound", to: "+14155550123", from: "anonymous", number: "" },
  { direction: "inbound", to: "+14155550123", from: "unbekannt", number: "" },
  { direction: "inbound", to: "+14155550123", from: "Restricted", number: "" },
]) {
  test(`Nummer der Gegenseite (${direction}, von ${from} an ${to}): Der Kunde sieht ${number ? `die Nummer ${number}` : "keine Nummer"}`, () => {
    assert.equal(counterpartyNumber({ direction, to, from }).replace(/[\s()/-]/g, ""), number);
  });
}

test("callStatusKind: ein unbekannter oder fehlender Status gilt als gescheitert", () => {
  for (const status of ["active", "completed", "cancelled", "failed"]) assert.equal(callStatusKind({ status }), status);
  for (const call of [{ status: "weird" }, {}, null]) assert.equal(callStatusKind(call), "failed");
});

test("transcriptFrom: leere Liste bei fehlendem/kein Array-Transkript", () => {
  assert.deepEqual(transcriptFrom({}), []);
  assert.deepEqual(transcriptFrom(null), []);
  assert.deepEqual(transcriptFrom({ transcript: "x" }), []);
  const transcript = [{ role: "agent", text: "Hallo", at: "2026-06-23T09:00:00.000Z" }];
  assert.equal(transcriptFrom({ transcript }), transcript);
});

test("isAgentTurn: nur die Rolle agent ist Hermes, alles andere das Gegenüber", () => {
  assert.equal(isAgentTurn({ role: "agent" }), true);
  for (const turn of [{ role: "caller" }, { role: "weird" }, null]) assert.equal(isAgentTurn(turn), false);
});

test("callSummary: nur ein echter String zaehlt, sonst leer", () => {
  assert.equal(callSummary({ summary: "Termin bestaetigt" }), "Termin bestaetigt");
  assert.equal(callSummary({ summary: null }), "");
  assert.equal(callSummary({}), "");
  assert.equal(callSummary(null), "");
});
