import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { AUTH_STATE } from "../src/lib/api.js";
import { CANCEL_URL } from "../src/lib/routes.js";
import {
  CANCEL_INTENT_HASH,
  CANCEL_INTENT_STEP,
  cancelIntentStep,
  clearCancelIntent,
  pendingCancelIntent,
  rememberCancelIntent,
} from "../src/lib/cancel-intent.js";

const WEB_ROOT = fileURLToPath(new URL("..", import.meta.url));
const read = (path) => readFileSync(join(WEB_ROOT, path), "utf8");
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

test("Kuendigungs-Auftrag: jeder Link der Website zeigt auf den Anker der App-Shell", () => {
  assert.ok(CANCEL_URL.endsWith(`/app${CANCEL_INTENT_HASH}`));
  for (const path of [
    "src/pages/index.astro",
    "src/layouts/Hermes.astro",
    "src/components/site/CancelInfo.astro",
  ]) {
    const source = read(path);
    assert.ok(source.includes("CANCEL_URL"), `${path} fuehrt nicht zur Kuendigung im Kundenbereich`);
    assert.ok(!source.includes('data-legal-open="cancel"'), `${path} oeffnet noch den Reiter`);
  }
});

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

test("Kuendigungs-Auftrag: offener Auftrag blendet Laden und \"Sign in required\" aus", () => {
  const island = read("src/components/app/BillingIsland.astro");
  const shell = read("src/pages/app/index.astro");
  assert.ok(island.includes("dataset.cancelIntent"), "die Insel setzt den Schleier nicht");
  assert.match(shell, /html\[data-cancel-intent\] #region-loading/);
  assert.match(shell, /html\[data-cancel-intent\] #region-anonymous/);
});

test("Kuendigungs-Auftrag: Fruehschleier steht vor dem ersten Bild und hebt sich selbst auf", () => {
  const island = read("src/components/app/BillingIsland.astro");
  const shell = read("src/pages/app/index.astro");
  const layout = read("src/layouts/App.astro");
  const veil = read("public/cancel-veil.js");
  assert.ok(layout.includes('<slot name="head" />'));
  assert.ok(shell.includes('<script slot="head" src={CANCEL_VEIL_SRC}></script>'));
  assert.ok(shell.includes('const CANCEL_VEIL_SRC = "/cancel-veil.js";'));
  assert.match(shell, /html\[data-cancel-arrival\] body\s*\{\s*visibility: hidden/);
  assert.ok(veil.includes(`location.hash !== "${CANCEL_INTENT_HASH}"`));
  assert.match(veil, /setTimeout\([\s\S]*removeAttribute\("data-cancel-arrival"\)[\s\S]*VEIL_MAX_MS\)/);
  const veilMs = Number(veil.match(/VEIL_MAX_MS = (\d+)/)[1]);
  const islandMs = Number(island.match(/INTENT_VEIL_MS = (\d+)/)[1]);
  assert.ok(veilMs > islandMs, "die Frist des Frueh-Schleiers muss laenger sein als die der Insel");
  assert.ok(island.includes('root.removeAttribute("data-cancel-arrival")'));
  assert.ok(island.includes("event.persisted && cancelIntent.pending"));
});
