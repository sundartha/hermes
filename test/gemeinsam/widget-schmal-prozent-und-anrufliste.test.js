import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";

import { registerTools } from "../../src/mcp/mcp-tools.js";
import { STATUSFELDER } from "../helpers/statusfelder.js";
import { mitTexterzeugung } from "../helpers/texterzeugung.js";
import { ausgelieferteWidgets } from "./hilfe-7235-widgets.js";
import { LANGE_GEGENSTELLE, LANGE_ZUSAMMENFASSUNG } from "./widget-designregeln.mjs";
import { findChrome } from "./widget-im-rahmen.js";
import { OHNE_CHROMIUM, zeigeKarten } from "./widget-schmal-messen.mjs";

const chrome = findChrome();
const OPTIONS = { skip: chrome ? false : OHNE_CHROMIUM, timeout: 180000 };
const WIDGETS = await ausgelieferteWidgets();
const BREITEN = [320, 420];
const SCHEMATA = ["light", "dark"];
const SPRACHE = "en";
const RAND_TOLERANZ = 1;

const ZUSAMMENFASSUNG = "Terminvereinbarung Zahnarztpraxis Donaudampfschifffahrtsgesellschaft bestätigt";
const GEGENSTELLE = "Gemeinschaftspraxis Kieferorthopädie Mustermann";

function werkzeuge() {
  const handler = new Map();
  registerTools(
    { registerTool: (name, _konfig, fn) => handler.set(name, fn), registerResource() {} },
    mitTexterzeugung({ identity: null, scopedTenant: "tenant-schmal", language: SPRACHE }),
  );
  return handler;
}

async function mitGateway(antwort, fn) {
  const server = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(antwort));
  });
  await new Promise((fertig) => server.listen(0, "127.0.0.1", fertig));
  const vorher = process.env.GATEWAY_URL;
  process.env.GATEWAY_URL = `http://127.0.0.1:${String(server.address().port)}`;
  try {
    return await fn();
  } finally {
    if (vorher === undefined) delete process.env.GATEWAY_URL;
    else process.env.GATEWAY_URL = vorher;
    server.closeAllConnections();
    await new Promise((fertig) => server.close(fertig));
  }
}

async function werkzeugergebnis(werkzeug, gatewayAntwort) {
  const ergebnis = await mitGateway(gatewayAntwort, () => werkzeuge().get(werkzeug)({ language: SPRACHE }));
  assert.notEqual(ergebnis.isError, true, `${werkzeug} antwortet ohne Fehler: ${JSON.stringify(ergebnis.content)}`);
  return { content: ergebnis.content, structuredContent: ergebnis.structuredContent, _meta: { ...ergebnis._meta, "hermes/locale": SPRACHE } };
}

function statusMitNutzung(prozent) {
  return werkzeugergebnis("get_agent_status", {
    agent: { number: "+4930123456", owner: "Antonio" },
    usage: { calls: 19, planUsagePercent: prozent, callsThisMonth: 3 },
    settings: { allowSummaries: true, allowPersonalData: false, allowBankData: false },
    ...STATUSFELDER,
  });
}

function anrufMit(nr, { gegenstelle, zusammenfassung }) {
  return {
    id: `call_schmal_${String(nr)}`,
    direction: "outbound",
    to: gegenstelle,
    from: "+4930123456",
    status: "completed",
    startedAt: `2026-11-2${String(nr)}T10:00:00Z`,
    summary: zusammenfassung,
    result: { reached: "person", counterpartyAnswer: null, nextSteps: [] },
    transcript: [],
  };
}

function anrufliste(anrufe) {
  return werkzeugergebnis("list_calls", { calls: anrufe.map((anruf, i) => anrufMit(i + 1, anruf)) });
}

async function messeJeBreiteUndSchema(html, ergebnis, messung) {
  const faelle = BREITEN.flatMap((breite) => SCHEMATA.map((schema) => ({ html, breite, theme: schema, geraet: schema, werkzeugergebnis: ergebnis })));
  const gemessen = await zeigeKarten(chrome, faelle, messung);
  return faelle.map((fall, i) => ({ fall: `${String(fall.breite)} px, ${fall.theme}`, ...gemessen[i] }));
}

const PROZENT_ZEILE = `(doc) => {
  const b = doc.querySelector(".nutzung .zahl b");
  const zahl = doc.querySelector('[data-mcp="planUsagePercent"]');
  const proz = doc.querySelector(".nutzung .proz");
  const oberkanten = (knoten, ab, bis) => {
    const r = doc.createRange();
    r.setStart(knoten, ab);
    r.setEnd(knoten, bis);
    return [...r.getClientRects()].filter((k) => k.width > 0).map((k) => Math.round(k.top));
  };
  const zahlText = zahl.firstChild;
  const prozText = proz.firstChild;
  const prozZeichen = prozText.data.indexOf("%");
  return {
    text: b.textContent.replace(/\\s+/g, " ").trim(),
    sichtbar: doc.defaultView.getComputedStyle(proz).display !== "none",
    zahl: oberkanten(zahlText, 0, zahlText.data.length),
    prozent: prozZeichen < 0 ? [] : oberkanten(prozText, prozZeichen, prozZeichen + 1),
  };
}`;

for (const prozent of [42, 100]) {
  test(`#8785 H2 K1: liefert get_agent_status planUsagePercent ${String(prozent)}, stehen „${String(prozent)} %“ bei 320 und 420 px in einer Zeile`, OPTIONS, async () => {
    const gemessen = await messeJeBreiteUndSchema(WIDGETS["agent-status"], await statusMitNutzung(prozent), PROZENT_ZEILE);
    for (const m of gemessen) {
      assert.equal(m.text, `${String(prozent)} %`, `${m.fall}: die Statuskarte zeigt die Nutzung „${String(prozent)} %“`);
      assert.ok(m.sichtbar, `${m.fall}: das Prozentzeichen ist sichtbar`);
    }
    const getrennt = gemessen
      .filter((m) => new Set([...m.zahl, ...m.prozent]).size !== 1)
      .map((m) => `${m.fall}: Zahl auf Zeilenoberkante ${m.zahl.join("/")}, „%“ auf ${m.prozent.join("/")}`);
    assert.deepEqual(getrennt, [], `„${String(prozent)} %“ bricht nicht um, Zahl und Prozentzeichen stehen in derselben Zeile`);
  });
}

const WOERTER_DER_LISTE = `(doc) => {
  const fenster = doc.defaultView;
  const zeilen = [...doc.querySelectorAll(".liste .row")];
  const karte = doc.querySelector(".w").getBoundingClientRect();
  const woerter = [];
  const zeiten = [];
  const ueberlauf = [];
  for (const zeile of zeilen) {
    const zeilenKasten = zeile.getBoundingClientRect();
    const zeilenStil = fenster.getComputedStyle(zeile);
    const zeilenRechts = zeilenKasten.right - parseFloat(zeilenStil.paddingRight) - parseFloat(zeilenStil.borderRightWidth);
    const zelle = (name) => zeile.querySelector('[data-field="' + name + '"]');
    for (const name of ["counterparty", "result_summary"]) {
      const z = zelle(name);
      if (!z || !z.firstChild) continue;
      const platz = zeilenRechts - z.getBoundingClientRect().left;
      const knoten = z.firstChild;
      for (const treffer of knoten.data.matchAll(/\\S+/g)) {
        const r = doc.createRange();
        r.setStart(knoten, treffer.index);
        r.setEnd(knoten, treffer.index + treffer[0].length);
        const messer = doc.createElement("span");
        messer.style.cssText = "position:absolute;visibility:hidden;white-space:nowrap";
        messer.textContent = treffer[0];
        z.appendChild(messer);
        const breite = messer.getBoundingClientRect().width;
        messer.remove();
        const stuecke = [...r.getClientRects()].filter((k) => k.width > 0);
        woerter.push({ feld: name, wort: treffer[0], breite: Math.round(breite), platz: Math.round(platz), stuecke: stuecke.length });
        for (const k of stuecke) if (k.right > karte.right + ${String(RAND_TOLERANZ)} || k.left < karte.left - ${String(RAND_TOLERANZ)}) ueberlauf.push({ feld: name, wort: treffer[0], rechts: Math.round(k.right), karte: Math.round(karte.right) });
      }
    }
    const zeit = zelle("startedAt");
    if (zeit && zeit.firstChild) {
      const r = doc.createRange();
      r.selectNodeContents(zeit);
      const oben = new Set([...r.getClientRects()].filter((k) => k.width > 0).map((k) => Math.round(k.top)));
      const zk = zeit.getBoundingClientRect();
      const ueberdeckt = ["counterparty", "result_summary"].filter((name) => {
        const z = zelle(name);
        if (!z || fenster.getComputedStyle(z).display === "none") return false;
        const k = z.getBoundingClientRect();
        return zk.left < k.right - 0.5 && k.left < zk.right - 0.5 && zk.top < k.bottom - 0.5 && k.top < zk.bottom - 0.5;
      });
      zeiten.push({ text: zeit.textContent, zeilen: oben.size, ueberdeckt });
    }
  }
  return { zeilen: zeilen.length, woerter, zeiten, ueberlauf };
}`;

async function listeGemessen(anrufe) {
  return messeJeBreiteUndSchema(WIDGETS.calls, await anrufliste(anrufe), WOERTER_DER_LISTE);
}

test("#8785 H2 K2: list_calls mit langen Wörtern in Zusammenfassung und Gegenstelle – kein Wort, das neben den Kreis passt, wird bei 320 und 420 px mitten getrennt", OPTIONS, async () => {
  const gemessen = await listeGemessen([{ gegenstelle: GEGENSTELLE, zusammenfassung: ZUSAMMENFASSUNG }]);
  for (const m of gemessen) {
    assert.equal(m.zeilen, 1, `${m.fall}: die Liste zeigt den einen Anruf`);
    const gezeigt = m.woerter.filter(({ feld }) => feld === "result_summary").map(({ wort }) => wort);
    assert.deepEqual(gezeigt, ZUSAMMENFASSUNG.split(" "), `${m.fall}: die Liste zeigt die Zusammenfassung`);
  }
  const getrennt = gemessen.flatMap((m) =>
    m.woerter
      .filter((w) => w.breite <= w.platz && w.stuecke !== 1)
      .map((w) => `${m.fall}: ${w.feld} „${w.wort}“ (${String(w.breite)} px breit, ${String(w.platz)} px Platz) steht in ${String(w.stuecke)} Stücken`),
  );
  assert.deepEqual(getrennt, [], "Wörter, die neben dem Kreis Platz haben, stehen ganz in einer Zeile");
});

test("#8785 H2 K3: die Zeit des Anrufs steht bei 320 und 420 px ganz in einer Zeile und überdeckt Gegenstelle und Zusammenfassung nicht", OPTIONS, async () => {
  const gemessen = await listeGemessen([
    { gegenstelle: GEGENSTELLE, zusammenfassung: ZUSAMMENFASSUNG },
    { gegenstelle: LANGE_GEGENSTELLE, zusammenfassung: LANGE_ZUSAMMENFASSUNG },
  ]);
  const falsch = gemessen.flatMap((m) => {
    if (m.zeiten.length !== 2) return [`${m.fall}: ${String(m.zeiten.length)} von 2 Zeiten angezeigt`];
    return m.zeiten
      .filter((z) => z.zeilen !== 1 || z.ueberdeckt.length > 0)
      .map((z) => `${m.fall}: Zeit „${z.text}“ auf ${String(z.zeilen)} Zeilen, überdeckt ${z.ueberdeckt.join(", ") || "nichts"}`);
  });
  assert.deepEqual(falsch, [], "die Zeit steht ganz in einer Zeile, ohne Name oder Text zu überdecken");
});

test("#8785 H2 K4: ein Wort, breiter als die ganze Spalte, läuft bei 320 und 420 px nicht über die Karte hinaus", OPTIONS, async () => {
  const gemessen = await listeGemessen([{ gegenstelle: LANGE_GEGENSTELLE, zusammenfassung: LANGE_ZUSAMMENFASSUNG }]);
  for (const m of gemessen) {
    assert.ok(
      m.woerter.some((w) => w.breite > w.platz),
      `${m.fall}: die Probe enthält ein Wort, das breiter ist als die Spalte (${JSON.stringify(m.woerter.map((w) => [w.wort, w.breite, w.platz]))})`,
    );
  }
  const ueber = gemessen.flatMap((m) => m.ueberlauf.map((u) => `${m.fall}: ${u.feld} „${u.wort}“ endet bei ${String(u.rechts)} px, die Karte bei ${String(u.karte)} px`));
  assert.deepEqual(ueber, [], "zu lange Wörter brechen um, statt über den Kartenrand zu laufen");
});
