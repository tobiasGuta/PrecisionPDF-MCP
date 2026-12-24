"use strict";

const { spawn } = require("node:child_process");
const path = require("node:path");
const os = require("node:os");
const fs = require("node:fs");

const MAX_TEXT = 3500;
const MAX_LINE = 3 * 1024 * 1024;
const MAX_TIME_MS = 240000;
const DEFAULT_IDLE_MS = 180000;

function plainSpeech(markdown) {
  return String(markdown || "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/<(p|strong|b|em|i|span|code|sub|sup)>(.*?)<\/\1>/gis, "$2")
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/^[ \t]*#{1,6}[ \t]+/gm, "")
    .replace(/\*\*([^*\n]+)\*\*|~~([^~\n]+)~~/g, (_, bold, strike) => bold ?? strike)
    .replace(/(?<!\w)([*_])([^\s*_][^*_\n]*?)\1(?!\w)/g, "$2")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ").trim();
}

class SpeechService {
  constructor({ repo, send, processFactory = spawn, home = os.homedir(), fileExists = fs.existsSync, idleMs = DEFAULT_IDLE_MS }) {
    this.repo = repo;
    this.send = send;
    this.processFactory = processFactory;
    this.home = home;
    this.fileExists = fileExists;
    this.idleMs = idleMs;
    this.worker = null;
    this.active = null;
    this.timer = null;
    this.idleTimer = null;
    this.requestSerial = 0;
    this.closed = false;
  }

  shutdownWorker() {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
    const worker = this.worker;
    this.worker = null;
    if (worker) {
      worker.busy = false;
      worker.proc.kill();
    }
  }

  scheduleIdle() {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
    if (this.worker && !this.worker.busy && !this.closed && this.idleMs > 0) {
      this.idleTimer = setTimeout(() => this.shutdownWorker(), this.idleMs);
      this.idleTimer.unref?.();
    }
  }

  stop() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const current = this.active;
    this.active = null;
    if (current) this.shutdownWorker();
  }

  dispose() {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.active = null;
    this.shutdownWorker();
  }

  failCurrent(error) {
    const current = this.active;
    if (!current) return;
    this.stop();
    this.send({ type: "speech-error", turnId: current.turnId, message: String(error).slice(0, 500) });
  }

  refreshTimer() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.failCurrent("Voice generation timed out."), MAX_TIME_MS);
  }

  spawnWorker(python, script) {
    const proc = this.processFactory(python, [script], {
      cwd: this.repo, stdio: ["pipe", "pipe", "pipe"]
    });
    const worker = { proc, buffer: "", busy: false };
    this.worker = worker;

    proc.stdout.setEncoding("utf8");
    proc.stdout.on("data", (data) => {
      if (this.worker !== worker) return;
      worker.buffer += data;
      if (worker.buffer.length > MAX_LINE) {
        if (this.active?.worker === worker) this.failCurrent("Voice output exceeded the safety limit.");
        else this.shutdownWorker();
        return;
      }
      let at;
      while ((at = worker.buffer.indexOf("\n")) !== -1) {
        const line = worker.buffer.slice(0, at);
        worker.buffer = worker.buffer.slice(at + 1);
        const current = this.active;
        if (!current || current.worker !== worker) continue;
        let event;
        try { event = JSON.parse(line); }
        catch (_) { this.failCurrent("Invalid voice worker response."); return; }
        if (event.id !== undefined && event.id !== current.requestId) continue;
        if (event.type === "audio" && typeof event.data === "string" &&
            event.data.length < MAX_LINE && /^[A-Za-z0-9+/]+={0,2}$/.test(event.data)) {
          this.refreshTimer();
          let span;
          if (current.source && Number.isInteger(event.start) && Number.isInteger(event.end) &&
              event.start >= 0 && event.end >= event.start && current.source.start_word + event.end <= current.source.end_word) {
            const { page, fingerprint, start_word } = current.source;
            span = { page, fingerprint, start: start_word + event.start, end: start_word + event.end };
          }
          this.send({ type: "speech-audio", turnId: current.turnId, data: event.data, ...(span ? { span } : {}) });
        } else if (event.type === "done") {
          current.receivedDone = true;
          worker.busy = false;
          if (this.timer) clearTimeout(this.timer);
          this.timer = null;
          this.active = null;
          this.send({ type: "speech-done", turnId: current.turnId });
          this.scheduleIdle();
        } else if (event.type === "error") {
          this.failCurrent(event.message || "Local speech synthesis failed.");
          return;
        } else {
          this.failCurrent("Unexpected message from local voice worker.");
          return;
        }
        if (this.worker !== worker) return;
      }
    });
    proc.stderr.on("data", () => {}); // avoid leaking runtime diagnostic details to the webview
    proc.on("error", (error) => {
      if (this.worker !== worker) return;
      if (this.active?.worker === worker) this.failCurrent("Unable to start Kokoro: " + error.message);
      else this.shutdownWorker();
    });
    proc.on("close", (code) => {
      if (this.worker !== worker) return;
      const current = this.active;
      if (current?.worker === worker && !current.receivedDone) {
        this.failCurrent("Kokoro exited before audio was ready (code " + code + ").");
      } else {
        if (this.idleTimer) clearTimeout(this.idleTimer);
        this.idleTimer = null;
        this.worker = null;
      }
    });
    proc.stdin.on("error", (error) => {
      if (this.worker !== worker) return;
      if (this.active?.worker === worker) this.failCurrent("Voice worker input failed: " + error.message);
      else this.shutdownWorker();
    });
    return worker;
  }

  speak(turnId, markdown, { verbatim = false, source, speed = 1 } = {}) {
    if (this.closed) return;
    this.stop();
    const text = verbatim ? markdown.trim() : plainSpeech(markdown);
    const validTurn = turnId === "guide" || turnId === "recap" || (Number.isSafeInteger(turnId) && turnId >= 0);
    if (!validTurn || !text || text.length > (source ? 24000 : MAX_TEXT)) {
      this.send({ type: "speech-error", turnId,
        message: source ? "This page is too long to narrate at once. Select a passage." :
          "Narration currently supports text up to 3,500 characters." });
      return;
    }
    const python = path.join(this.home, ".cache", "precisionpdf-kokoro", ".venv", "bin", "python");
    const script = path.join(this.repo, "experiments", "kokoro_speech_worker.py");
    if (!this.fileExists(python) || !this.fileExists(script)) {
      this.send({ type: "speech-error", turnId,
        message: "Local Kokoro installation not found. Run the Fedora setup in experiments/KOKORO_VOICE_PROBE.md." });
      return;
    }

    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
    const worker = this.worker && !this.worker.busy ? this.worker : this.spawnWorker(python, script);
    const requestId = ++this.requestSerial;
    worker.busy = true;
    this.active = { worker, turnId, requestId, source, receivedDone: false };
    this.send({ type: "speech-start", turnId });
    this.refreshTimer();
    const request = { id: requestId, text };
    if (source) request.follow = true;
    if (speed === 0.8 || speed === 1.2) request.speed = speed;
    worker.proc.stdin.write(JSON.stringify(request) + "\n");
  }
}

module.exports = { SpeechService, plainSpeech, DEFAULT_IDLE_MS };
