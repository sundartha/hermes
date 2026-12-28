import { createServer } from "node:net";
import { mock } from "node:test";

mock.timers.enable({ apis: ["setTimeout", "Date"] });

const vorstellen = createServer((verbindung) => {
  verbindung.setEncoding("utf8").on("data", (ms) => mock.timers.tick(Number(ms)));
  verbindung.on("error", () => {}).unref();
});
await new Promise((bereit) => vorstellen.listen(process.env.PROBE_UHR, bereit));
vorstellen.unref();
