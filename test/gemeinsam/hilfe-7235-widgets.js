import vm from "node:vm";

import { legacySnapshotTestdatenbank } from "../mcp-draht-pfade.js";

const UI_AN = Object.freeze({ MCP_UI_ENABLED: "true" });
const WIDGET_AUS_URI = /^ui:\/\/hermes\/([^/]+)\//;
const SKRIPTBLOCK = /<script\b[^>]*>\n([\s\S]*?)\n[ \t]*<\/script\s*>/gi;

export async function ausgelieferteWidgets() {
  const { inhalte } = await legacySnapshotTestdatenbank(UI_AN, { ressourcen: true });
  return Object.fromEntries(
    Object.entries(inhalte).map(([uri, html]) => [WIDGET_AUS_URI.exec(uri)[1], html]),
  );
}

export function skriptbloecke(html) {
  return [...html.matchAll(SKRIPTBLOCK)].map(([, inhalt]) => inhalt);
}

const VORLETZTER = -2;

export function kartenSkript(html) {
  const skript = skriptbloecke(html).at(VORLETZTER);
  if (skript === undefined) throw new Error("die ausgelieferte Anrufkarte trägt ihr Skript direkt vor dem Skript der Brücke");
  return skript;
}

export function fluegelEngineAusKarte(html, fenster) {
  const karte = Object.create(fenster, {
    document: {
      value: Object.create(fenster.document, {
        documentElement: { value: { lang: "" } },
        readyState: { value: "complete" },
        querySelector: { value: () => null },
        querySelectorAll: { value: () => [] },
      }),
    },
    addEventListener: { value: () => {} },
  });
  karte.window = karte;
  vm.createContext(karte);
  vm.runInContext(kartenSkript(html), karte);
  return karte.HermesWingCanvas;
}
