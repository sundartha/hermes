import assert from "node:assert/strict";
import { test } from "node:test";

import { gegenseitenUrteil } from "../../src/elevenlabs/llm/gegenseiten-urteil.ts";

const FAELLE = [
  { fall: "Hat eine Person zugesagt, steht ihre Zusage im Ergebnis", reached: "person", zusage: { kind: "agreed", text: "Der Termin steht." } },
  { fall: "Kam nur die Ansage einer Mailbox, steht keine Zusage im Ergebnis", reached: "mailbox", zusage: null },
  { fall: "Wurde niemand erreicht, steht keine Zusage im Ergebnis", reached: "nobody", zusage: null },
];

for (const { fall, reached, zusage } of FAELLE)
  test(fall, () => {
    const urteil = gegenseitenUrteil(
      { reached, counterparty_answer: { kind: "agreed", text: "Der Termin steht.", quote: "Wir halten den Termin frei." } },
      [{ role: "user", text: "Wir halten den Termin frei." }],
    );
    assert.deepEqual(urteil, { reached, counterpartyAnswer: zusage });
  });
