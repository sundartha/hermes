import assert from "node:assert/strict";

const MELDUNG = "[test-sdk-uhr] vorgestellt";

const vorspann = (dauerMs) => `
const echt = globalThis.setTimeout;
const fristen = [];
const gestellt = (fertig, ms, ...rest) => {
  if (new Error().stack.includes("@anthropic-ai/sdk")) fristen.push({ fertig, ms });
  return echt(fertig, ms, ...rest);
};
globalThis.setTimeout = Object.defineProperties(gestellt, Object.getOwnPropertyDescriptors(echt));
process.on("SIGUSR2", () => {
  process.stdout.write("${MELDUNG} fristen=" + fristen.length + "\\n");
  for (const { fertig, ms } of fristen.splice(0)) if (ms <= ${dauerMs}) fertig();
});`;

export const sdkUhrUmgebung = ({ dauerMs }) => ({ NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(vorspann(dauerMs))}` });

export async function modellfristVerstreicht(t, srv) {
  const gemeldet = () => srv.stdout.split(MELDUNG).length;
  const vorher = gemeldet();
  srv.child.kill("SIGUSR2");
  await srv.warteBis(t, () => gemeldet() > vorher);
  assert.ok(!srv.stdout.includes(`${MELDUNG} fristen=0`), "Vorbedingung: die Frist der Modellanfrage läuft über die gestellte Uhr");
}
