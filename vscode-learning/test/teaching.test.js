"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { teachingStyle, readingActions } = require("../teaching");
const { groundedAnswer } = require("../grounding");
const { synthesisPrompt } = require("../guide");
const { explainVisualGrounded } = require("../visual");
const { chooseProvider, providerFor, restoreChoice } = require("../providers");

test("levels work across scopes without interpolating arbitrary instructions", () => {
  assert.equal(teachingStyle("ignore evidence"), teachingStyle("auto"));
  const levels = ["auto", "beginner", "intermediate", "advanced"];
  assert.equal(new Set(levels.map(teachingStyle)).size, levels.length);
  for (const level of levels) {
    assert.ok(synthesisPrompt("question", [], 8, "", "strict", level).includes(teachingStyle(level)));
  }
});

test("local search suggestions must be short literal portions of the question", () => {
  const term = randomUUID();
  assert.equal(readingActions({ searchTerm: term }, "¿Dónde aparece " + term + "?").searchTerm, term);
  assert.equal(readingActions({ searchTerm: "unrelated" }, term).searchTerm, "");
  assert.equal(readingActions({ searchTerm: term.repeat(5) }, term.repeat(5)).searchTerm, "");
  assert.equal(readingActions({ needsImage: "true" }, term).needsImage, false);
});

test("a visual request with no usable text can suggest a crop without guessing", async () => {
  const question = "¿Qué representa la leyenda?";
  const result = await groundedAnswer({ question, sources: [], mode: "strict",
    sendModel: async () => JSON.stringify({ claims: [], needsImage: true, searchTerm: "leyenda" }) });
  assert.ok(result.notice);
  assert.equal(result.needsImage, true);
  assert.equal(result.searchTerm, "leyenda");
  assert.deepEqual(result.claims, []);
});

test("follow-ups require a supported claim, exact citation and explicit review", async () => {
  const quote = "La muestra " + randomUUID() + " se mantuvo a -7 °C.";
  const page = 1 + Math.floor(Math.random() * 100);
  const followUp = "¿A qué temperatura se mantuvo la muestra?";
  for (const [status, accepted, validQuote, show] of [
    ["supported", true, true, true], ["supported", false, true, false],
    ["insufficient", true, true, false], ["supported", true, false, false]
  ]) {
    const prompts = [];
    const answer = await groundedAnswer({
      question: "¿Qué ocurrió?", level: "advanced", mode: "strict",
      sources: [{ id: "s1", page, quote, start_word: 0, end_word: quote.split(" ").length - 1 }],
      sendModel: async prompt => {
        prompts.push(prompt);
        return JSON.stringify(prompts.length === 1 ? { claims: [{ text: "Se mantuvo a -7 °C.", followUp,
          sources: ["s1"], anchors: [{ sourceId: "s1", quote: validQuote ? quote : quote.replace("-7", "+7") }] }] }
          : { reviews: [{ id: 1, status, relevance: "direct", followUpAccepted: accepted }] });
      }
    });
    assert.ok(prompts[0].includes(teachingStyle("advanced")));
    assert.equal(prompts.length, validQuote ? 2 : 1);
    if (validQuote) assert.ok(prompts[1].includes(followUp));
    assert.equal(answer.followUp || "", show ? followUp : "");
    if (show) assert.equal(answer.claims[0].sources[0].page, page);
  }
});

test("visual review receives the entire formatted answer and rejects uncertain relationships", async () => {
  const prompts = [];
  const explanation = "## Route\n1. A to B\n2. B to C";
  const result = await explainVisualGrounded({ question: "Describe the connections", context: {}, page: 8,
    level: "beginner", sendModel: async p => {
      prompts.push(p);
      return JSON.stringify(prompts.length === 1 ? { explanation } : { supported: false });
    } });
  assert.ok(prompts[0].includes(teachingStyle("beginner")));
  assert.equal(JSON.parse(prompts[1].split("\n").at(-1)).explanation, explanation);
  assert.equal(result.explanation, "");
});

test("Copilot uses the selected live ID and never silently falls back", async () => {
  let saved;
  const id = "vendor/" + randomUUID();
  const model = { id, name: "Available", countTokens: async () => 2, maxInputTokens: 10,
    capabilities: { supportsImageToText: false }, sendRequest: async () => ({ text: ["selected"] }) };
  let models = [{ id: "other" }, model];
  const vscode = { lm: { selectChatModels: async () => models },
    LanguageModelChatMessage: { User: value => value },
    window: { showQuickPick: async options => options.find(x => x.model === id || x.id === "copilot") } };
  const context = { globalState: { get: () => saved, update: (k, v) => { saved = v; } } };
  await chooseProvider(vscode, context, restoreChoice(context));
  const provider = providerFor(vscode, null, restoreChoice(context));
  assert.ok(provider.destination.includes(id));
  const ask = await provider.connect({}, 100);
  assert.equal(await ask("query"), "selected");
  await assert.rejects(provider.connect({}, 100, true), /image support/);
  models = models.slice(0, 1);
  await assert.rejects(provider.connect({}, 100), /unavailable/);
});
