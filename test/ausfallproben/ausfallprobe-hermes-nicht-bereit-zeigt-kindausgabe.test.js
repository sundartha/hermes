import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { kindUmgebung } from "../gemeinsam/kind-umgebung.mjs";
import { POSTGRES_VARIABLE, adresseOderUeberspringen } from "../gemeinsam/echtes-postgres.js";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const LOOPBACK = "127.0.0.1";
const POSTGRES_PORT = 5432;
const PRAEFIX = "kind> ";
const NICHT_BEREIT = "Hermes wurde nicht bereit";
const LAUSCHT = "laeuft auf http";
const ABFRAGE_EINMAL_JE_HERMES_START = "schema_migrations";

const FAELLE = [
  { probe: "elevenlabs-aus", start: 1, grund: NICHT_BEREIT },
  { probe: "elevenlabs-aus", start: 2, grund: NICHT_BEREIT },
  { probe: "elevenlabs-langsam", start: 1, grund: NICHT_BEREIT },
  { probe: "postgres-neustart", start: 1, grund: NICHT_BEREIT },
  { probe: "deploy-bei-anruf", start: 1, grund: NICHT_BEREIT },
  { probe: "instanz-tod", start: 1, grund: "Zwei Instanzen wurden nicht bereit" },
  { probe: "instanz-tod", start: 2, grund: "Zwei Instanzen wurden nicht bereit" },
];

async function relaisTrenntAbStart(t, adresse, abStart) {
  const ziel = new URL(adresse);
  const starts = new Set();
  const offene = new Set();
  const server = net.createServer((kunde) => {
    const postgres = net.connect({ host: ziel.hostname, port: Number(ziel.port || POSTGRES_PORT) });
    const trenne = () => {
      kunde.destroy();
      postgres.destroy();
    };
    for (const socket of [kunde, postgres]) {
      offene.add(socket);
      socket.on("error", trenne);
      socket.on("close", () => {
        offene.delete(socket);
        trenne();
      });
    }
    kunde.on("data", (stueck) => {
      if (stueck.includes(ABFRAGE_EINMAL_JE_HERMES_START)) starts.add(kunde);
      if (starts.has(kunde) && starts.size >= abStart) trenne();
      else postgres.write(stueck);
    });
    postgres.on("data", (stueck) => kunde.write(stueck));
  });
  server.listen(0, LOOPBACK);
  await once(server, "listening");
  t.after(async () => {
    for (const socket of offene) socket.destroy();
    server.close();
    await once(server, "close");
  });
  const ueberRelais = new URL(adresse);
  ueberRelais.hostname = LOOPBACK;
  ueberRelais.port = String(server.address().port);
  return ueberRelais.href;
}

function fuehreAus(probe, postgresAdresse) {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      ["scripts/ausfallproben.mjs", probe],
      { cwd: ROOT, env: kindUmgebung({ [POSTGRES_VARIABLE]: postgresAdresse }) },
      (fehler, stdout, stderr) => resolve({ code: fehler ? fehler.code : 0, stdout, stderr }),
    );
  });
}

for (const { probe, start, grund } of FAELLE) {
  test(`${probe}: wird Hermes beim ${start}. Start nicht bereit, steht seine Ausgabe auf stderr`, async (t) => {
    const adresse = adresseOderUeberspringen(t);
    if (!adresse) return;
    const { code, stdout, stderr } = await fuehreAus(probe, await relaisTrenntAbStart(t, adresse, start));

    assert.equal(code, 1, stdout + stderr);
    const zeilen = stdout.trim().split("\n");
    assert.equal(zeilen.length, 1, `stdout enthaelt nur die JSON-Zeile: ${stdout}`);
    const zeile = JSON.parse(zeilen[0]);
    assert.equal(zeile.probe, probe);
    assert.equal(zeile.ergebnis, "rot");
    assert.equal(zeile.grund, grund);
    assert.equal(Object.hasOwn(zeile, "kindAusgabeVoll"), false);

    const stderrZeilen = stderr.split("\n").filter(Boolean);
    const kindZeilen = stderrZeilen.filter((eintrag) => eintrag.startsWith(PRAEFIX));
    assert.ok(kindZeilen.length > 0, `Die Ausgabe des Hermes-Kindes fehlt auf stderr: "${stderr}"`);
    assert.deepEqual(stderrZeilen, kindZeilen, "jede Zeile der Kind-Ausgabe traegt das Praefix");
    assert.match(kindZeilen.join("\n"), /Connection terminated/, "die Ausgabe nennt, woran der Start scheiterte");
    assert.ok(!kindZeilen.join("\n").includes(LAUSCHT), "gezeigt wird das Kind, das nicht bereit wurde");
  });
}
