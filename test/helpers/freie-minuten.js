import assert from "node:assert/strict";

import { minutenJeTarif } from "../../src/konfiguration/minuten-je-tarif.ts";
import { umgebungMit } from "../../src/konfiguration/umgebung.ts";

const PERIODENBEGINN_2026_01_01_SEKUNDEN = 1_767_225_600;

export function kontingentAus(einstellungen) {
  const fehler = [];
  const kontingent = minutenJeTarif(einstellungen, umgebungMit(fehler, einstellungen));
  assert.deepEqual(fehler, [], "Hermes nimmt die Minuten-Einstellungen an");
  return kontingent;
}

export const KONTINGENT_JE_TARIF = Object.freeze(kontingentAus({ MINUTEN_STARTER: "30", MINUTEN_PRO: "120" }));

export function aboMitFreienMinuten() {
  return { planSlug: "starter", currentPeriodStart: PERIODENBEGINN_2026_01_01_SEKUNDEN, zustand: "aktiv" };
}

export const keineGebuchtenMinuten = async () => 0;
