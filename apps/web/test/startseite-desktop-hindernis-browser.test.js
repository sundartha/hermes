import { describe } from "node:test";
import { DESKTOP, obstacleAndLimitTests, SKIP } from "./gespraech-ablauf-im-browser.js";

describe("Startseite /neu/ am Desktop: Kommt kein Gespräch zustande, sagt das Telefon, warum, und nach drei Gesprächen am Tag ist Schluss", { skip: SKIP }, () => {
  obstacleAndLimitTests(DESKTOP);
});
