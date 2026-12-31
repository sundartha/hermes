import assert from "node:assert/strict";
import { once } from "node:events";
import net from "node:net";
import { test } from "node:test";

import { hauptPoolOptionen, portalPoolOptionen } from "../../src/utils/pg-pool.ts";
import { PASSWORT_BEISPIEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { startServerExpectExit } from "../helpers.js";

async function lauschenderDienst(t) {
  const verbindungen = [];
  const dienst = net.createServer((socket) => {
    verbindungen.push(socket);
    socket.destroy();
  });
  dienst.listen(0, "127.0.0.1");
  await once(dienst, "listening");
  t.after(() => dienst.close());
  return { port: String(dienst.address().port), anzahl: () => verbindungen.length };
}

async function startOhneDatenbank(env) {
  try {
    return await startServerExpectExit({ env });
  } catch (fehler) {
    return { code: null, output: fehler.message };
  }
}

test("Fehlt DATABASE_URL, bricht Hermes den Start ab, nennt DATABASE_URL und verbindet sich nicht mit PGHOST", async (t) => {
  const standardDatenbank = await lauschenderDienst(t);
  const { code, output } = await startOhneDatenbank({
    DATABASE_URL: undefined,
    PGHOST: "127.0.0.1",
    PGPORT: standardDatenbank.port,
  });
  assert.ok(code !== null && code !== 0, `erwartet: Hermes beendet sich ohne DATABASE_URL mit Exit ungleich 0, erhalten Exit ${code}:\n${output}`);
  assert.match(output, /DATABASE_URL/, `erwartet: die Ausgabe nennt DATABASE_URL:\n${output}`);
  assert.equal(standardDatenbank.anzahl(), 0, "erwartet: keine Verbindung zur Standardadresse aus PGHOST/PGPORT");
});

for (const [verbindung, optionen] of [
  ["Hauptverbindung", hauptPoolOptionen],
  ["Portalverbindung", portalPoolOptionen],
]) {
  for (const [fall, adresse] of [
    ["leere", ""],
    ["fehlende", undefined],
  ]) {
    test(`Eine ${fall} Datenbankadresse lehnt Hermes für die ${verbindung} ab und nennt DATABASE_URL`, () => {
      assert.throws(() => optionen(adresse), /DATABASE_URL/);
    });
  }
}

test("Start mit nicht erreichbarer Datenbank: Hermes endet mit Exit 1, das Log nennt den Grund, aber weder Verbindungsadresse noch Passwort", async () => {
  const dienst = net.createServer();
  dienst.listen(0, "127.0.0.1");
  await once(dienst, "listening");
  const { port } = dienst.address();
  dienst.close();
  await once(dienst, "close");

  const adresse = `postgres://hermes:${PASSWORT_BEISPIEL}@127.0.0.1:${port}/hermes`;

  const { code, output } = await startServerExpectExit({ env: { DATABASE_URL: adresse } });

  assert.equal(code, 1, `erwartet: Exit 1, erhalten ${code}:\n${output}`);
  assert.doesNotMatch(output, /Gateway laeuft/, `erwartet: Hermes nimmt keine Anfragen an:\n${output}`);
  assert.match(output, /ECONNREFUSED/, `erwartet: das Log nennt den Grund, die abgelehnte Verbindung:\n${output}`);
  assert.ok(!output.includes(adresse), `erwartet: die Verbindungsadresse steht nicht im Log:\n${output}`);
  assert.ok(!output.includes(PASSWORT_BEISPIEL), `erwartet: das Datenbank-Passwort steht nicht im Log:\n${output}`);
});
