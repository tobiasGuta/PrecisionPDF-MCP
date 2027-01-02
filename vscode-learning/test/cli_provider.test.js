"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { providerFor, chooseProvider, restoreChoice } = require("../providers");
const { groundedAnswer } = require("../grounding");

const token = { onCancellationRequested: () => ({ dispose() {} }) };
const synthetic = { skip: process.platform === "win32" };

// Execute a real child process with synthetic responses and no credentials or network.
function fixture(t, id, behavior = "normal") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mock cli "));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const exe = path.join(dir, "test-cli");
  const log = path.join(dir, "calls");
  fs.writeFileSync(exe, `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
const codex = ${id === "codex"};
const behavior = ${JSON.stringify(behavior)};
if (args.includes("app-server")) {
  require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
    const {id,method,params} = JSON.parse(line);
    if (method === "initialize") console.log(JSON.stringify({id,result:{}}));
    if (method === "model/list") console.log(JSON.stringify({id,result:params.cursor ?
      {data:[{model:"test-model",supportedReasoningEfforts:[{reasoningEffort:"adaptive"}]}]} :
      {data:[{model:"hidden",hidden:true}],nextCursor:"more"}}));
  });
  return;
}
if (args.includes("models")) {
  console.log(JSON.stringify({models:[{id:"Example (High)"}]}));
  return;
}
if (args.includes("/effort")) {
  console.log(JSON.stringify({response:{available_efforts:["adaptive","low"]}}));
  return;
}
const input = fs.readFileSync(0, "utf8");
const login = args.includes("login");
const image = args.includes("--image") && args[args.indexOf("--image")+1];
const prompt = login || codex ? input : JSON.parse(input).message.content;
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({args, prompt, cwd:process.cwd(),
  image:image && fs.readFileSync(image,"utf8"), secret:process.env.OPENAI_API_KEY || process.env.GEMINI_API_KEY
})+"\\n");
if (login) {
  if (behavior === "logout") process.exit(1);
  console.error(behavior === "key" ? "Logged in using an API key" : "Logged in using ChatGPT");
  process.exit(0);
}
if (behavior === "hang") { setInterval(() => {}, 1000); return; }
if (behavior === "bad") { console.log("private-data"); return; }
if (behavior === "error") { console.error("private-data"); process.exit(1); }
if (behavior === "overflow") { console.log("x".repeat(2200000)); return; }
const out = obj => console.log(JSON.stringify(obj));
const answer = prompt.includes('"reviews"') ?
  {reviews:[{id:1,status:"supported",relevance:"direct"},{id:2,status:"contradicted",relevance:"direct"}]} :
  {claims:["The sample grew.", "The sample shrank."].map(text => ({text, sources:["s1"],
    anchors:[{sourceId:"s1",quote:"The sample grew."}]}))};
if (codex) {
  out({type:"thread.started"});
  out({type:"turn.started"});
  if (behavior === "tool") out({type:"item.started",item:{type:"command_execution"}});
  out({type:"item.completed",item:{type:"agent_message",text:JSON.stringify(answer)}});
  if (behavior !== "partial") out({type:"turn.completed"});
} else {
  out({event:"init",init:{tools:[]}});
  out({event:"step_update",step_update:{step_type:behavior === "tool" ? "tool" : "agent_response",text_delta:"ignored"}});
  out({event:"result",result:{status:behavior === "partial" ? "FAILED" : "SUCCESS",response:JSON.stringify(answer)}});
}
`, { mode: 0o700 });
  const vscode = { workspace: { isTrusted: true, getConfiguration: () => ({ get: () => exe }) } };
  return { vscode, provider: providerFor(vscode, null, { id }),
    calls: () => fs.existsSync(log) ? fs.readFileSync(log,"utf8").trim().split("\n").map(JSON.parse) : [] };
}

for (const id of ["codex", "antigravity"]) {
  test(id + " signs in without an API key prompt and preserves the chosen model", synthetic, async t => {
    const { vscode, calls } = fixture(t, id);
    const model = id === "codex" ? "test-model" : "Example (High)";
    const context = { globalState: { get: () => saved, update: (_, data) => { saved = data; } } };
    let saved;
    vscode.ProgressLocation = { Notification: 1 };
    vscode.window = { showQuickPick: items => {
        assert.ok(!items.find(x => x.model === "hidden"));
        return items.find(x => x.id === id || x.model === model || x.effort === "adaptive");
      },
      showInputBox: options => { assert.ok(!options.password); return model; },
      withProgress: (_, fn) => fn(null, token) };
    await chooseProvider(vscode, context, { id: "copilot" });
    assert.deepEqual(restoreChoice(context), { id, model, effort: "adaptive" });
    const provider = providerFor(vscode, null, saved);
    assert.match(provider.destination, /cloud account quota/);
    const ask = await provider.connect(token, 16000);
    await ask("example");
    const args = calls().at(-1).args;
    assert.equal(args[args.indexOf("--model")+1], model);
    if (id === "codex") assert.ok(args.includes('model_reasoning_effort="adaptive"'));
    else assert.equal(args[args.indexOf("--effort")+1], "adaptive");
    assert.match(provider.label, /adaptive/);
    assert.throws(() => providerFor(vscode, null, { id, model, effort: "--config" }), /Invalid/);
    assert.throws(() => providerFor(vscode, null, { id, model: "--help" }), /Invalid/);
  });

  test(id + " keeps only reviewed PDF evidence through the CLI default", synthetic, async t => {
    const previous = process.env.OPENAI_API_KEY;
    process.env.OPENAI_API_KEY = "fixture-key";
    t.after(() => { if (previous === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = previous; });
    const { provider, calls } = fixture(t, id);
    const result = await groundedAnswer({ question: "What changed?", mode: "contextual",
      sources: [{ id: "s1", page: 2, start_word: 0, end_word: 2, quote: "The sample grew." }],
      sendModel: await provider.connect(token, 16000) });
    assert.equal(result.claims.length, 1);
    assert.equal(result.claims[0].sources[0].page, 2);
    assert.doesNotMatch(result.text, /shrank/);
    const [login, ...requests] = calls();
    assert.deepEqual(login.args, id === "codex" ? ["login","status"] : ["--no-server","login","--status"]);
    assert.equal(login.prompt, "");
    assert.equal(requests.length, 2);
    for (const { args, cwd, prompt, secret } of requests) {
      assert.equal(secret, undefined);
      assert.equal(fs.existsSync(cwd), false);
      assert.ok(!args.includes("--model"));
      assert.doesNotMatch(args.join(" "), /sample grew/);
      assert.match(prompt, /sample grew/);
      if (id === "codex") {
        assert.ok(args.includes("read-only") && args.includes("--ignore-user-config") && args.includes("--ephemeral"));
        assert.equal(args.at(-1), "-");
      } else {
        const settings = JSON.parse(args[args.indexOf("--settings")+1]);
        assert.equal(settings.toolPermission, "strict");
        assert.ok(settings.permissions.deny.includes("mcp(*)"));
        assert.ok(args.includes("--disable-slash-commands"));
      }
    }
  });

  test(id + " refuses missing login, untrusted workspaces and incomplete or unsafe replies", synthetic, async t => {
    const loggedOut = fixture(t, id, "logout");
    await assert.rejects(loggedOut.provider.connect(token, 16000), /login/);
    assert.equal(loggedOut.calls().length, 1);
    loggedOut.vscode.workspace.isTrusted = false;
    await assert.rejects(loggedOut.provider.connect(token, 16000), /trusted workspace/);
    for (const behavior of ["tool", "partial", "error", "bad", "overflow"]) {
      const { provider, calls } = fixture(t, id, behavior);
      const ask = await provider.connect(token, 16000);
      await assert.rejects(ask("private-data"), e => !/private-data/.test(e.message) && /CLI|failed|too much/.test(e.message));
      assert.equal(fs.existsSync(calls().at(-1).cwd), false);
    }
  });
}

test("image region data is temporary and only goes to Codex", synthetic, async t => {
  const agy = fixture(t, "antigravity");
  await assert.rejects(agy.provider.connect(token, 16000, true), /text only/);
  assert.deepEqual(agy.calls(), []);
  const { provider, calls } = fixture(t, "codex");
  const ask = await provider.connect(token, 16000, true);
  await ask("describe", "cG5n");
  assert.equal(calls()[1].image, "png");
  assert.equal(fs.existsSync(calls()[1].cwd), false);
  await assert.rejects(fixture(t,"codex","key").provider.connect(token, 100), /choose ChatGPT/);
});

test("cancelling a CLI request releases the listener and removes the crop", synthetic, async t => {
  const { provider, calls } = fixture(t, "codex", "hang");
  let cancel;
  const source = { onCancellationRequested(fn) { cancel = fn; return { dispose() { cancel = null; } }; } };
  const ask = await provider.connect(source, 16000, true);
  const pending = ask("describe", "cG5n");
  for (let i = 0; i < 200 && calls().length < 2; i++) await new Promise(resolve => setTimeout(resolve, 10));
  source.isCancellationRequested = true;
  cancel();
  await assert.rejects(pending, /cancelled/);
  assert.equal(cancel, null);
  assert.equal(fs.existsSync(calls()[1].cwd), false);
});

test("missing executable and relative custom paths fail before sending data", async () => {
  for (const location of ["./codex", path.resolve("missing-cli")]) {
    const vscode = { workspace: { isTrusted: true, getConfiguration: () => ({ get: () => location }) } };
    await assert.rejects(providerFor(vscode,null,{ id:"codex" }).connect(token, 100), /absolute|Cannot launch/);
  }
});

test("the request timeout stops a stalled CLI and cleans up its working directory", synthetic, async t => {
  const { provider, calls } = fixture(t, "antigravity", "hang");
  const ask = await provider.connect(token, 16000);
  const original = global.setTimeout;
  t.mock.method(global, "setTimeout", (fn, ms, ...args) => original(fn, ms === 120000 ? 600 : ms, ...args));
  await assert.rejects(ask("question"), /timed out/);
  assert.equal(fs.existsSync(calls()[1].cwd), false);
});
