import assert from "node:assert/strict";
import { once } from "node:events";
import net from "node:net";
import { test } from "node:test";

import { PASSWORT_BEISPIEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { startServerExpectExit } from "../helpers.js";

const HOSTING_SICHER = {
  RENDER_EXTERNAL_URL: "https://agent.onrender.com",
  MINUTEN_BESTAND_STARTER: "30",
  DASHBOARD_PASSWORD: "prod-geheim",
  SKIP_TWILIO_SIGNATURE_CHECK: "false",
};

const FAELLE = [
  ["ohne Produktion, DATABASE_URL leer", { DATABASE_URL: "" }],
  ["ohne Produktion, DATABASE_URL fehlt", { DATABASE_URL: undefined }],
  ["NODE_ENV=production, DATABASE_URL leer", { NODE_ENV: "production", DATABASE_URL: "" }],
  ["Hosting, DATABASE_URL leer", { ...HOSTING_SICHER, DATABASE_URL: "" }],
];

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

for (const [name, umgebung] of FAELLE) {
  test(`Start ohne Datenbankadresse (${name}): Hermes bricht ab, nennt DATABASE_URL und verbindet sich nicht mit PGHOST`, async (t) => {
    const standardDatenbank = await lauschenderDienst(t);
    const { code, output } = await startOhneDatenbank({
      ...umgebung,
      PGHOST: "127.0.0.1",
      PGPORT: standardDatenbank.port,
    });
    assert.ok(code !== null && code !== 0, `erwartet: Hermes beendet sich ohne DATABASE_URL mit Exit ungleich 0, erhalten Exit ${code}:\n${output}`);
    assert.match(output, /DATABASE_URL/, `erwartet: die Ausgabe nennt DATABASE_URL:\n${output}`);
    assert.equal(standardDatenbank.anzahl(), 0, "erwartet: keine Verbindung zur Standardadresse aus PGHOST/PGPORT");
  });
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
