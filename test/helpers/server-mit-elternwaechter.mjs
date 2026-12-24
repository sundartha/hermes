import { auftraegeBedienen, uhrAuftraege } from "../gemeinsam/auftraege-bedienen.js";
import { starteElternwaechter } from "../gemeinsam/elternwaechter.mjs";

starteElternwaechter({ sanft: true });

if (process.channel) {
  auftraegeBedienen(uhrAuftraege());
  process.channel.unref();
}

await import("../../src/server.js");
