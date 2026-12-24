import { registerTools } from "../../src/mcp/mcp-tools.js";
import { mitTexterzeugung } from "../helpers/texterzeugung.js";

const SETZT_UEBERSETZUNG = /HermesI18n\s*=\s*\{/;
const leser = [];
const server = {
  registerTool() {},
  registerResource(...argumente) {
    const [, uri, , lesen] = argumente;
    if (typeof uri !== "string") return;
    leser.push(lesen);
  },
};
registerTools(server, mitTexterzeugung({ uiHost: { enabled: true }, language: "en" }));
const seiten = await Promise.all(leser.map(async (lesen) => (await lesen()).contents[0].text));
process.stdout.write(JSON.stringify({ seiten: seiten.length, mitUebersetzung: seiten.filter((html) => SETZT_UEBERSETZUNG.test(html)).length }));
