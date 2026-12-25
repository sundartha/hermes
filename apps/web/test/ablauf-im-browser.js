export const WORDS = Object.freeze({
  en: {
    heading: "How your assistant picks up the phone.",
    task: ["Table for four, Friday, 8 pm."],
    promise: ["“Friday at eight?", "Noted.”"],
    summary: ["Booked: Friday, 8 pm,", "table for four.", "The tavern can’t wait."],
    captions: ["You say", "what you need.", "hands over the task.", "Hermes makes the call.", "The tavern picks up."],
    described: ["Table for four, Friday, 8 pm", "Hermes", "tavern", "summary"],
    neighbours: ["Two plans. Cancel any month.", "Five questions, five answers."],
  },
  de: {
    heading: "Wie dein Assistent zum Hörer greift.",
    task: ["Tisch für vier, Freitag, 20 Uhr."],
    promise: ["„Freitag um acht?", "Ist notiert.“"],
    summary: ["Reserviert: Freitag, 20 Uhr,", "Tisch für vier.", "Die Taverne freut sich."],
    captions: ["Du sagst,", "was ansteht.", "gibt den Auftrag.", "Hermes ruft an.", "Die Taverne hebt ab."],
    described: ["Tisch für vier, Freitag, 20 Uhr", "Hermes", "Taverne", "Zusammenfassung"],
    neighbours: ["Zwei Tarife. Jeden Monat kündbar.", "Fünf Fragen, fünf Antworten."],
  },
});

export function undrawnWords(element) {
  const drawnWidth = (node) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    return range.getBoundingClientRect().width;
  };
  const nodes = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  const missing = [];
  while (nodes.nextNode()) if (nodes.currentNode.data.trim() && !drawnWidth(nodes.currentNode)) missing.push(nodes.currentNode.data);
  return missing;
}
