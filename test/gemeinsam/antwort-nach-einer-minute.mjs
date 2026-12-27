import { steuereTestUhr } from "../../src/utils/zeitquelle.ts";

const EINE_MINUTE_MS = 60_000;
const echterAbruf = globalThis.fetch;

steuereTestUhr({ art: "anhalten" });

globalThis.fetch = async (adresse, optionen) => {
  const antwort = await echterAbruf(adresse, optionen);
  steuereTestUhr({ art: "vorstellen", ms: EINE_MINUTE_MS });
  optionen?.signal?.throwIfAborted();
  return antwort;
};
