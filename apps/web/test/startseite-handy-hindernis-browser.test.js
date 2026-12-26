import { describe } from "node:test";
import { HANDY, obstacleAndLimitTests, SKIP } from "./gespraech-ablauf-im-browser.js";

describe("Startseite /neu/ auf dem Handy: Kommt kein Gespräch zustande, sagt das Telefon, warum, und nach drei Gesprächen am Tag ist Schluss", { skip: SKIP }, () => {
  obstacleAndLimitTests(HANDY);
});
