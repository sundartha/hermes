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

const { registerTools } = await import("../../src/mcp-tools.js");
const adressen = {};
const server = {
  registerTool() {},
  registerResource(name, uri) {
    adressen[name] = uri;
  },
};
registerTools(server, { uiHost: { enabled: true }, language: "en" });
stdout.write(`\n${JSON.stringify(adressen)}`);
