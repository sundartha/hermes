import { spawn } from "node:child_process";
import { once } from "node:events";
import readline from "node:readline";

import { BASE_ENV, MCP_STDIO_ARGS, ROOT } from "../helpers.js";
import { letzteZeilen, warteAufErgebnis } from "./instanz-ausgabe.js";
import { kindUmgebung } from "./kind-umgebung.mjs";

export async function ersteStdioAntwort(anfrage, umgebung = {}) {
  const kind = spawn(process.execPath, MCP_STDIO_ARGS, { cwd: ROOT, env: kindUmgebung({ ...BASE_ENV, ...umgebung }), stdio: ["pipe", "pipe", "pipe"] });
  let fehlerausgabe = "";
  kind.stderr.setEncoding("utf8").on("data", (teil) => (fehlerausgabe += teil));
  kind.stdin.on("error", () => undefined);
  const zeile = once(readline.createInterface({ input: kind.stdout }), "line");
  const vorzeitig = once(kind, "close").then(([code, signal]) => {
    throw new Error(`MCP-Server endete vor der Antwort (${signal ?? `code ${code}`}), Fehlerausgabe:\n${fehlerausgabe}`);
  });
  const wartestelle = () => [`Antwort des MCP-Servers über stdio auf „${anfrage.method}“, bisherige Fehlerausgabe:`, ...letzteZeilen(fehlerausgabe)].join("\n");
  try {
    kind.stdin.write(`${JSON.stringify(anfrage)}\n`);
    const [text] = await warteAufErgebnis(wartestelle, () => Promise.race([zeile, vorzeitig]));
    return { antwort: JSON.parse(text), fehlerausgabe };
  } finally {
    kind.kill();
  }
}
