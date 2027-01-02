import { auftraegeBedienen, hintergrundAuftraege, messAuftraege, uhrAuftraege } from "../gemeinsam/auftraege-bedienen.js";
import { starteElternwaechter } from "../gemeinsam/elternwaechter.mjs";
import { keineLesefristDurchUhrsprungAusloesen, poolZugriffeZaehlen } from "../gemeinsam/offene-zugriffe.js";

starteElternwaechter({ sanft: true });

poolZugriffeZaehlen();
auftraegeBedienen({
  ...uhrAuftraege({ vorDemSprung: keineLesefristDurchUhrsprungAusloesen }),
  ...hintergrundAuftraege,
  ...messAuftraege,
});
process.channel.unref();

await import("../../src/server.ts");
