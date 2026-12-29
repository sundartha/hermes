import assert from "node:assert/strict";
import { test } from "node:test";

import { DIENSTE } from "../last/grafana-welt.js";
import { zeige } from "./dashboard-ansicht.js";
import { sendetVon } from "./hermes-reihen.js";

const VERBINDUNGEN = "Belegte Datenbankverbindungen";
const TRANSAKTION = "Älteste offene Transaktion";

function server(instanz, { belegt, grenze, aeltesteS }) {
  const { stand } = sendetVon(DIENSTE.produktion, instanz);
  return [
    ...stand("hermes_db_connections_used", {}, belegt),
    ...stand("hermes_db_connections_limit", {}, grenze),
    ...stand("hermes_db_transaction_oldest_age_seconds", {}, aeltesteS),
  ];
}

const EIN_SERVER = server("a", { belegt: 40, grenze: 100, aeltesteS: 90 });
const ZWEI_SERVER = [...EIN_SERVER, ...server("b", { belegt: 40, grenze: 100, aeltesteS: 90 })];

for (const { wer, reihen } of [
  { wer: "Meldet ein Server", reihen: EIN_SERVER },
  { wer: "Melden zwei Server derselben Datenbank denselben Stand von", reihen: ZWEI_SERVER },
]) {
  test(`${wer} 40 von 100 Verbindungen, zeigt „${VERBINDUNGEN}“ 40 belegt und die Grenze 100`, async () => {
    assert.deepEqual(await zeige(VERBINDUNGEN, { umgebung: "Produktion", reihen }), { belegt: 40, Grenze: 100 });
  });

  test(`${wer} 90 Sekunden, zeigt „${TRANSAKTION}“ eine Linie mit 90`, async () => {
    assert.deepEqual(Object.values(await zeige(TRANSAKTION, { umgebung: "Produktion", reihen })), [90]);
  });
}
