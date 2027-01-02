import assert from "node:assert/strict";

export const WIDEST_GAP_PX = 28;
export const CALM_GAP_PX = 15;
export const MOST_RESTLESS_PERCENT = 3;
const PERCENT = 100;

function measureLines(paragraphs) {
  const SOFT_HYPHEN = "\u00AD";
  const ZERO_WIDTH_SPACE = "\u200B";
  const isShown = (element) => element.checkVisibility({ visibilityProperty: true });
  return [...document.querySelectorAll(paragraphs)].filter(isShown).flatMap((paragraph) => {
    const { textAlign, paddingRight } = getComputedStyle(paragraph);
    const rightEdge = paragraph.getBoundingClientRect().right - parseFloat(paddingRight);
    const lines = [];
    const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT, (node) => (isShown(node.parentElement) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT));
    const letter = document.createRange();
    let previous = null;
    let afterSpace = false;
    while (walker.nextNode()) {
      const node = walker.currentNode;
      for (let index = 0; index < node.length; index += 1) {
        const sign = node.data[index];
        if (sign === ZERO_WIDTH_SPACE) continue;
        if (/\s/.test(sign)) {
          afterSpace = true;
          continue;
        }
        letter.setStart(node, index);
        letter.setEnd(node, index + 1);
        const { left, right } = letter.getBoundingClientRect();
        if (sign === SOFT_HYPHEN) {
          if (right > left) lines.at(-1).right = right;
          continue;
        }
        if (!previous || left < previous.left) lines.push({ text: "", gap: 0 });
        else if (afterSpace) {
          lines.at(-1).gap = Math.max(lines.at(-1).gap, left - previous.right);
          lines.at(-1).text += " ";
        }
        lines.at(-1).text += sign;
        lines.at(-1).right = right;
        previous = { left, right };
        afterSpace = false;
      }
    }
    return lines.map(({ text, gap, right }, index) => ({
      text,
      gap,
      justified: textAlign === "justify",
      missingAtRightEdge: rightEdge - right,
      isLast: index === lines.length - 1,
    }));
  });
}

export function linesOnPage(tab, paragraphs) {
  return tab.evaluate(`(${measureLines})(${JSON.stringify(paragraphs)})`);
}

export function assertCalmGaps(measured) {
  const lines = measured.filter(({ text }) => text.includes(" "));
  const over = (limit) => lines.filter(({ gap }) => gap > limit).map(({ where, text, gap }) => `${where}: ${gap.toFixed(1)} px in „${text}“`);
  assert.deepEqual(over(WIDEST_GAP_PX), [], `Wortlücken über ${WIDEST_GAP_PX} px:\n${over(WIDEST_GAP_PX).join("\n")}`);
  const restless = over(CALM_GAP_PX);
  const percent = (restless.length / lines.length) * PERCENT;
  assert.ok(percent <= MOST_RESTLESS_PERCENT, `${restless.length} von ${lines.length} Zeilen (${percent.toFixed(1)} %) haben eine Lücke über ${CALM_GAP_PX} px, erlaubt sind ${MOST_RESTLESS_PERCENT} %:\n${restless.join("\n")}`);
}
