import assert from "node:assert/strict";
import { test } from "node:test";
import express from "express";

import { registerPublicRoutes } from "../../src/app.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { makePgTestStore } from "../pg-helpers.js";

const HTTP_OK = 200;
const HTTP_SERVICE_UNAVAILABLE = 503;
const POOL_STAU_MS = 300_000;
const MONOTONER_START_MS = 1000;
const WARTENDE_ANFRAGEN_IM_POOL = 1;

function lauschen(app) {
  return new Promise((resolve) => {
    const server = app.listen(0, "127.0.0.1", () => resolve(server));
  });
}

test("healthz-pool-stau-nach-monotoner-uhr: ein wartender Pool meldet erst nach 300 000 ms der monotonen Uhr den Schaden pool", async (t) => {
  let monoton = MONOTONER_START_MS;
  t.mock.method(performance, "now", () => monoton);
  const { store } = await makePgTestStore();
  store.poolZustand = () => ({ wartend: WARTENDE_ANFRAGEN_IM_POOL, offen: WARTENDE_ANFRAGEN_IM_POOL });
  const app = express();
  registerPublicRoutes({ app, config: withConfigNamespaces({}), store });
  const server = await lauschen(app);
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const healthz = () => abrufMitFrist(`http://127.0.0.1:${String(server.address().port)}/healthz`);

  assert.equal((await healthz()).status, HTTP_OK, "der Stau beginnt erst; vor Ablauf von poolStauMs ist Hermes gesund");
  monoton += POOL_STAU_MS;
  const antwort = await healthz();
  assert.equal(
    antwort.status,
    HTTP_SERVICE_UNAVAILABLE,
    "nach 300 000 ms der monotonen Uhr (poolStauMs in src/utils/healthz-route.js) meldet /healthz den Pool als gestaut",
  );
  assert.equal((await antwort.json()).schaden, "pool");
});
