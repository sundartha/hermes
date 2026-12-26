import { test } from "node:test";
import assert from "node:assert/strict";
import { AUTH_STATE } from "../src/lib/api.js";
import {
  CANCEL_INTENT_HASH,
  CANCEL_INTENT_STEP,
  cancelIntentStep,
  clearCancelIntent,
  pendingCancelIntent,
  rememberCancelIntent,
} from "../src/lib/cancel-intent.js";

const NOW = 1_790_000_000_000;
const MINUTE_MS = 60_000;
const TTL_MINUTES = 15;
const KUENDIGEN_IM_PORTAL = "/api/self-service/billing/portal?ziel=kuendigen";
const KUNDENPORTAL = "/api/self-service/billing/portal";
const KUNDENPORTAL_HASH = "#kundenportal";

function memoryStorage() {
  const map = new Map();
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
  };
}

const lockedStorage = {
  getItem() {
    throw new Error("SecurityError");
  },
  setItem() {
    throw new Error("SecurityError");
  },
  removeItem() {
    throw new Error("SecurityError");
  },
};

test("Kuendigungs-Auftrag: eingeloggt -> weiter auf den Kuendigungs-Direktlink im Kundenportal", () => {
  const intent = pendingCancelIntent({ hash: CANCEL_INTENT_HASH, storage: memoryStorage(), now: NOW });
  assert.deepEqual(
    intent,
    { pending: true, viaLogin: false, target: KUENDIGEN_IM_PORTAL },
    "der offene Auftrag aus #kuendigen fuehrt auf die Portal-Route mit ziel=kuendigen",
  );
  assert.equal(cancelIntentStep(AUTH_STATE.AUTHENTICATED, intent), CANCEL_INTENT_STEP.OPEN);
});

test("Kuendigungs-Auftrag: anonym -> Login, danach (gemerkt) weiter auf den Kuendigungs-Direktlink", () => {
  const storage = memoryStorage();
  const fromWebsite = pendingCancelIntent({ hash: CANCEL_INTENT_HASH, storage, now: NOW });
  assert.equal(cancelIntentStep(AUTH_STATE.ANONYMOUS, fromWebsite), CANCEL_INTENT_STEP.LOGIN);

  rememberCancelIntent(storage, NOW, fromWebsite.target);
  const afterLogin = pendingCancelIntent({ hash: "", storage, now: NOW + MINUTE_MS });
  assert.deepEqual(
    afterLogin,
    { pending: true, viaLogin: true, target: KUENDIGEN_IM_PORTAL },
    "nach dem Login fuehrt der gemerkte Auftrag auf die Portal-Route mit ziel=kuendigen",
  );
  assert.equal(cancelIntentStep(AUTH_STATE.AUTHENTICATED, afterLogin), CANCEL_INTENT_STEP.OPEN);
});

test("Kundenportal-Auftrag: eingeloggt -> #kundenportal fuehrt direkt auf die Portal-Route", () => {
  const intent = pendingCancelIntent({ hash: KUNDENPORTAL_HASH, storage: memoryStorage(), now: NOW });
  assert.deepEqual(
    intent,
    { pending: true, viaLogin: false, target: KUNDENPORTAL },
    "der Anker #kundenportal fuehrt auf /api/self-service/billing/portal",
  );
  assert.equal(cancelIntentStep(AUTH_STATE.AUTHENTICATED, intent), CANCEL_INTENT_STEP.OPEN);
});

test("Kundenportal-Auftrag: anonym -> Login, danach (gemerkt) weiter auf die Portal-Route", () => {
  const storage = memoryStorage();
  const fromMcp = pendingCancelIntent({ hash: KUNDENPORTAL_HASH, storage, now: NOW });
  assert.equal(cancelIntentStep(AUTH_STATE.ANONYMOUS, fromMcp), CANCEL_INTENT_STEP.LOGIN, "#kundenportal fuehrt nicht angemeldet zuerst zum Login");

  rememberCancelIntent(storage, NOW, fromMcp.target);
  const afterLogin = pendingCancelIntent({ hash: "", storage, now: NOW + MINUTE_MS });
  assert.deepEqual(
    afterLogin,
    { pending: true, viaLogin: true, target: KUNDENPORTAL },
    "das gemerkte Ziel #kundenportal uebersteht den Login und fuehrt auf die Portal-Route",
  );
  assert.equal(cancelIntentStep(AUTH_STATE.AUTHENTICATED, afterLogin), CANCEL_INTENT_STEP.OPEN);
});

test("Auftrag: ein gemerktes fremdes Ziel zaehlt nicht", () => {
  const storage = memoryStorage();
  rememberCancelIntent(storage, NOW, "https://fremd.example/");
  const afterLogin = pendingCancelIntent({ hash: "", storage, now: NOW + MINUTE_MS });
  assert.equal(afterLogin.pending, false, "nur die Portal-Route und der Kuendigungs-Direktlink sind Ziele eines Auftrags");
});

test("Kuendigungs-Auftrag: nach dem Login-Umweg immer noch anonym -> keine Login-Schleife", () => {
  const storage = memoryStorage();
  rememberCancelIntent(storage, NOW, KUENDIGEN_IM_PORTAL);
  const intent = pendingCancelIntent({ hash: "", storage, now: NOW + MINUTE_MS });
  assert.equal(cancelIntentStep(AUTH_STATE.ANONYMOUS, intent), CANCEL_INTENT_STEP.DROP);
});

test("Kuendigungs-Auftrag: wartet auf Freigabe -> verwerfen, Ladefehler -> stehen lassen", () => {
  const intent = { pending: true, viaLogin: false };
  assert.equal(cancelIntentStep(AUTH_STATE.PENDING, intent), CANCEL_INTENT_STEP.DROP);
  assert.equal(cancelIntentStep(AUTH_STATE.ERROR, intent), CANCEL_INTENT_STEP.NONE);
});

test("Kuendigungs-Auftrag: ohne Anker und ohne Merker passiert nichts", () => {
  const intent = pendingCancelIntent({ hash: "#abrechnung", storage: memoryStorage(), now: NOW });
  assert.equal(intent.pending, false);
  assert.equal(intent.viaLogin, false);
  assert.equal(cancelIntentStep(AUTH_STATE.AUTHENTICATED, intent), CANCEL_INTENT_STEP.NONE);
});

test("Kuendigungs-Auftrag: ein alter oder geloeschter Merker zaehlt nicht", () => {
  const storage = memoryStorage();
  rememberCancelIntent(storage, NOW, KUENDIGEN_IM_PORTAL);
  const later = NOW + (TTL_MINUTES + 1) * MINUTE_MS;
  assert.equal(pendingCancelIntent({ hash: "", storage, now: later }).pending, false);

  rememberCancelIntent(storage, NOW, KUENDIGEN_IM_PORTAL);
  clearCancelIntent(storage);
  assert.equal(pendingCancelIntent({ hash: "", storage, now: NOW }).pending, false);
});

test("Kuendigungs-Auftrag: gesperrter Speicher wirft nie, der Anker wirkt trotzdem", () => {
  assert.doesNotThrow(() => rememberCancelIntent(lockedStorage, NOW, KUENDIGEN_IM_PORTAL));
  assert.doesNotThrow(() => clearCancelIntent(lockedStorage));
  assert.equal(pendingCancelIntent({ hash: "", storage: lockedStorage, now: NOW }).pending, false);
  const intent = pendingCancelIntent({ hash: CANCEL_INTENT_HASH, storage: lockedStorage, now: NOW });
  assert.equal(cancelIntentStep(AUTH_STATE.AUTHENTICATED, intent), CANCEL_INTENT_STEP.OPEN);
});
