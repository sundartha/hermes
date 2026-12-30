import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import express from "express";

import { registerPublicRoutes } from "../../src/app.js";
import { mitRoutenServer } from "../anrufe/routen-server.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "./antwortfrist.mjs";
import { konfigurationMit } from "./konfiguration-mit.js";

const CHALLENGE_PATH = "/.well-known/openai-apps-challenge";
const TOKEN = "e7-token-abc";
const TOKEN_MIT_LEERRAUM = ` ${TOKEN}\n`;
const HTTP_OK = 200;
const HTTP_NOT_FOUND = 404;
const GRENZE = Object.freeze({ timeout: 120_000 });
const CONFIG_HASH = /\[boot\] configHash=([a-f0-9]{64})/;

let mitToken;
let ohneToken;

before(async () => {
  [mitToken, ohneToken] = await Promise.all([
    starteHermesAufTestdatenbank({ env: { OPENAI_APPS_CHALLENGE_TOKEN: TOKEN_MIT_LEERRAUM } }),
    starteHermesAufTestdatenbank(),
  ]);
}, GRENZE);

after(() => Promise.all([mitToken?.stop(), ohneToken?.stop()]), GRENZE);

const challenge = (basis, optionen) => abrufMitFrist(`${basis}${CHALLENGE_PATH}`, optionen);

function configHash(srv) {
  const treffer = srv.stdout.match(CONFIG_HASH);
  assert.ok(treffer, "Boot-Log traegt keinen configHash");
  return treffer[1];
}

test("E7-T1: ein gesetzter Token kommt ohne Anmeldung als Klartext, genau und ohne umgebenden Leerraum", GRENZE, async () => {
  const res = await challenge(mitToken.localUrl);
  assert.equal(res.status, HTTP_OK);
  assert.equal(await res.text(), TOKEN);
  assert.match(res.headers.get("content-type"), /^text\/plain/);
  assert.equal(res.headers.get("www-authenticate"), null);
});

test("E7-T3: ohne Token antwortet die Route 404 und verraet nicht das Wort openai", GRENZE, async () => {
  const res = await challenge(ohneToken.localUrl);
  assert.equal(res.status, HTTP_NOT_FOUND);
  assert.ok(!(await res.text()).includes("openai"));
});

test("E7-T4: ein Token nur aus Leerzeichen gilt als nicht gesetzt, die Route antwortet 404", GRENZE, async () => {
  const { config } = await konfigurationMit(
    { OPENAI_APPS_CHALLENGE_TOKEN: "   " },
    () => import("../../src/config.ts?challenge-nur-leerzeichen"),
  );
  const router = express.Router();
  registerPublicRoutes({ app: router, config, store: {} });
  const status = await mitRoutenServer(router, async (basis) => (await challenge(basis)).status);
  assert.equal(status, HTTP_NOT_FOUND);
});

test("E7-T6: POST bei gesetztem Token antwortet 404 ohne den Token", GRENZE, async () => {
  const res = await challenge(mitToken.localUrl, { method: "POST" });
  assert.equal(res.status, HTTP_NOT_FOUND);
  assert.ok(!(await res.text()).includes(TOKEN));
});

test("E7-T7: der Token steht nie im Log", GRENZE, async () => {
  await (await challenge(mitToken.localUrl)).text();
  assert.ok(!mitToken.stdout.includes(TOKEN));
});

test("E7-T8: der configHash im Start-Log ist mit und ohne Token derselbe", GRENZE, () => {
  assert.equal(configHash(mitToken), configHash(ohneToken));
});
