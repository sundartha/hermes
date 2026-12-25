import { once } from "node:events";
import { createServer } from "node:net";

export const HAENGT_ZEILE = "Hermes haelt beim Start an";

const vorspann = (port) => `
import { once } from "node:events";
import { connect } from "node:net";
import { isMainThread } from "node:worker_threads";
if (isMainThread) {
  process.stderr.write(${JSON.stringify(`${HAENGT_ZEILE}\n`)});
  const leitung = connect(${port}, "127.0.0.1");
  const testIstWeg = () => process.exit(1);
  leitung.on("error", testIstWeg).on("close", testIstWeg);
  await once(leitung, "data");
  leitung.off("close", testIstWeg).on("error", () => {});
  leitung.unref();
}
`;

export async function startAnhalten() {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const angehalten = once(server, "connection").then(([leitung]) => leitung.on("error", () => {}).resume());
  return {
    umgebung: { NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(vorspann(server.address().port))}` },
    angehalten,
    async freigeben() {
      (await angehalten).write("weiter");
    },
    async prozessBeendet() {
      const leitung = await angehalten;
      if (!leitung.closed) await new Promise((fertig) => leitung.once("close", fertig));
    },
    schliessen: () => void server.close(),
  };
}
