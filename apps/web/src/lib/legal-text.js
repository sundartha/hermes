const LIST_MARKER = "- ";
const BOLD_MARKER = "**";
const BOLD_SPLIT = /(\*\*.+?\*\*)/;

function inlineParts(text) {
  return text
    .split(BOLD_SPLIT)
    .filter((part) => part !== "")
    .map((part) => ({ text: part.replaceAll(BOLD_MARKER, ""), bold: part.startsWith(BOLD_MARKER) }));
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
