import { sendWiderrufUndo } from "../lib/widerruf.js";
import { wireSprachwahl } from "./sprachwahl.js";
import { line, sendWithNotice, showResult } from "./widerruf-anzeige.js";

const offer = document.querySelector("[data-widerruf-undo]");
const button = offer.querySelector("button");

const LINES = Object.freeze({
  undone: ["widerrufUndone"],
  ended: ["widerrufUndoEnded"],
  invalid: ["widerrufUndoInvalid", "widerrufContact"],
  unavailable: ["widerrufUndoUnavailable", "widerrufTryLater", "widerrufContact"],
});

function schluesselFromAddress() {
  const { hash } = window.location;
  return new URLSearchParams(hash.slice(1)).get("schluessel") ?? "";
}

function startOverForOtherLink() {
  window.location.reload();
}

async function undo() {
  const schluessel = schluesselFromAddress();
  const outcome = await sendWithNotice(button, "widerrufUndoSending", () => sendWiderrufUndo(schluessel));
  offer.hidden = outcome !== "unavailable";
  showResult(LINES[outcome].map(line));
}

button.addEventListener("click", undo);
window.addEventListener("hashchange", startOverForOtherLink);
wireSprachwahl();
