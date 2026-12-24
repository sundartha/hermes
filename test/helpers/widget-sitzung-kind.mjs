import { registerTools } from "../../src/mcp/mcp-tools.js";
import { mitTexterzeugung } from "./texterzeugung.js";

const SITZUNGEN = JSON.parse(process.env.WIDGET_SITZUNGEN ?? "[]");

function werkzeugeDerSitzung(language) {
  const handlers = new Map();
  registerTools(
    {
      registerTool: (name, _konfig, handler) => handlers.set(name, handler),
      registerResource() {},
    },
    mitTexterzeugung({ identity: null, scopedTenant: "t_beschriftung", uiHost: { enabled: true }, language }),
  );
  return handlers;
}

const ergebnisse = [];
for (const { language, werkzeuge } of SITZUNGEN) {
  const handlers = werkzeugeDerSitzung(language);
  for (const name of werkzeuge) {
    ergebnisse.push({ language, name, ergebnis: await handlers.get(name)({ language }) });
  }
}
process.stdout.write(`${JSON.stringify(ergebnisse)}\n`);
process.exit(0);
