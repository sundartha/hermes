import { env } from "node:process";

const FALL = JSON.parse(env.PROBE_FALL);
let zeit = Date.parse("2026-11-17T10:00:00.000Z");

export const anrufer = {
  eigeneNummer: async () => FALL.eigeneNummer,
  tagesstand: async () => FALL.stand,
  anrufen: async () => {
    throw Object.assign(new Error(FALL.fehler), FALL.felder);
  },
  offeneBeenden: async () => 0,
  vorab: async () => [],
};

export const uhr = {
  jetzt: () => zeit,
  warte: async (ms) => {
    zeit += ms;
  },
};
