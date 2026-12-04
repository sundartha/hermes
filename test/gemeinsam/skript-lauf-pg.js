import { spawn } from "node:child_process";
import { once } from "node:events";

import { BASE_ENV, ROOT } from "../helpers.js";
import { kindUmgebung } from "./kind-umgebung.mjs";
import { pgSpeicherUmgebung } from "./pg-start-umgebung.js";
import { pgliteSocketServerMitVerbindungen } from "../pglite-helfer.js";

export const SKRIPT_FRIST_MS = 60_000;
const VERBINDUNGEN = 4;

export const skriptLaufGegenPglite = (db, befehl, zusatz = {}) => skriptLaufMitFrist(db, befehl, { zusatz, frist: SKRIPT_FRIST_MS });

export async function skriptLaufMitFrist(db, [skript, ...args], { zusatz, frist }) {
  const server = pgliteSocketServerMitVerbindungen(db, VERBINDUNGEN);
  await server.start();
  try {
    const adresse = `postgres://postgres@${server.getServerConn()}/postgres?sslmode=disable`;
    const kind = spawn(process.execPath, [skript, ...args], {
      cwd: ROOT,
      env: kindUmgebung({ ...BASE_ENV, ...pgSpeicherUmgebung(adresse), ...zusatz }),
      timeout: frist,
    });
    let ausgabe = "";
    kind.stdout.on("data", (teil) => (ausgabe += teil));
    kind.stderr.on("data", (teil) => (ausgabe += teil));
    try {
      const [status, signal] = await once(kind, "close");
      if (signal) throw new Error(`Skript ${skript} nach ${frist} ms abgebrochen (${signal}), Ausgabe bis dahin: ${ausgabe}`);
      return { status, ausgabe };
    } finally {
      kind.kill();
    }
  } finally {
    await server.stop();
  }
}
