import { env } from "node:process";

if (env.PROBE_FRIST_TEILER) {
  const frist = AbortSignal.timeout.bind(AbortSignal);
  AbortSignal.timeout = (ms) => frist(ms / Number(env.PROBE_FRIST_TEILER));
}

const stagingAdresse = env.STAGING_URL;
env.STAGING_URL = env.PROBE_LOKALE_BASIS;
const { anrufer: echt } = await import("../../scripts/anruf-probe/anrufer.mjs");
env.STAGING_URL = stagingAdresse;

const lokal = await import("./anruf-probe-anrufer-lokal.mjs");

export const uhr = lokal.uhr;
export const anrufer = { ...echt, ...lokal.anrufer, vorab: echt.vorab };
