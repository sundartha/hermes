import { registerTools } from "../../src/mcp-tools.js";

const leser = [];
const server = {
  registerTool() {},
  registerResource(...argumente) {
    const [, , , lesen] = argumente;
    leser.push(lesen);
  },
};
registerTools(server, { uiHost: { enabled: true }, language: "en" });
const seiten = await Promise.all(leser.map(async (lesen) => (await lesen()).contents[0].text));
process.stdout.write(JSON.stringify({ seiten: seiten.length, mitUebersetzung: seiten.filter((html) => html.includes("HermesI18n = {")).length }));
