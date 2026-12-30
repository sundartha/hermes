import assert from "node:assert/strict";
import { test } from "node:test";

import { fehlenderVerteiler } from "../../scripts/last/verteiler.mjs";

const DATENBANK = "postgresql://rolle:kennwort@dpg-staging123-a:5432/hermes_staging";
const VERTEILER = "postgresql://rolle:kennwort@dpg-staging123-a:6432/hermes_staging";
const VERTEILER_VON_AUSSEN = "postgresql://rolle:kennwort@dpg-staging123-a.frankfurt-postgres.render.com:6432/hermes_staging";
const VERTEILER_EINER_ANDEREN = "postgresql://rolle:kennwort@dpg-andere456-a:6432/hermes_staging";

for (const [fall, verteiler] of [
  ["dieselbe Datenbank nennt", VERTEILER],
  ["dieselbe Datenbank mit ihrem Rechnernamen von außen nennt", VERTEILER_VON_AUSSEN],
]) {
  test(`Verbindungsverteiler: ist er an der Datenbank an und die Adresse am Dienst, die ${fall}, fehlt nichts`, () => {
    assert.equal(fehlenderVerteiler({ connectionPool: "pgbouncer", verteiler, datenbank: DATENBANK }), undefined);
  });
}

for (const [fall, angaben, grund] of [
  ["ist er an der Datenbank aus", { connectionPool: "none" }, /connectionPool/],
  ["nennt Render für die Datenbank keinen", { connectionPool: undefined }, /connectionPool/],
  ["ist er an der Datenbank aus und fehlt auch seine Adresse", { connectionPool: "none", verteiler: undefined }, /connectionPool/],
  ["fehlt seine Adresse am Dienst", { verteiler: undefined }, /DATABASE_POOLER_URL/],
  ["ist seine Adresse am Dienst leer", { verteiler: "" }, /DATABASE_POOLER_URL/],
  ["ist seine Adresse am Dienst keine Adresse", { verteiler: "kaputt" }, /DATABASE_POOLER_URL/],
  ["gehört seine Adresse zu einer anderen Datenbank", { verteiler: VERTEILER_EINER_ANDEREN }, /DATABASE_POOLER_URL/],
  ["nennen beide Adressen keine Datenbank bei Render", { verteiler: "kaputt", datenbank: "kaputt" }, /DATABASE_/],
]) {
  test(`Verbindungsverteiler: ${fall}, nennt der Grund diesen Teil`, () => {
    assert.match(String(fehlenderVerteiler({ connectionPool: "pgbouncer", verteiler: VERTEILER, datenbank: DATENBANK, ...angaben })), grund);
  });
}
