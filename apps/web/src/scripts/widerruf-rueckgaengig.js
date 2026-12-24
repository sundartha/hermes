import { sendWiderrufUndo } from "../lib/widerruf.js";
import { wireSprachwahl } from "./sprachwahl.js";
import { line, sendWithNotice, showResult } from "./widerruf-anzeige.js";

const offer = document.querySelector("[data-widerruf-undo]");
const button = offer.querySelector("button");
const openedAddress = window.location.href;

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

function startOverForOtherLinkElseKeepKey() {
  if (schluesselFromAddress()) window.location.reload();
  else window.history.replaceState(window.history.state, "", openedAddress);
}

async function undo() {
  const schluessel = schluesselFromAddress();
  const outcome = await sendWithNotice(button, "widerrufUndoSending", () => sendWiderrufUndo(schluessel));
  offer.hidden = outcome !== "unavailable";
  showResult(LINES[outcome].map(line));
}

button.addEventListener("click", undo);
window.addEventListener("hashchange", startOverForOtherLinkElseKeepKey);
wireSprachwahl();
