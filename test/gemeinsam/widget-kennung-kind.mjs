import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";
import { env, stdout } from "node:process";

const AUSSEHEN_CALLS = path.join("widgets", "calls", "aussehen.css");
const echtLesen = fs.readFileSync;

fs.readFileSync = (pfad, ...optionen) => {
  const inhalt = echtLesen(pfad, ...optionen);
  if (!env.AUSSEHEN_CALLS_AENDERN || !String(pfad).endsWith(AUSSEHEN_CALLS)) return inhalt;
  return `${inhalt} `;
};
syncBuiltinESMExports();

const { registerTools } = await import("../../src/mcp/mcp-tools.js");
const { mitTexterzeugung } = await import("../helpers/texterzeugung.js");
const ressourcen = {};
const werkzeuge = {};
const server = {
  registerTool(name, definition) {
    werkzeuge[name] = definition._meta?.ui?.resourceUri;
  },
  registerResource(name, uri) {
    if (typeof uri === "string") ressourcen[name] = uri;
  },
};
registerTools(server, mitTexterzeugung({ uiHost: { enabled: true }, language: "en" }));
stdout.write(`\n${JSON.stringify({ ressourcen, werkzeuge })}`);
