import { auftraegeBedienen, UHR_AUFTRAEGE } from "../gemeinsam/auftraege-bedienen.js";
import { starteElternwaechter } from "../gemeinsam/elternwaechter.mjs";

starteElternwaechter({ sanft: true });

if (process.channel) {
  auftraegeBedienen(UHR_AUFTRAEGE);
  process.channel.unref();
}

await import("../../src/server.js");
