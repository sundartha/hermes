import assert from "node:assert/strict";
import { test } from "node:test";

import * as utils from "../../src/utils/eingang.ts";

const AUFTEILUNGEN = [
  { eintraege: [], pakete: [] },
  { eintraege: ["a"], pakete: [["a"]] },
  { eintraege: ["a", "b"], pakete: [["a", "b"]] },
  { eintraege: ["a", "b", "c", "d", "e"], pakete: [["a", "b"], ["c", "d"], ["e"]] },
];

for (const { eintraege, pakete } of AUFTEILUNGEN) {
  test(`In Paketen zu höchstens 2 werden aus ${JSON.stringify(eintraege)} die Pakete ${JSON.stringify(pakete)}`, async () => {
    assert.deepEqual(await Array.fromAsync(utils.inPaketen(ReadableStream.from(eintraege), 2)), pakete);
  });
}
