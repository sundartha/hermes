import { test } from "node:test";
import assert from "node:assert/strict";
import { ausgelieferteWidgets } from "./hilfe-7235-widgets.js";
import { findChrome } from "./widget-im-rahmen.js";
import { CALL_ID, DONE_BINDING, bedieneAnruffolge } from "./widget-anruffolge-attrappe.mjs";
import { connect, launch } from "./widget-ladezeit-messen.mjs";

const SKIP = findChrome() ? false : "kein Chromium gefunden (CHROME_BIN setzen)";
const chrome = findChrome();
const OPTIONS = { skip: SKIP, timeout: 120000 };
const BREITEN = [280, 360, 598];
const SPRACHEN = ["de", "fr", "en"];
const TEMPO = 0.05;
const RAND_TOLERANZ = 0.5;
const LANGER_GRUND = `no-answer:${"Haftpflichtversicherungsvertragsänderung".repeat(8)}`;

function szenario(sprache, breite, ergebnis) {
  return {
    locale: sprache,
    inhaltssprache: sprache,
    erwartet: sprache,
    breite,
    waehlenS: 1,
    gespraechS: 1,
    zeilen: [],
    ergebnis: { status: "completed", failure_reason: null, objective_achieved: true, ...ergebnis },
  };
}

const MESSUNG = `(() => {
  const doc = document.getElementById("f").contentDocument;
  const kasten = (el) => { const r = el.getBoundingClientRect(); return { links: r.left, rechts: r.right, oben: r.top, unten: r.bottom }; };
  const zeilen = {};
  for (const el of doc.querySelectorAll("[data-row]")) {
    const wert = el.querySelector(".row-v, [data-mcp], [data-failure-display]");
    const beschriftung = el.querySelector(".row-k") || el.firstElementChild;
    zeilen[el.getAttribute("data-row")] = { sichtbar: el.style.display !== "none", wert: wert ? kasten(wert) : null, beschriftung: beschriftung ? kasten(beschriftung) : null, abgeschnitten: wert ? wert.scrollWidth > wert.clientWidth : false };
  }
  return JSON.stringify({ karte: kasten(doc.querySelector(".w") || doc.querySelector(".card")), zeilen });
})()`;

async function oeffneSitzung() {
  const browser = launch(chrome);
  const client = connect(await browser.endpoint);
  await client.opened;
  return {
    client,
    async schliesse() {
      await browser.stop(client.send);
      client.close();
    },
  };
}

async function messe(html, szenarioWahl, geteilt) {
  const konfig = { szenario: szenarioWahl, tempo: TEMPO, uhrNachAbgehoben: "weiter", callId: CALL_ID };
  const server = bedieneAnruffolge(html, konfig);
  const port = await server.listening;
  const sitzung = geteilt || (await oeffneSitzung());
  let targetId;
  try {
    const { send, nextBinding } = sitzung.client;
    ({ targetId } = await send("Target.createTarget", { url: "about:blank" }));
    const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
    await send("Runtime.enable", {}, sessionId);
    await send("Runtime.addBinding", { name: DONE_BINDING }, sessionId);
    const done = nextBinding();
    await send("Page.navigate", { url: `http://127.0.0.1:${port}/` }, sessionId);
    await done;
    const { result } = await send("Runtime.evaluate", { expression: MESSUNG, returnByValue: true }, sessionId);
    return JSON.parse(result.value);
  } finally {
    if (geteilt) await geteilt.client.send("Target.closeTarget", { targetId });
    else await sitzung.schliesse();
    server.close();
  }
}

test("Fehlgeschlagener Anruf: die Grund-Zeile bleibt in jeder Sprache und Breite im Rahmen unter ihrer Beschriftung", OPTIONS, async () => {
  const { call } = await ausgelieferteWidgets();
  const befunde = [];
  const sitzung = await oeffneSitzung();
  try {
    for (const sprache of SPRACHEN) {
      for (const breite of BREITEN) {
        const messung = await messe(call, szenario(sprache, breite, { status: "failed", failure_reason: LANGER_GRUND, objective_achieved: false, result_summary: null }), sitzung);
        const wo = `${sprache} ${breite}px`;
        const { sichtbar, wert, beschriftung, abgeschnitten } = messung.zeilen.failure;
        if (!sichtbar) befunde.push(`${wo}: Grund nicht sichtbar`);
        if (wert.rechts > messung.karte.rechts + RAND_TOLERANZ) befunde.push(`${wo}: Grund ragt rechts über die Karte`);
        if (abgeschnitten) befunde.push(`${wo}: Grund ist abgeschnitten`);
        if (wert.links < beschriftung.rechts - RAND_TOLERANZ) befunde.push(`${wo}: Grund steht nicht neben der Beschriftung`);
      }
    }
  } finally {
    await sitzung.schliesse();
  }
  assert.deepEqual(befunde, []);
});
