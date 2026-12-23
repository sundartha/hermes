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
  return text.split("\n\n").map((block) => {
    const lines = block.split("\n");
    return lines.every((line) => line.startsWith(LIST_MARKER))
      ? { type: "list", items: lines.map((line) => inlineParts(line.slice(LIST_MARKER.length))) }
      : { type: "paragraph", parts: inlineParts(block) };
  });
}
