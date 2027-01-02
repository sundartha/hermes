import assert from "node:assert/strict";

const WIDEST_GAP_PX = 28;
const CALM_GAP_PX = 15;
const MOST_RESTLESS_PERCENT = 3;
const PERCENT = 100;

export const GAP_LIMITS = `Keine Wortlücke ist über ${WIDEST_GAP_PX} px, höchstens ${MOST_RESTLESS_PERCENT} von 100 Zeilen haben eine über ${CALM_GAP_PX} px`;

function shownSigns(paragraph) {
  const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT);
  const signs = [];
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (!node.parentElement.checkVisibility({ visibilityProperty: true })) continue;
    for (let index = 0; index < node.length; index += 1) {
      const place = document.createRange();
      place.setStart(node, index);
      place.setEnd(node, index + 1);
      const { left, right } = place.getBoundingClientRect();
      signs.push({ sign: node.data[index], left, right });
    }
  }
  return signs;
}

function printedLines(paragraph) {
  const SOFT_HYPHEN = "\u00AD";
  const ZERO_WIDTH_SPACE = "\u200B";
  const { right: edge } = paragraph.getBoundingClientRect();
  const lines = [];
  let previous = null;
  let between = "";
  for (const { sign, left, right } of shownSigns(paragraph)) {
    if (/\s/.test(sign) || [SOFT_HYPHEN, ZERO_WIDTH_SPACE].includes(sign)) {
      between += sign;
      if (previous) lines.at(-1).endsAtSyllable = between === SOFT_HYPHEN;
      continue;
    }
    if (!previous || left < previous.left) lines.push({ text: "", gap: 0 });
    else if (/\s/.test(between)) {
      lines.at(-1).gap = Math.max(lines.at(-1).gap, left - previous.right);
      lines.at(-1).text += " ";
    }
    Object.assign(lines.at(-1), { text: lines.at(-1).text + sign, toEdge: edge - right, endsAtSyllable: false });
    previous = { left, right };
    between = "";
  }
  return lines;
}

export const PRINTED_LINES = [shownSigns, printedLines].map(String).join("\n");

export function assertCalmGaps(lines) {
  const withGaps = lines.filter(({ text }) => text.includes(" "));
  assert.ok(withGaps.length > 0, "Keine Zeile mit einer Wortlücke gefunden, der Test misst nichts");
  const over = (limit) => withGaps.filter(({ gap }) => gap > limit).map(({ where, text, gap }) => `${where}: ${gap.toFixed(1)} px in „${text}“`);
  assert.deepEqual(over(WIDEST_GAP_PX), [], `Wortlücken über ${WIDEST_GAP_PX} px:\n${over(WIDEST_GAP_PX).join("\n")}`);
  const restless = over(CALM_GAP_PX);
  const percent = (restless.length / withGaps.length) * PERCENT;
  assert.ok(percent <= MOST_RESTLESS_PERCENT, `${restless.length} von ${withGaps.length} Zeilen (${percent.toFixed(1)} %) haben eine Lücke über ${CALM_GAP_PX} px, erlaubt sind ${MOST_RESTLESS_PERCENT} %:\n${restless.join("\n")}`);
}
