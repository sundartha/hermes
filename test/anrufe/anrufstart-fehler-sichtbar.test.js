import assert from "node:assert/strict";
import { test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { warteBis } from "../pg-helpers.js";
import { starteAttrappe } from "./attrappen-server.js";
import { starteAnrufstartAttrappe } from "./elevenlabs-anrufstart-attrappe.js";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const HTTP_FEHLER = 500;
const HOST = "instanz-sichtbar.agent.test";
const ANRUF = { streamToken: "tok-s", from: "+4915112340001" };

function gegenstelle(status) {
  return starteAttrappe((req, res) => {
    let roh = "";
    req.on("data", (stueck) => (roh += stueck));
    req.on("end", () => {
      res.writeHead(status(roh), { "content-type": "application/json" });
      res.end("{}");
    });
  });
}

const post = async (url, koerper) => {
  const antwort = await abrufMitFrist(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(koerper),
  });
  await antwort.text();
  return antwort.status;
};

const waehle = (anbieter, callId, ende = "") =>
  post(`${anbieter.url}/v2/calls`, {
    command_id: `vorspann-${callId}${ende}`,
    webhook_url: `https://${HOST}/voice/vorspann?callId=${callId}`,
  });

async function aufgebaut(t, { status, leseAnruf }) {
  t.mock.method(console, "error", () => {});
  const instanz = await gegenstelle(status);
  const anbieter = await starteAnrufstartAttrappe({ t });
  t.after(async () => {
    await anbieter.schliessen();
    await instanz.close();
  });
  anbieter.verbinde({ host: HOST, url: instanz.url, agentId: "agent_s", leseAnruf });
  return anbieter;
}

const einFehler = (t, anbieter) => warteBis(t, { quellen: [anbieter.ereignisse] }, () => anbieter.fehler().length === 1);

const nimmAn = async (anbieter, callId) => {
  assert.equal(await waehle(anbieter, callId), HTTP_OK);
  assert.equal(await waehle(anbieter, callId, "-el"), HTTP_OK);
};

test("Annahme scheitert: Anruf und Schritt werden genannt", { timeout: ZEITGRENZE_MS }, async (t) => {
  const anbieter = await aufgebaut(t, { status: () => HTTP_FEHLER, leseAnruf: async () => ANRUF });
  assert.equal(await waehle(anbieter, "a1"), HTTP_OK);
  await einFehler(t, anbieter);
  assert.match(anbieter.fehler()[0], /^Anruf a1 Schritt Annahme: /);
});

test("Bindung scheitert, weil die Zeile nie lesbar wird: Schritt Bindung wird genannt", { timeout: ZEITGRENZE_MS }, async (t) => {
  const anbieter = await aufgebaut(t, {
    status: () => HTTP_OK,
    leseAnruf: async () => {
      throw new Error("zeile fehlt");
    },
  });
  await nimmAn(anbieter, "b1");
  await einFehler(t, anbieter);
  assert.equal(anbieter.fehler()[0], "Anruf b1 Schritt Bindung: zeile fehlt");
});

test("Ereignis nach der Bindung scheitert: Schritt Ereignis wird genannt", { timeout: ZEITGRENZE_MS }, async (t) => {
  const anbieter = await aufgebaut(t, {
    status: (roh) => (roh.includes("call.playback.ended") ? HTTP_FEHLER : HTTP_OK),
    leseAnruf: async () => ANRUF,
  });
  await nimmAn(anbieter, "e1");
  await einFehler(t, anbieter);
  assert.match(anbieter.fehler()[0], /^Anruf e1 Schritt Ereignis: /);
});

test("Auflegen scheitert: Schritt Auflegen wird genannt", { timeout: ZEITGRENZE_MS }, async (t) => {
  const anbieter = await aufgebaut(t, { status: () => HTTP_FEHLER, leseAnruf: async () => ANRUF });
  assert.equal(await post(`${anbieter.url}/v2/calls/cc_callee_h1/actions/hangup`, {}), HTTP_OK);
  await einFehler(t, anbieter);
  assert.match(anbieter.fehler()[0], /^Anruf h1 Schritt Auflegen: /);
});

test(
  "EL-Bein wird nie gewaehlt: Schritt EL-Wahl wird genannt",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const anbieter = await aufgebaut(t, { status: () => HTTP_OK, leseAnruf: async () => ANRUF });
    assert.equal(await waehle(anbieter, "w1"), HTTP_OK);
    await anbieter.schliessen();
    await einFehler(t, anbieter);
    assert.match(anbieter.fehler()[0], /^Anruf w1 Schritt EL-Wahl: /);
  },
);
