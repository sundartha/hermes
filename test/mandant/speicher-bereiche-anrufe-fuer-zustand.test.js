import assert from "node:assert/strict";
import { test } from "node:test";

import { oeffneFassadeAufPglite } from "../pg-helpers.js";

const {
  speicher: { speicherBereiche },
} = await oeffneFassadeAufPglite();

const DREI = [{ id: "c1" }, { id: "c2" }, { id: "c3" }];
const PUNKTE = [{ id: "a1", callId: "c1" }];
const MELDUNGEN = [{ id: "n1", callId: "c2" }];

function zustandAnrufeVon(speicher) {
  const { zustandAnrufe } = speicherBereiche(speicher);
  assert.equal(
    typeof zustandAnrufe.auszugFuerZustand,
    "function",
    "der Zustand liest Anrufe, Action Items und Meldungen ueber auszugFuerZustand",
  );
  return zustandAnrufe;
}

const auszugAus = ({ calls, actionItems, notifications }) => ({ calls, actionItems, notifications });

test("auszugFuerZustand: gelesener Auszug wird mit der Anzahl der Anrufe abgefragt und auf das Limit gekuerzt", async () => {
  const aufrufe = [];
  const speicher = {
    exportTenantDataGelesen: async (...args) => {
      aufrufe.push(args);
      return { calls: DREI, actionItems: PUNKTE, notifications: MELDUNGEN };
    },
    exportTenantData: async () => {
      throw new Error("der Zwischenstand darf fuer den Zustand nicht gelesen werden");
    },
  };
  const auszug = await zustandAnrufeVon(speicher).auszugFuerZustand("t_a", 2);
  assert.deepEqual(aufrufe, [["t_a", { anrufe: 2 }]], "genau eine gedeckelte Lesung");
  assert.deepEqual(
    auszugAus(auszug),
    { calls: [{ id: "c1" }, { id: "c2" }], actionItems: PUNKTE, notifications: MELDUNGEN },
    "Anrufe, Action Items und Meldungen stammen aus derselben Lesung",
  );
});

test("auszugFuerZustand: ohne gelesenen Auszug zaehlt der volle Export und wird auf das Limit gekuerzt", async () => {
  const aufrufe = [];
  const speicher = {
    exportTenantData: async (...args) => {
      aufrufe.push(args);
      return { calls: DREI, actionItems: PUNKTE, notifications: MELDUNGEN };
    },
  };
  const auszug = await zustandAnrufeVon(speicher).auszugFuerZustand("t_a", 1);
  assert.deepEqual(aufrufe, [["t_a"]]);
  assert.deepEqual(auszugAus(auszug), {
    calls: [{ id: "c1" }],
    actionItems: PUNKTE,
    notifications: MELDUNGEN,
  });
});
