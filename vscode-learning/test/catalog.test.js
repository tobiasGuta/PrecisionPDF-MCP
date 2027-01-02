"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { agyModels, agyEfforts } = require("../model_catalog");
const { httpModels } = require("../http_catalog");

test("Antigravity catalogs support tabular and structured output and fixed budgets", () => {
  assert.deepEqual(agyModels("Fetching available models...\nalpha-id\tAlpha Model\n"), [{model:"alpha-id",label:"Alpha Model"}]);
  assert.deepEqual(agyModels('[{"id":"one","name":"First","hidden":true},{"id":"next","name":"Another"}]').map(r=>r.model), ["next"]);
  assert.deepEqual(agyEfforts('{"result":{"response":"Available levels: low, high, max"}}'), ["low","high","max"]);
  assert.deepEqual(agyEfforts('{"adjustable":false,"available":["low"]}'), []);
  assert.deepEqual(agyEfforts('{"supportedReasoningEfforts":[{"reasoningEffort":"future"}]}'), ["future"]);
});

test("catalog requests isolate credentials and filter Gemini capabilities across pages", async () => {
  const token = {onCancellationRequested:()=>({dispose(){}})};
  let calls = 0;
  const models = await httpModels("gemini", "dummy", token, async (url, options) => {
    assert.equal(options.redirect, "error");
    assert.equal(options.headers["x-goog-api-key"], "dummy");
    assert.ok(!url.includes("dummy"));
    if (++calls === 1) return Response.json({models:[{name:"models/other"}],nextPageToken:"x &y"});
    assert.ok(url.includes("x%20%26y"));
    return Response.json({models:[{name:"models/choice", supportedGenerationMethods:["generateContent"]}]});
  });
  assert.deepEqual(models.map(m=>m.model), ["choice"]);
  await httpModels("ollama", "dummy", token, async (url, options) => {
    assert.equal(url,"http://127.0.0.1:11434/api/tags");
    assert.deepEqual(options.headers,{});
    return Response.json({models:[]});
  });
});
