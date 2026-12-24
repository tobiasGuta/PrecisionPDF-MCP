"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { EventEmitter } = require("node:events");
const { SpeechService, plainSpeech } = require("../speech");

test("Markdown is converted to plain local narration", () => {
  assert.equal(plainSpeech("## Overview\n**Neural networks** use [layers](https://example.com)."),
    "Overview Neural networks use layers.");
});

test("narration preserves inequalities, signed values, and units through markup cleanup", () => {
  assert.equal(plainSpeech("## Limits\n**If x < y and y > z**, use -2 °C and 5 µg."),
    "Limits If x < y and y > z, use -2 °C and 5 µg.");
  assert.equal(plainSpeech("x &lt; y, a_b = 3 * 2, and <em>keep</em> the bound."),
    "x < y, a_b = 3 * 2, and keep the bound.");
  assert.equal(plainSpeech("The branch uses a<b && c>d."), "The branch uses a<b && c>d.");
});
class FakeChild extends EventEmitter {
  constructor() {
    super();
    this.killed = false;
    this.input = "";
    this.writes = [];
    this.stdin = new EventEmitter();
    this.stdin.write = value => { this.writes.push(value); this.input = value; return true; };
    this.stdin.end = value => { if (value !== undefined) { this.writes.push(value); this.input = value; } };
    this.stdout = new EventEmitter();
    this.stdout.setEncoding = () => {};
    this.stderr = new EventEmitter();
  }
  kill() { this.killed = true; }
  reply(value) { this.stdout.emit("data", JSON.stringify(value) + "\n"); }
}

test("Read aloud generates only after explicit request; stream, finish and stop", () => {
  const children = [], sent = [];
  const service = new SpeechService({
    repo: "/tmp/precisionpdf", home: "/home/test", fileExists: () => true,
    processFactory: () => { const c = new FakeChild(); children.push(c); return c; },
    send: message => sent.push(message)
  });
  assert.equal(children.length, 0);
  service.speak(5, "Speak this.");
  assert.equal(children.length, 1);
  assert.deepEqual(JSON.parse(children[0].input), { id: 1, text: "Speak this." });
  children[0].reply({ id: 1, type: "audio", data: "UklGRg==" });
  children[0].reply({ id: 1, type: "done" });
  assert(sent.some(message => message.type === "speech-audio" && message.turnId === 5));
  assert(sent.some(message => message.type === "speech-done" && message.turnId === 5));
  service.stop();
  assert.equal(children[0].killed, false);
  service.dispose();
  assert(children[0].killed);
});

test("Stop cancels a running synthesis; later output is ignored", () => {
  const children = [], sent = [];
  const service = new SpeechService({
    repo: "/tmp/precisionpdf", home: "/home/test", fileExists: () => true,
    processFactory: () => { const c = new FakeChild(); children.push(c); return c; },
    send: value => sent.push(value)
  });
  service.speak(1, "First speech");
  service.stop();
  assert(children[0].killed);
  children[0].reply({ id: 1, type: "audio", data: "UklGRg==" });
  assert(!sent.some(v => v.type === "speech-audio"));
  service.dispose();
});

test("Sequential requests reuse one warm worker until disposed", () => {
  const children = [], sent = [];
  const service = new SpeechService({
    repo: "/tmp/precisionpdf", home: "/home/test", fileExists: () => true,
    processFactory: () => { const c = new FakeChild(); children.push(c); return c; },
    send: value => sent.push(value)
  });
  service.speak(1, "First passage.");
  children[0].reply({ id: 1, type: "audio", data: "UklGRg==" });
  children[0].reply({ id: 1, type: "done" });
  service.speak(2, "Second passage.");
  assert.equal(children.length, 1);
  assert.equal(children[0].writes.length, 2);
  assert.deepEqual(JSON.parse(children[0].writes[1]), { id: 2, text: "Second passage." });
  // Stale chunk from an earlier request id is ignored.
  children[0].reply({ id: 1, type: "audio", data: "UklGRg==" });
  assert.equal(sent.filter(m => m.type === "speech-audio" && m.turnId === 2).length, 0);
  children[0].reply({ id: 2, type: "audio", data: "UklGRg==" });
  children[0].reply({ id: 2, type: "done" });
  assert.equal(sent.filter(m => m.type === "speech-audio" && m.turnId === 2).length, 1);
  service.dispose();
  assert.equal(children[0].killed, true);
});

test("Idle timeout shuts down an unused warm worker", async () => {
  const children = [];
  const service = new SpeechService({
    repo: "/tmp/precisionpdf", home: "/home/test", fileExists: () => true, idleMs: 25,
    processFactory: () => { const c = new FakeChild(); children.push(c); return c; },
    send: () => {}
  });
  service.speak(1, "Short clip.");
  children[0].reply({ id: 1, type: "done" });
  assert.equal(children[0].killed, false);
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.equal(children[0].killed, true);
  service.dispose();
});

test("Rejects overlong narration without starting Kokoro", () => {
  const sent = [];
  const service = new SpeechService({ repo: "/tmp", send: value => sent.push(value) });
  service.speak(1, "A".repeat(3501));
  assert.equal(sent[0].type, "speech-error");
  service.dispose();
});

// The message sender must exist before the speech service is constructed.
test("extension initializes speech after the webview sender", () => {
  const fs = require("node:fs");
  const ext = fs.readFileSync(require("node:path").join(__dirname, "..", "extension.js"), "utf8");
  assert(ext.indexOf("const send = (message)") < ext.indexOf("const speech = new SpeechService"));
});

test("guided explanations use local speech at the selected speed", () => {
  const child = new FakeChild();
  const messages = [];
  const speech = new SpeechService({
    repo: "/tmp/precisionpdf", fileExists: () => true, processFactory: () => child,
    send: message => messages.push(message)
  });
  try {
    speech.speak("guide", "**The source explains a concept.**", { speed: 0.8 });
    assert.deepEqual(JSON.parse(child.input), { id: 1, text: "The source explains a concept.", speed: 0.8 });
    child.reply({ id: 1, type: "audio", data: "UklGRg==" });
    assert.deepEqual(messages.at(-1), { type: "speech-audio", turnId: "guide", data: "UklGRg==" });
  } finally {
    speech.dispose();
  }
});
