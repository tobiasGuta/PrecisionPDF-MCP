"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { comparisonSources } = require("../comparison");
const { visualContext, explainVisual, explainVisualGrounded } = require("../visual");

function document(label, text) {
  return { label, target: { filename: label }, version: "test", index: {
    sha256: label, word_pages: [[], text.split(" ").map(word => [word, 0, 0])], skipped_pages: [1]
  } };
}

test("comparison preserves document and word coordinates and reports missing evidence", () => {
  const docs = [document("first.pdf", "The report recommends AI oversight."),
    document("second.pdf", "The memo questions AI oversight."), document("third.pdf", "Dormant volcanoes.")];
  const { sources, coverage } = comparisonSources(docs, "How do the PDFs differ on AI oversight?");
  assert.deepEqual(sources.map(s => [s.id, s.document, s.page, s.start_word, s.end_word, s.fingerprint]),
    [["s1", "first.pdf", 2, 0, 4, "first.pdf"], ["s2", "second.pdf", 2, 0, 4, "second.pdf"]]);
  assert.match(coverage[2], /0 matching excerpts/);
});

test("visual context limits text to the neighborhood of the selected image", () => {
  const page = { width: 500, height: 800, words: [
    [100, 300, 160, 320, "Axis"], [100, 400, 160, 420, "Caption"],
    [255, 400, 285, 420, "Other panel"], [100, 700, 160, 720, "Unrelated"]
  ] };
  assert.deepEqual(visualContext(page, [.1, .3, .5, .45]), { inside: "Axis", nearby: "Caption" });
  assert.throws(() => visualContext(page, [0, 0, 2, 2]), /larger region/);
});

test("a visual answer requires an affirmative review of the exact draft", async () => {
  for (const supported of [false, true]) {
    const prompts = [];
    const explanation = "The vertical axis shows the number of responses.";
    const text = await explainVisual({ question: "What does the axis represent?", context: { inside: "Number of responses" }, page: 2,
      sendModel: async prompt => {
        prompts.push(prompt);
        return JSON.stringify(prompts.length === 1 ? { explanation } : { supported });
      }
    });
    assert.equal(text, supported ? explanation : "");
    assert.ok(prompts[1].includes(explanation));
  }
});

test("repeated boilerplate cannot consume all comparison slots for one PDF", () => {
  const doc = document("trial.pdf", "Study eligibility rules are in the report.");
  const words = doc.index.word_pages[1];
  const decisive = "Study eligibility rules required age over 65.".split(" ").map(word => [word, 0, 0]);
  doc.index.word_pages = [...Array(5).fill(words), decisive];
  const { sources } = comparisonSources([doc], "What are the study eligibility rules?");
  assert.deepEqual(sources.map(s => s.page), [1, 6]);
});

test("BM25 ranks rare distinguishing terms above repeated common domain words", () => {
  const toWords = text => text.split(" ").map(word => [word, 0, 0]);
  const commonPages = Array.from({ length: 8 }, (_, idx) =>
    toWords(`Model training system report section ${idx} discusses data quality.`)
  );
  const rarePage = toWords("The calibration protocol reduced overfitting under drift.");
  const doc = {
    label: "study.pdf",
    target: { filename: "study.pdf" },
    version: "test",
    index: { sha256: "study.pdf", word_pages: [...commonPages, rarePage], skipped_pages: [] }
  };
  const { sources } = comparisonSources([doc], "model training overfitting");
  assert.equal(sources[0].page, 9);
});

test("explainVisualGrounded separates contextual background and forwards multi-turn history", async () => {
  const prompts = [];
  const explanation = "The Manager box delegates tasks to three agents.";
  const context = "This differs from the handoff pattern, where agents pass control directly.";
  const result = await explainVisualGrounded({
    question: "How does this compare to handoffs?",
    context: { inside: "Manager Spanish French Italian", nearby: "" },
    page: 18,
    mode: "contextual",
    history: "Earlier tutoring exchange 1: User asked about Manager.",
    sendModel: async prompt => {
      prompts.push(prompt);
      return JSON.stringify(prompts.length === 1 ? { explanation, context } : { supported: true });
    }
  });
  assert.equal(result.explanation, explanation);
  assert.equal(result.context, context);
  assert.match(prompts[0], /Earlier tutoring exchange 1/);
  assert.match(prompts[0], /"context"/);
  assert.ok(prompts[1].includes(explanation));

  const rejected = await explainVisualGrounded({
    question: "Compare it",
    context: { inside: "Manager", nearby: "" },
    page: 18,
    mode: "contextual",
    sendModel: async prompt => JSON.stringify(prompt.includes("Check the exact") ? { supported: false } : { explanation: "Unverified claim", context })
  });
  assert.equal(rejected.explanation, "");
  assert.equal(rejected.context, context);
});

test("explainVisualGrounded supports socratic mode with verified clue and hint", async () => {
  const hint = "Which box receives the user request first?";
  const accepted = await explainVisualGrounded({
    question: "How does this work?",
    context: { inside: "Manager Spanish agent", nearby: "" },
    page: 18,
    mode: "socratic",
    sendModel: async prompt => JSON.stringify(
      prompt.includes("Check the exact")
        ? { supported: true }
        : { explanation: "Arrows go from the request box into Manager.", hint }
    )
  });
  assert.equal(accepted.hint, hint);

  const rejected = await explainVisualGrounded({
    question: "How does this work?",
    context: { inside: "Manager", nearby: "" },
    page: 18,
    mode: "socratic",
    sendModel: async prompt => JSON.stringify(
      prompt.includes("Check the exact")
        ? { supported: false }
        : { explanation: "Unverified clue.", hint }
    )
  });
  assert.equal(rejected.explanation, "");
  assert.equal(rejected.hint, "");
});
