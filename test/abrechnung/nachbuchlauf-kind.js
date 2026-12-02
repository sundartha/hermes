import { mock } from "node:test";

const TAKT_MS = Number(process.env.COST_TRUING_SWEEP_INTERVAL_MS);

mock.timers.enable({ apis: ["Date", "setInterval"], now: Date.parse(process.env.NACHBUCHLAUF_JETZT) });

process.on("SIGUSR2", () => mock.timers.tick(TAKT_MS));

await import("./hermes-aus-datenbankabzug-kind.js");
