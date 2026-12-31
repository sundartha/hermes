import assert from "node:assert/strict";
import { test } from "node:test";

import { laufendeAdresse } from "../../src/utils/eingang.ts";

const DIREKT = "postgres://a:x@db:5432/hermes";
const VERTEILER = "postgres://a:x@db:6432/hermes";

for (const { fall, databaseUrl, poolerUrl, erwartet } of [
  { fall: "Fehlt die Verteileradresse", databaseUrl: DIREKT, poolerUrl: undefined, erwartet: "postgres://a:x@db:5432/hermes" },
  { fall: "Ist die Verteileradresse leer", databaseUrl: DIREKT, poolerUrl: "", erwartet: "postgres://a:x@db:5432/hermes" },
  { fall: "Ist die Verteileradresse gesetzt", databaseUrl: DIREKT, poolerUrl: VERTEILER, erwartet: "postgres://a:x@db:6432/hermes" },
  { fall: "Nennt DATABASE_URL keinen Port", databaseUrl: "postgres://a:x@db/hermes", poolerUrl: VERTEILER, erwartet: "postgres://a:x@db:6432/hermes" },
  { fall: "Zeigt DATABASE_URL auf die Datenbank des Lasttests", databaseUrl: "postgres://a:x@db:5432/hermes_last", poolerUrl: VERTEILER, erwartet: "postgres://a:x@db:6432/hermes_last" },
  {
    fall: "Gehört die Verteileradresse nach einer Wiederherstellung noch zur alten Datenbank",
    databaseUrl: "postgres://a:x@neu:5432/hermes?sslmode=require",
    poolerUrl: "postgres://b:y@alt:6432/andere",
    erwartet: "postgres://a:x@neu:6432/hermes?sslmode=require",
  },
  { fall: "Fehlt DATABASE_URL", databaseUrl: "", poolerUrl: VERTEILER, erwartet: "" },
]) {
  test(`${fall}, arbeitet Hermes im Betrieb mit ${erwartet || "keiner Datenbank"}`, () => {
    assert.equal(laufendeAdresse({ databaseUrl, poolerUrl }), erwartet);
  });
}

for (const { fall, poolerUrl } of [
  { fall: "ist unlesbar", poolerUrl: "verteiler 6432" },
  { fall: "nennt keinen Port", poolerUrl: "postgres://a:x@db/hermes" },
]) {
  test(`Die Verteileradresse ${fall}: Hermes arbeitet nicht weiter und nennt die Einstellung DATABASE_POOLER_URL`, () => {
    assert.throws(() => laufendeAdresse({ databaseUrl: DIREKT, poolerUrl }), { message: "fehlt/ungueltig: DATABASE_POOLER_URL" });
  });
}
