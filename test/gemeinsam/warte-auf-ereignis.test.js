import assert from "node:assert/strict";
import { test } from "node:test";

import { startServer } from "../helpers.js";
import { warteBis } from "../pg-helpers.js";
import { abrufMitFrist } from "./antwortfrist.mjs";
import { starteAnbieterServer } from "./anbieter-attrappe.mjs";
import { starteBetterStackAttrappe } from "./better-stack-attrappe.mjs";
import { echteDatenbank } from "./echtes-postgres.js";
import { pgStartUmgebung } from "./pg-start-umgebung.js";

const ZEITGRENZE_MS = 120_000;

test("warte-auf-ereignis: eine Logzeile des Testservers meldet das Ereignis log", { timeout: ZEITGRENZE_MS }, async (t) => {
  const db = await echteDatenbank(t);
  if (!db) return;
  const srv = await startServer({ env: pgStartUmgebung(db.adresse) });
  try {
    const arten = [];
    srv.ereignisse.on("aenderung", (art) => arten.push(art));
    srv.child.stdout.emit("data", "Zeile");
    assert.deepEqual(arten, ["log"]);
    assert.ok(srv.stdout.endsWith("Zeile"));
  } finally {
    await srv.stop();
  }
});

test("warte-auf-ereignis: die Better-Stack-Attrappe meldet jede eingegangene Meldung als Ereignis", { timeout: ZEITGRENZE_MS }, async (t) => {
  const eingang = await starteBetterStackAttrappe();
  try {
    const gesehen = [];
    eingang.ereignisse.on("aenderung", () => gesehen.push(eingang.meldungen.length));
    const antwort = await abrufMitFrist(eingang.url, {
      method: "POST",
      body: JSON.stringify({ incident: { id: "a", status: "alert" }, text: "t" }),
    });
    assert.equal(antwort.status, 200);
    await warteBis(t, { quellen: [eingang.ereignisse] }, () => gesehen.length === 1);
    assert.deepEqual(gesehen, [1]);
  } finally {
    await eingang.close();
  }
});

test("warte-auf-ereignis: die Anbieter-Attrappe meldet jede vermerkte Anfrage als Ereignis", { timeout: ZEITGRENZE_MS }, async (t) => {
  const anbieter = await starteAnbieterServer(({ req, body, res, vermerke }) => {
    vermerke({ pfad: req.url, koerper: body });
    res.writeHead(200).end();
  });
  try {
    const gesehen = [];
    anbieter.ereignisse.on("aenderung", () => gesehen.push(anbieter.anfragen.length));
    const antwort = await abrufMitFrist(`${anbieter.url}/v2/messages`, { method: "POST", body: "x" });
    assert.equal(antwort.status, 200);
    await warteBis(t, { quellen: [anbieter.ereignisse] }, () => gesehen.length === 1);
    assert.deepEqual(gesehen, [1]);
  } finally {
    await anbieter.close();
  }
});
