import { mock } from "node:test";

mock.timers.enable({ apis: ["setTimeout", "Date"], now: Number(process.env.ZEITRAFFER_AB) });

function wartendeWecken() {
  mock.timers.runAll();
  setImmediate(wartendeWecken);
}
setImmediate(wartendeWecken);
