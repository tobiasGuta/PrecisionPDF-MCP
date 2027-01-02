"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { providerFor, chooseProvider, restoreChoice, forgetKey } = require("../providers");
const { groundedAnswer } = require("../grounding");

const token = { onCancellationRequested: () => ({ dispose() {} }) };
const secrets = { get: async () => "test-key" };

function response(id, text) {
  if (id === "openai") return Response.json({ status: "completed",
    output: [{ type: "reasoning" }, { type: "message", content: [{ type: "output_text", text }] }] });
  if (id === "gemini") return Response.json({ candidates: [{ finishReason: "STOP",
    content: { parts: [{ thought: true, text: "private" }, { text }] } }] });
  return Response.json({ done: true, message: { content: text } });
}

for (const id of ["openai", "gemini", "ollama"]) {
  test(id + " sends only the chosen prompt and crop to its fixed endpoint", async () => {
    let sent;
    const provider = providerFor({}, id === "ollama" ? null : secrets, { id, model: "model-1" },
      async (url, options) => { sent = { url, ...options }; return response(id, "reply"); });
    const ask = await provider.connect(token, 16000, true);
    assert.equal(await ask("question", "cG5n"), "reply");
    assert.equal(sent.redirect, "error");
    assert.equal(sent.method, "POST");
    assert.doesNotMatch(sent.url + sent.body, /test-key/);
    const body = JSON.parse(sent.body);
    if (id === "openai") {
      assert.equal(sent.url, "https://api.openai.com/v1/responses");
      assert.equal(sent.headers.Authorization, "Bearer test-key");
      assert.equal(body.store, false);
      assert.equal(body.input[0].content[1].image_url, "data:image/png;base64,cG5n");
    } else if (id === "gemini") {
      assert.equal(sent.url, "https://generativelanguage.googleapis.com/v1beta/models/model-1:generateContent");
      assert.equal(sent.headers["x-goog-api-key"], "test-key");
      assert.equal(body.contents[0].parts[1].inline_data.data, "cG5n");
    } else {
      assert.equal(sent.url, "http://127.0.0.1:11434/api/chat");
      assert.deepEqual(body.messages[0].images, ["cG5n"]);
      assert.equal(body.stream, false);
    }
  });

  test(id + " keeps the approved model for review and hides rejected claims", async () => {
    const choice = { id, model: "model-1" };
    const calls = [];
    const quote = "It rained on Tuesday.";
    const provider = providerFor({}, secrets, choice, async (url, options) => {
      calls.push(url + options.body);
      return response(id, JSON.stringify(calls.length === 1 ? {
        claims: ["It rained.", "It snowed."].map(text => ({ text, sources: ["s1"], anchors: [{ sourceId: "s1", quote }] }))
      } : { reviews: [{ id: 1, status: "supported", relevance: "direct" },
        { id: 2, status: "contradicted", relevance: "direct" }] }));
    });
    choice.model = "other";
    choice.id = "copilot";
    const result = await groundedAnswer({ question: "What happened?", mode: "contextual",
      sources: [{ id: "s1", page: 1, start_word: 0, end_word: 3, quote }],
      sendModel: await provider.connect(token, 16000) });
    assert.equal(calls.length, 2);
    for (const call of calls) assert.match(call, /model-1/);
    assert.equal(result.claims.length, 1);
    assert.equal(result.claims[0].sources[0].quote, quote);
    assert.doesNotMatch(result.text, /snowed/);
  });
}

test("the provider picker stores only the model and provider in ordinary state", async t => {
  t.mock.method(globalThis, "fetch", async () => Response.json({ data: [{ id: "model-1" }] }));
  const state = new Map();
  const keys = new Map();
  const context = { globalState: { get: k => state.get(k), update: (k, v) => state.set(k, v) },
    secrets: { get: k => keys.get(k), store: (k, v) => keys.set(k, v), delete: k => keys.delete(k) } };
  const vscode = { ProgressLocation: { Notification: 1 }, window: {
    withProgress: (_, fn) => fn(null, token),
    showQuickPick: items => items.find(x => x.id === "openai" || x.model === "model-1"),
    showInputBox: options => options.password ? "test-key" : "model-1" } };
  assert.equal(restoreChoice(context).id, "copilot");
  await chooseProvider(vscode, context, restoreChoice(context));
  assert.deepEqual(restoreChoice(context), { id: "openai", model: "model-1" });
  assert.deepEqual([...keys.values()], ["test-key"]);
  await forgetKey(vscode, context);
  assert.equal(keys.size, 0);
  await assert.rejects(providerFor(vscode, context.secrets, restoreChoice(context)).connect(token, 500), /API key/);
});

test("unknown providers and invalid model paths fail before any request", () => {
  assert.throws(() => providerFor({}, secrets, { id: "openai", model: "sk-test-credential" }), /Invalid/);
  for (const id of ["unknown", "constructor", "gemini", "openai"]) {
    assert.throws(() => providerFor({}, secrets, { id, model: "../bad" }), /Invalid/);
  }
});

test("provider errors, incomplete outputs and oversize bodies never leak into chat", async () => {
  for (const bad of [
    () => new Response("private", { status: 401 }),
    () => response("openai", "private"),
    () => Response.json({ status: "incomplete", output: [] }),
    () => new Response("x".repeat(1048577)),
    () => { throw new Error("test-key private"); }
  ]) {
    const ask = await providerFor({}, secrets, { id: "openai", model: "test" }, bad).connect(token, 3);
    await assert.rejects(ask("private"), err => err.message.includes("OpenAI") && !/test-key|private/.test(err.message));
  }
});

test("cancellation aborts the in-flight fetch and releases the listener", async () => {
  let cancel, disposed;
  const t = { onCancellationRequested(fn) { cancel = fn; return { dispose() { disposed = true; } }; } };
  const ask = await providerFor({}, secrets, { id: "gemini", model: "test" },
    (_, { signal }) => new Promise((resolve, reject) => signal.addEventListener("abort", () => reject(new Error()))))
    .connect(t, 500);
  const pending = ask("query");
  t.isCancellationRequested = true;
  cancel();
  await assert.rejects(pending, /cancelled/);
  assert.equal(disposed, true);
});

test("Copilot enforces input and output budgets and selects a visual model", async () => {
  let sent;
  const visual = { capabilities: { supportsImageToText: true }, maxInputTokens: 5,
    countTokens: () => 3, sendRequest: ([message]) => { sent = message; return { text: ["ab", "cd"] }; } };
  const vscode = { lm: { selectChatModels: () => [{}, visual] }, LanguageModelTextPart: class {},
    LanguageModelDataPart: { image: () => "image" }, LanguageModelChatMessage: { User: x => x } };
  const ask = await providerFor(vscode).connect(token, 3, true);
  await assert.rejects(ask("visual", "cG5n"), /too much/);
  assert.equal(sent[1], "image");
  visual.maxInputTokens = 1;
  await assert.rejects(ask("text"), /context limit/);
});

test("tutor names the destination before any key lookup or model request and keeps the approved destination", async () => {
  const { attachTutor } = require("../tutor_controller");
  const { TutorSession } = require("../session");
  const { fileVersion } = require("../reader_process");
  const backend = { root: __dirname, filename: "providers.test.js" };
  const quote = "The offset is -32 bytes.";
  const page = { page: 1, sha256: "fingerprint", fileVersion: await fileVersion(backend),
    words: quote.split(" ").map(word => [0, 0, 1, 1, word]) };
  let approved = false, count = 0, keyReads = 0, prompt, saved;
  const requests = [];
  const selected = providerFor({}, { get: () => { keyReads++; return "test-key"; } },
    { id: "openai", model: "model-1" }, async (url, options) => {
      requests.push(JSON.parse(options.body));
      return response("openai", JSON.stringify(++count === 1 ?
        { claims: [{ text: quote, sources: ["s1"], anchors: [{ sourceId: "s1", quote }] }] } :
        { reviews: [{ id: 1, status: "supported", relevance: "direct" }] }));
    });
  let current = selected;
  const vscode = {
    window: { showWarningMessage(message, options, action) {
      prompt = message;
      if (approved) { current = providerFor({}); return action; }
    } },
    CancellationTokenSource: class { token = token; dispose() {} }
  };
  const tutor = attachTutor({ vscode, getProvider: () => current, panel: { onDidDispose() {} },
    backend, pins: [], session: new TutorSession(), send() {}, currentPage: () => page,
    selectedQuote: () => "", isDisposed: () => false, isPageLoading: () => false,
    isGuidedWorking: () => false, onTurnSaved: turn => { saved = turn; } });
  const request = { scope: "page", question: "What is the offset?", page: 1, fingerprint: page.sha256 };
  await tutor.explain(request);
  assert.match(prompt, /OpenAI API · model-1/);
  assert.equal(keyReads, 0);
  assert.equal(requests.length, 0);
  approved = true;
  await tutor.explain(request);
  assert.equal(keyReads, 1);
  assert.equal(requests.length, 2);
  assert.equal(saved.provider, "OpenAI API · model-1");
  assert.equal(saved.citations[0].quote, quote);
});

test("Copilot hides a core-only rejection without resending the question", async () => {
  const denied = { id:"restricted-model", countTokens:()=>1, maxInputTokens:100,
    sendRequest() { throw new Error("Model is only available to VS Code core."); } };
  const available = {id:"other"};
  const vscode = {lm:{selectChatModels:()=>[denied,available]},LanguageModelChatMessage:{User:x=>x},
    window:{showQuickPick(items) {
      if (items.some(item=>item.id==="copilot")) return items.find(item=>item.id==="copilot");
      assert.deepEqual(items.map(item=>item.model),[undefined,"other"]);
      return undefined;
    }}};
  const ask = await providerFor(vscode,null,{id:"copilot",model:denied.id}).connect(token,500);
  await assert.rejects(ask("text"),/internal use/);
  await chooseProvider(vscode, {}, {id:"copilot"});
});
