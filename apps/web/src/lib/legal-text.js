import { CONTACT } from "./kontakt.js";

const LIST_MARKER = "- ";
const BOLD_MARKER = "**";
const BOLD_SPLIT = /(\*\*.+?\*\*)/;
const LINK_SPLIT = /(kontakt@sundartha\.com|\+49[ \d]*\d|https:\/\/[\w./-]*\w)/;

function hrefOf(text) {
  if (text === CONTACT) return `mailto:${text}`;
  if (text.startsWith("+49")) return `tel:${text.replaceAll(" ", "")}`;
  return text.startsWith("https://") ? text : null;
}

function inlineParts(text) {
  return text.split(BOLD_SPLIT).flatMap((part) => {
    const bold = part.startsWith(BOLD_MARKER);
    const pieces = part.replaceAll(BOLD_MARKER, "").split(LINK_SPLIT);
    return pieces.filter((piece) => piece !== "").map((piece) => ({ text: piece, bold, href: hrefOf(piece) }));
  });
}

export function legalTextBlocks(text) {
  const blocks = [];
  for (const line of text.split("\n")) {
    if (!line.startsWith(LIST_MARKER)) {
      blocks.push({ type: "paragraph", parts: inlineParts(line) });
      continue;
    }
    if (blocks.at(-1)?.type !== "list") blocks.push({ type: "list", items: [] });
    blocks.at(-1).items.push(inlineParts(line.slice(LIST_MARKER.length)));
  }
  return blocks;
}
