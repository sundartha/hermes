import assert from "node:assert/strict";
import { once } from "node:events";
import net from "node:net";
import { test } from "node:test";

import { startServerExpectExit } from "../helpers.js";

const HOSTING_SICHER = {
  RENDER_EXTERNAL_URL: "https://agent.onrender.com",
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

test("Start mit nicht erreichbarer Datenbank: Hermes startet nicht und endet mit Exit 1", async () => {
  const dienst = net.createServer();
  dienst.listen(0, "127.0.0.1");
  await once(dienst, "listening");
  const { port } = dienst.address();
  dienst.close();
  await once(dienst, "close");

  const { code, output } = await startServerExpectExit({ env: { DATABASE_URL: `postgres://hermes@127.0.0.1:${port}/hermes` } });

  assert.equal(code, 1, `erwartet: Exit 1, erhalten ${code}:\n${output}`);
  assert.doesNotMatch(output, /Gateway laeuft/, `erwartet: Hermes nimmt keine Anfragen an:\n${output}`);
});
