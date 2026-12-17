import { test } from "node:test";
import assert from "node:assert/strict";

import {
  ApiError,
  AUTH_STATE,
  agentInfo,
  cardStatus,
  fetchTenantState,
  isNumberProvisioning,
  logout,
  loadAuthState,
  NUMBER_POLL_MAX_ATTEMPTS,
  NUMBER_STATUS,
  numberPlaceholderText,
  numberSetupFeeFrom,
  shouldPollNumberStatus,
  startBillingSetupCheckout,
  startBillingCancel,
  startBillingResume,
  subscriptionFrom,
  addNewsletterRecipient,
  removeNewsletterRecipient,
} from "../src/lib/api.js";
import { withLang } from "./lang-helper.js";
import { getLang } from "../src/lib/i18n.js";
import { NUMBER_DISPLAY_STATUS } from "../../../src/store/views.ts";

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
  const leer = { number: "", owner: "", numberStatus: "", numberStatusText: "" };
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
  });
});

test("agentInfo reicht befuellte Felder unveraendert durch (inkl. numberStatus)", () => {
  assert.deepEqual(
    agentInfo({ agent: { number: "+49123", owner: "Alex", numberStatus: "active" } }),
    {
      number: "+49123",
      owner: "Alex",
      numberStatus: "active",
      numberStatusText: "",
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
    },
  );
});

test("isNumberProvisioning: true fuer requested/provisioning, false fuer active/none/fehlend", () => {
  assert.equal(isNumberProvisioning({ agent: { numberStatus: "provisioning" } }), true);
  assert.equal(isNumberProvisioning({ agent: { numberStatus: "requested" } }), true);
  assert.equal(isNumberProvisioning({ agent: { numberStatus: "active" } }), false);
  assert.equal(isNumberProvisioning({ agent: { numberStatus: "none" } }), false);
  assert.equal(isNumberProvisioning(undefined), false);
  assert.equal(isNumberProvisioning({}), false);
});

test("shouldPollNumberStatus: true nur bei AUTHENTICATED+provisioning innerhalb des Attempt-Deckels", () => {
  const provisioning = {
    state: AUTH_STATE.AUTHENTICATED,
    data: { agent: { numberStatus: "provisioning" } },
  };
  assert.equal(shouldPollNumberStatus(provisioning, 0), true);
  assert.equal(shouldPollNumberStatus(provisioning, NUMBER_POLL_MAX_ATTEMPTS - 1), true);
});

test("shouldPollNumberStatus: false sobald der Attempt-Deckel erreicht ist", () => {
  const provisioning = {
    state: AUTH_STATE.AUTHENTICATED,
    data: { agent: { numberStatus: "requested" } },
  };
  assert.equal(shouldPollNumberStatus(provisioning, NUMBER_POLL_MAX_ATTEMPTS), false);
});

test("shouldPollNumberStatus: false bei aufgeloester Nummer oder Nicht-Authenticated", () => {
  assert.equal(
    shouldPollNumberStatus(
      { state: AUTH_STATE.AUTHENTICATED, data: { agent: { numberStatus: "active" } } },
      0,
    ),
    false,
  );
  assert.equal(
    shouldPollNumberStatus(
      { state: AUTH_STATE.PENDING, data: { agent: { numberStatus: "provisioning" } } },
      0,
    ),
    false,
  );
  assert.equal(shouldPollNumberStatus({ state: AUTH_STATE.ANONYMOUS, data: null }, 0), false);
  assert.equal(shouldPollNumberStatus(undefined, 0), false);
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
  assert.equal(numberPlaceholderText({ agent: { numberStatus: "requested" } }), SATZ_WIRD_EINGERICHTET_EN);
  withLang("de", () => {
    assert.equal(numberPlaceholderText({ agent: { numberStatus: "provisioning" } }), "Deine Nummer wird eingerichtet.");
  });
  assert.equal(
    numberPlaceholderText({ agent: { numberStatus: "blocked" } }),
    "Number setup delayed — capacity limit reached",
  );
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

test("cardStatus: present=false, wenn hasCard fehlt (PAYMENT_ENABLED aus)", () => {
  assert.deepEqual(cardStatus(undefined), { present: false, hasCard: false });
  assert.deepEqual(cardStatus(null), { present: false, hasCard: false });
  assert.deepEqual(cardStatus({}), { present: false, hasCard: false });
  assert.deepEqual(cardStatus({ hasCard: "true" }), { present: false, hasCard: false });
  assert.deepEqual(cardStatus({ hasCard: 1 }), { present: false, hasCard: false });
  assert.deepEqual(cardStatus({ hasCard: null }), { present: false, hasCard: false });
});

test("cardStatus: present=true mit Boolean -> hasCard wird durchgereicht", () => {
  assert.deepEqual(cardStatus({ hasCard: false }), { present: true, hasCard: false });
  assert.deepEqual(cardStatus({ hasCard: true }), { present: true, hasCard: true });
});

test("startBillingSetupCheckout postet same-origin und liefert die Stripe-url", async () => {
  const f = stubFetch(() =>
    fakeResponse({
      ok: true,
      status: 200,
      json: { url: "https://checkout.stripe.com/c/pay/cs_test" },
    }),
  );
  try {
    const url = await startBillingSetupCheckout();
    assert.equal(url, "https://checkout.stripe.com/c/pay/cs_test");
    const { path, options } = f.calls[0];
    assert.equal(path, "/api/self-service/billing/setup-checkout");
    assert.equal(options.method, "POST");
    assert.equal(options.credentials, "same-origin");
    assert.equal(options.headers.Authorization, undefined);
  } finally {
    f.restore();
  }
});

test("startBillingSetupCheckout wirft ApiError bei non-2xx (z.B. 404 Payment aus)", async () => {
  const f = stubFetch(() => fakeResponse({ ok: false, status: 404, json: {} }));
  try {
    await assert.rejects(startBillingSetupCheckout(), (err) => {
      assert.ok(err instanceof ApiError);
      assert.equal(err.status, 404);
      return true;
    });
  } finally {
    f.restore();
  }
});

test("startBillingSetupCheckout wirft bei 200 ohne url-Feld", async () => {
  const f = stubFetch(() => fakeResponse({ ok: true, status: 200, json: {} }));
  try {
    await assert.rejects(startBillingSetupCheckout(), (err) => {
      assert.ok(err instanceof ApiError);
      return true;
    });
  } finally {
    f.restore();
  }
});

test("numberSetupFeeFrom: gueltige Cents -> {amountCents, currency}, Default-Waehrung eur", () => {
  assert.deepEqual(numberSetupFeeFrom({ numberSetupFeeCents: 500, currency: "eur" }), {
    amountCents: 500,
    currency: "eur",
  });
  assert.deepEqual(numberSetupFeeFrom({ numberSetupFeeCents: 500 }), {
    amountCents: 500,
    currency: "eur",
  });
});

test("numberSetupFeeFrom: fehlend/0/negativ/nicht-numerisch -> null", () => {
  assert.equal(numberSetupFeeFrom(undefined), null);
  assert.equal(numberSetupFeeFrom({}), null);
  assert.equal(numberSetupFeeFrom({ numberSetupFeeCents: 0 }), null);
  assert.equal(numberSetupFeeFrom({ numberSetupFeeCents: -5 }), null);
  assert.equal(numberSetupFeeFrom({ numberSetupFeeCents: "500" }), null);
});

test("subscriptionFrom: befuellte Felder inkl. cancelAtPeriodEnd unveraendert durch", () => {
  assert.deepEqual(
    subscriptionFrom({ subscription: { planSlug: "starter", currentPeriodEnd: 123, cancelAtPeriodEnd: true } }),
    { planSlug: "starter", currentPeriodEnd: 123, cancelAtPeriodEnd: true },
  );
});

test("subscriptionFrom: fehlendes Feld/fehlender Block -> neutrale Defaults, cancelAtPeriodEnd fail-closed false", () => {
  assert.deepEqual(subscriptionFrom(undefined), { planSlug: "", currentPeriodEnd: 0, cancelAtPeriodEnd: false });
  assert.deepEqual(subscriptionFrom({ subscription: { planSlug: "starter", currentPeriodEnd: 1 } }), {
    planSlug: "starter",
    currentPeriodEnd: 1,
    cancelAtPeriodEnd: false,
  });
});

test("startBillingCancel postet same-origin die Sprache der Seite, KEIN Authorization-Header", async () => {
  const f = stubFetch(() =>
    fakeResponse({ ok: true, status: 200, json: { cancelAtPeriodEnd: true, currentPeriodEnd: 123 } }),
  );
  try {
    const result = await startBillingCancel();
    assert.deepEqual(result, { cancelAtPeriodEnd: true, currentPeriodEnd: 123 });
    const { path, options } = f.calls[0];
    assert.equal(path, "/api/self-service/billing/cancel");
    assert.equal(options.method, "POST");
    assert.equal(options.credentials, "same-origin");
    assert.deepEqual(
      JSON.parse(options.body ?? "null"),
      { sprache: getLang() },
      "nur die Sprache der Seite -- Identitaet kommt aus der Session",
    );
    assert.equal(options.headers.Authorization, undefined);
  } finally {
    f.restore();
  }
});

test("startBillingCancel wirft ApiError bei non-2xx (409 no_subscription)", async () => {
  const f = stubFetch(() => fakeResponse({ ok: false, status: 409, json: { error: "no_subscription" } }));
  try {
    await assert.rejects(startBillingCancel(), (err) => {
      assert.ok(err instanceof ApiError);
      assert.equal(err.status, 409);
      assert.equal(err.code, "no_subscription");
      return true;
    });
  } finally {
    f.restore();
  }
});

test("startBillingResume postet same-origin ohne Body", async () => {
  const f = stubFetch(() =>
    fakeResponse({ ok: true, status: 200, json: { cancelAtPeriodEnd: false, currentPeriodEnd: 123 } }),
  );
  try {
    const result = await startBillingResume();
    assert.deepEqual(result, { cancelAtPeriodEnd: false, currentPeriodEnd: 123 });
    const { path, options } = f.calls[0];
    assert.equal(path, "/api/self-service/billing/resume");
    assert.equal(options.method, "POST");
    assert.equal(options.body, undefined);
  } finally {
    f.restore();
  }
});

test("addNewsletterRecipient postet {email, sprache} same-origin, KEIN Authorization-Header", async () => {
  const f = stubFetch(() => fakeResponse({ ok: true, status: 200, json: { ok: true, status: "pending" } }));
  try {
    const result = await addNewsletterRecipient("freund@example.test");
    assert.deepEqual(result, { ok: true, status: "pending" });
    const { path, options } = f.calls[0];
    assert.equal(path, "/api/self-service/newsletter-recipients");
    assert.equal(options.method, "POST");
    assert.equal(options.credentials, "same-origin");
    assert.deepEqual(
      JSON.parse(options.body),
      { email: "freund@example.test", sprache: getLang() },
      "die Sprache der Seite geht mit",
    );
    assert.equal(options.headers.Authorization, undefined);
  } finally {
    f.restore();
  }
});

test("addNewsletterRecipient wirft ApiError mit code bei 400 (z.B. duplicate)", async () => {
  const f = stubFetch(() => fakeResponse({ ok: false, status: 400, json: { error: "duplicate" } }));
  try {
    await assert.rejects(addNewsletterRecipient("x@example.test"), (err) => {
      assert.ok(err instanceof ApiError);
      assert.equal(err.status, 400);
      assert.equal(err.code, "duplicate");
      return true;
    });
  } finally {
    f.restore();
  }
});

test("removeNewsletterRecipient sendet DELETE {email} same-origin", async () => {
  const f = stubFetch(() => fakeResponse({ ok: true, status: 200, json: { ok: true, removed: true } }));
  try {
    const result = await removeNewsletterRecipient("freund@example.test");
    assert.deepEqual(result, { ok: true, removed: true });
    const { path, options } = f.calls[0];
    assert.equal(path, "/api/self-service/newsletter-recipients");
    assert.equal(options.method, "DELETE");
    assert.equal(options.credentials, "same-origin");
    assert.deepEqual(JSON.parse(options.body), { email: "freund@example.test" });
  } finally {
    f.restore();
  }
});

test("removeNewsletterRecipient wirft ApiError bei non-2xx", async () => {
  const f = stubFetch(() => fakeResponse({ ok: false, status: 401, json: {} }));
  try {
    await assert.rejects(removeNewsletterRecipient("x@example.test"), (err) => {
      assert.ok(err instanceof ApiError);
      assert.equal(err.status, 401);
      return true;
    });
  } finally {
    f.restore();
  }
});
