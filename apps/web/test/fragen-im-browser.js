import assert from "node:assert/strict";
import { isShown, shownText } from "./neue-seite-im-browser.js";
import { HALF, inScope } from "./startseite-im-browser.js";

export const QUESTION_COUNT = 5;

function answerTo(summary) {
  const parts = [...summary.parentElement.children];
  const shown = parts.filter((part) => part !== summary && isShown(part));
  return shown.map(shownText).join(" ");
}

function questionList() {
  return inScope("summary").map((summary) => ({ question: shownText(summary), answer: answerTo(summary) }));
}

function centerOfQuestion(index) {
  const summary = inScope("summary")[index];
  summary.scrollIntoView({ block: "center", behavior: "instant" });
  const box = summary.getBoundingClientRect();
  return { left: box.left + box.width / HALF, top: box.top + box.height / HALF };
}

export const QUESTION_FUNCTIONS = [answerTo, questionList, centerOfQuestion];

export function questionsWith(ask) {
  async function assertOnlyOpen(tab, index, how) {
    const list = await ask(tab, "questionList()");
    const open = list.filter(({ answer }) => answer).map(({ question }) => question);
    assert.deepEqual(open, [list[index].question], `${how}: Offen ist nicht genau die Antwort auf „${list[index].question}“`);
    return list[index].answer;
  }

  async function assertFiveClosedQuestions(tab) {
    const list = await ask(tab, "questionList()");
    assert.equal(list.length, QUESTION_COUNT, `Es stehen nicht genau fünf Fragen da: ${list.map(({ question }) => question).join(" | ")}`);
    assert.deepEqual(list.filter(({ answer }) => answer), [], "Schon vor dem Antippen steht eine Antwort da");
    return list.map(({ question }) => question);
  }

  async function tapQuestion(tab, index) {
    const spot = await ask(tab, `centerOfQuestion(${index})`);
    await tab.clickAt(spot.left, spot.top);
  }

  async function tapThroughQuestions(tab) {
    await assertFiveClosedQuestions(tab);
    const answers = [];
    for (let index = 0; index < QUESTION_COUNT; index += 1) {
      await tapQuestion(tab, index);
      answers.push(await assertOnlyOpen(tab, index, "Antippen"));
    }
    assert.equal(new Set(answers).size, QUESTION_COUNT, "Zwei Fragen haben dieselbe Antwort");
  }

  async function openQuestionsWithKeyboard(tab) {
    const questions = await assertFiveClosedQuestions(tab);
    const lookAtRest = new Map((await ask(tab, "controls()")).map(({ name, look }) => [name, look]));
    await ask(tab, `inScope("summary")[0].focus()`);
    for (const [index, question] of questions.entries()) {
      const focus = await ask(tab, "focused()");
      assert.equal(focus?.name, question, "Tab führt nicht zur nächsten Frage");
      await tab.press("Enter");
      await assertOnlyOpen(tab, index, "Eingabe");
      assert.notEqual((await ask(tab, "focused()")).look, lookAtRest.get(question), `Bei „${question}“ ist der Fokus nicht zu sehen`);
      await tab.press("Tab");
    }
  }

  async function assertQuestionsReadOnce(tab) {
    const spokenLines = async () => (await tab.readAloud("document.body")).filter(({ role }) => role === "StaticText").map(({ name }) => name);
    const questions = await assertFiveClosedQuestions(tab);
    const before = await spokenLines();
    for (const question of questions) {
      assert.equal(before.filter((line) => line === question).length, 1, `„${question}“ wird nicht genau einmal vorgelesen`);
    }
    await tapQuestion(tab, 0);
    const answer = await assertOnlyOpen(tab, 0, "Antippen");
    assert.ok(!before.includes(answer), "Eine geschlossene Antwort wurde vorgelesen");
    assert.equal((await spokenLines()).filter((line) => line === answer).length, 1, "Die offene Antwort wird nicht genau einmal vorgelesen");
  }

  return { assertOnlyOpen, assertFiveClosedQuestions, tapQuestion, tapThroughQuestions, openQuestionsWithKeyboard, assertQuestionsReadOnce };
}
