"use strict";

const vscode = require("vscode");
const { chooseProvider, providerFor, restoreChoice, forgetKey } = require("./providers");
const path = require("node:path");
const fs = require("node:fs");
const { readerProcess, fileVersion } = require("./reader_process");
const { randomBytes } = require("node:crypto");
const { findWorkspacePdfs } = require("./pdf_picker");
const { TutorSession } = require("./session");
const { attachGuidedReading } = require("./guided_controller");
const { attachStudy, sourceFor } = require("./study");
const { attachTutor } = require("./tutor_controller");
const { SpeechService } = require("./speech");
const { findExistingBackend, isBackendRepo } = require("./backend");

async function resolveRepoPath() {
  const configuration = vscode.workspace.getConfiguration("precisionpdfLearning");
  const configured = configuration.get("repositoryPath");
  const known = findExistingBackend(configured, __dirname);
  if (known) return known;

  const message = configured
    ? "The configured PrecisionPDF Python backend could not be found. Select the root of your PrecisionPDF-MCP clone."
    : "PrecisionPDF Learning Mode needs its local Python backend. Select the root of your PrecisionPDF-MCP clone once.";
  const choice = await vscode.window.showWarningMessage(message, "Select Backend Folder");
  if (choice !== "Select Backend Folder") return null;
  const folders = await vscode.window.showOpenDialog({
    canSelectFiles: false,
    canSelectFolders: true,
    canSelectMany: false,
    openLabel: "Use PrecisionPDF Backend",
    title: "Select the PrecisionPDF-MCP repository root"
  });
  if (!folders || !folders.length) return null;
  const selected = path.resolve(folders[0].fsPath);
  if (!isBackendRepo(selected)) {
    vscode.window.showErrorMessage(
      "This folder is not a PrecisionPDF-MCP backend. Choose a PrecisionPDF-MCP clone matching this extension version."
    );
    return null;
  }
  try {
    await configuration.update("repositoryPath", selected, vscode.ConfigurationTarget.Global);
  } catch (error) {
    vscode.window.showErrorMessage("Could not save the PrecisionPDF backend path: " + error.message);
    return null;
  }
  return selected;
}

async function pickPdf() {
  const folders = vscode.workspace.workspaceFolders || [];
  if (!folders.length) {
    vscode.window.showWarningMessage("Open your PDF workspace folder before starting Learning Mode.");
    return;
  }
  const results = [];
  for (const folder of folders) {
    try {
      results.push(...await findWorkspacePdfs(vscode, folder));
    } catch (error) {
      vscode.window.showWarningMessage("Could not list PDFs in " + folder.name + ": " + error.message);
    }
  }
  if (!results.length) {
    vscode.window.showInformationMessage("No PDF files found in the open workspace.");
    return;
  }
  const chosen = await vscode.window.showQuickPick(results, {
    placeHolder: "Select a PDF to read in Learning Mode"
  });
  return chosen && {
    root: chosen.folder.uri.fsPath,
    filename: chosen.rel
  };
}

function makeHtml(context, webview) {
  const nonce = randomBytes(16).toString("hex");
  const mediaRoot = vscode.Uri.joinPath(context.extensionUri, "media");
  const uri = (filename) => webview.asWebviewUri(vscode.Uri.joinPath(mediaRoot, filename)).toString();
  return fs.readFileSync(path.join(context.extensionPath, "media", "viewer.html"), "utf8")
    .replaceAll("{{NONCE}}", nonce)
    .replaceAll("{{CSP}}", webview.cspSource)
    .replaceAll("{{CSS}}", uri("viewer.css"))
    .replaceAll("{{MARKDOWN_JS}}", uri("markdown.js"))
    .replaceAll("{{GUIDE_JS}}", uri("guide-viewer.js"))
    .replaceAll("{{SPEECH_JS}}", uri("speech-viewer.js"))
    .replaceAll("{{FIND_JS}}", uri("find-viewer.js"))
    .replaceAll("{{STUDY_JS}}", uri("study-viewer.js"))
    .replaceAll("{{REFERENCES_JS}}", uri("references.js"))
    .replaceAll("{{TUTOR_JS}}", uri("tutor-viewer.js"))
    .replaceAll("{{JS}}", uri("viewer.js"));
}

async function openLearningMode(context, uri, citation) {
  let picked = citation?.target;
  if (!picked && uri) {
    const folder = vscode.workspace.getWorkspaceFolder(uri);
    if (!folder || !/\.pdf$/i.test(uri.path)) return;
    picked = { root: folder.uri.fsPath, filename: path.relative(folder.uri.fsPath, uri.fsPath) };
  } else if (!picked) {
    picked = await pickPdf();
  }
  if (!picked) return;
  const repo = await resolveRepoPath();
  if (!repo) return;

  const panel = vscode.window.createWebviewPanel(
    "precisionpdfLearning", "PrecisionPDF Learning: " + path.basename(picked.filename).replace(/[\r\n\t]+/g, " "),
    vscode.ViewColumn.One,
    { enableScripts: true, retainContextWhenHidden: true,
      localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, "media")] }
  );

  const uv = vscode.workspace.getConfiguration("precisionpdfLearning").get("uvPath") || "uv";
  const backend = { uv, repo, ...picked };
  const positionKey = "precisionpdf.position:" + path.join(picked.root, picked.filename);
  const historyKey = "precisionpdf.history:" + path.join(picked.root, picked.filename);
  const position = context.workspaceState.get(positionKey);
  const savedTurns = [];
  const ocr = new Map();
  let ocrVersion;
  let ocrRevision = 0;
  let pageRequest = null;
  let disposed = false;
  let pageData = null;
  const session = new TutorSession();
  const pins = [];
  let loadSerial = 0;
  let recapSerial = 0;
  let tutor;

  function persistHistory() {
    if (!pageData) return;
    void context.workspaceState.update(historyKey, {
      fingerprint: pageData.sha256,
      pins: pins.slice(0, 3),
      turns: savedTurns.slice(-15),
      sessionTurns: session.turns.slice(-3)
    }).then(undefined, () => {});
  }

  function clearHistory() {
    savedTurns.length = 0;
    void context.workspaceState.update(historyKey, undefined).then(undefined, () => {});
  }

  function restoreHistory(loaded) {
    if (!loaded) return;
    const saved = context.workspaceState.get(historyKey);
    if (!saved || saved.fingerprint !== loaded.sha256) return;
    const restoredPins = Array.isArray(saved.pins)
      ? saved.pins.filter(pin => pin && pin.fingerprint === loaded.sha256).slice(0, 3)
      : [];
    if (restoredPins.length) {
      pins.splice(0, pins.length, ...restoredPins);
      send({ type: "pins", pins });
    }
    session.restore(saved.sessionTurns || []);
    const restoredTurns = Array.isArray(saved.turns) ? saved.turns.slice(-15) : [];
    savedTurns.splice(0, savedTurns.length, ...restoredTurns);
    tutor.restoreAnswers(savedTurns);
    if (savedTurns.length) {
      send({ type: "thread-restore", turns: savedTurns.map(({ citations, cardDraft, ...pub }) => pub) });
    }
  }

  const send = (message) => { if (!disposed) void panel.webview.postMessage(message); };
  const speech = new SpeechService({ repo, send });
  panel.onDidDispose(() => {
    disposed = true;
    pageRequest?.abort();
    speech.dispose();
  });

  function selectedQuote(message) {
    const { start, end, page, fingerprint } = message;
    if (!pageData || page !== pageData.page || fingerprint !== pageData.sha256 ||
        !Number.isSafeInteger(start) || !Number.isSafeInteger(end) ||
        start < 0 || end < start || end >= pageData.words.length) return "";
    return pageData.words.slice(start, end + 1).map(word => word[4]).join(" ");
  }

  const load = async (pageNumber, { zoom, language, restore, recap } = {}) => {
    const n = Number(pageNumber);
    if (!Number.isSafeInteger(n) || n < 1 || (pageData && n > pageData.pages)) {
      send({ type: "page-error", message: "Page is outside the document." });
      return null;
    }
    const requested = ++loadSerial;
    pageRequest?.abort();
    const request = new AbortController();
    pageRequest = request;
    send({ type: "loading", recap });
    try {
      const version = await fileVersion(backend);
      if (ocrVersion !== version) { ocr.clear(); ocrVersion = version; }
      const flags = ["--page", String(n)];
      if (Number.isFinite(zoom) && zoom > 0 && zoom <= 3) flags.push("--zoom", String(zoom));
      const cached = !language ? ocr.get(n) : undefined;
      const ocrLanguage = language || cached?.language;
      if (ocrLanguage) flags.push("--ocr-language", ocrLanguage);
      if (cached) flags.push("--cached-ocr");
      if (!pageData || pageData.fileVersion !== version) flags.push("--outline");
      const loaded = await readerProcess(backend, "reader_bridge", flags, request.signal, cached?.words);
      if (version !== await fileVersion(backend)) throw new Error("PDF changed while rendering. Try again.");
      if (requested !== loadSerial || disposed) return null;
      if (language) {
        ocr.set(n, { language, words: loaded.ocr_words });
        if (ocr.size > 60) ocr.delete(ocr.keys().next().value);
        ocrRevision++;
        send({ type: "reader-text-changed" });
      }
      delete loaded.ocr_words;
      loaded.ocrLanguage = ocrLanguage;
      if (pageData && pageData.sha256 !== loaded.sha256) {
        pins.length = 0;
        session.reset();
        tutor.clearAnswers();
        clearHistory();
        speech.stop();
        send({ type: "thread-reset", reason: "The PDF changed. Start a new discussion." });
      }
      session.setPage(loaded.page);
      session.clearSelection();
      pageData = { ...loaded, fileVersion: version };
      const saved = restore?.fingerprint === loaded.sha256 ? restore : undefined;
      send({ type: "page", data: loaded, restore: saved });
      return pageData;
    } catch (error) {
      if (requested === loadSerial && !request.signal.aborted) send({ type: "page-error", message: error.message });
      return null;
    } finally {
      if (pageRequest === request) pageRequest = null;
    }
  };

  let choice = restoreChoice(context);
  const getProvider = () => providerFor(vscode, context.secrets, choice);
  const showProvider = () => send({ type: "provider", label: getProvider().label, name: getProvider().name });
  let choosing = false;
  async function pickProvider() {
    if (choosing) return;
    choosing = true;
    try {
      const next = await chooseProvider(vscode, context, choice);
      if (next) { choice = next; showProvider(); }
    } catch {
      vscode.window.showErrorMessage("Could not save the provider. Check VS Code secret storage.");
    } finally { choosing = false; }
  }

  const guided = attachGuidedReading({ vscode, getProvider, backend, send, load, ocrPages: async () => {
    if (ocrVersion !== await fileVersion(backend)) return { revision: -1, pages: {} };
    return { revision: ocrRevision, pages: Object.fromEntries([...ocr].map(([page, data]) => [page, data.words])) };
  }, currentPage: () => pageData, panel, tutoringBusy: () => tutor.isBusy() });

  tutor = attachTutor({
    vscode, getProvider, panel, backend, uv, repo, picked, pins, session, send,
    currentPage: () => pageData,
    selectedQuote,
    isPageLoading: () => Boolean(pageRequest),
    isGuidedWorking: () => guided.isWorking(),
    isDisposed: () => disposed,
    onTurnSaved: record => {
      savedTurns.push(record);
      if (savedTurns.length > 15) savedTurns.splice(0, savedTurns.length - 15);
      persistHistory();
    },
  });

  const study = attachStudy({ vscode, getProvider, state: context.workspaceState, key: path.join(picked.root, picked.filename),
    send, panel, currentPage: () => pageData, busy: () => tutor.isBusy() || Boolean(pageRequest) || guided.isWorking(),
    checkSource: async source => {
      const current = pageData;
      if (!current || current.sha256 !== source.fingerprint || current.fileVersion !== await fileVersion(backend)) {
        throw new Error("The PDF changed. Keep the saved question or create a new check from the current PDF.");
      }
    },
    reveal: async source => {
      const version = await fileVersion(backend);
      if (source.ocr && !ocr.has(source.page) && pageData?.sha256 === source.fingerprint &&
          pageData.fileVersion === version) {
        await load(source.page, { language: typeof source.ocrLanguage === "string" ? source.ocrLanguage : "eng" });
      }
      await guided.verifySource(source, source.fingerprint);
      send({ type: "study-source", step: source, fingerprint: source.fingerprint });
    }
  });

  function copy(text) {
    void vscode.env.clipboard.writeText(text).then(() => send({ type: "copied" }),
      error => send({ type: "reader-notice", message: error.message }));
  }

  panel.webview.onDidReceiveMessage((message) => {
    if (!message || typeof message.type !== "string") return;
    if (message.type === "pickProvider") { void pickProvider(); return; }
    if (guided.handle(message) || study.handle(message)) return;
    if (message.type === "copyText") {
      if (typeof message.text === "string" && message.text.trim()) copy(message.text.slice(0, 16000));
      return;
    }
    if (message.type === "tutorSaveCard") {
      try { study.draftFromTurn(tutor.getCardDraft(message.turnId)); }
      catch (error) { send({ type: "reader-notice", message: error.message }); }
      return;
    }
    if (message.type === "comparisonChoose") {
      if (!tutor.isBusy()) void tutor.chooseComparison().catch(error => send({ type: "tutor-status", message: error.message }));
      return;
    }
    if (message.type === "recapStep") {
      const serial = ++recapSerial;
      if (pageRequest || tutor.isBusy()) {
        send({ type: "speech-error", turnId: "recap", message: "Wait for the current request to finish." });
        return;
      }
      void guided.recapStep(message.id, message.number, message.zoom).then(result => {
        if (disposed || serial !== recapSerial) return;
        send({ type: "recap-source", ...result });
        speech.speak("recap", result.step.explanation, { speed: message.speed });
      }).catch(error => {
        if (serial === recapSerial) send({ type: "speech-error", turnId: "recap", message: error.message });
      });
      return;
    }
    if (message.type === "speechGuide") {
      const text = pageRequest ? "" : guided.guideExplanation(message.evidenceId);
      if (text) speech.speak("guide", text, { speed: message.speed });
      else send({ type: "speech-error", turnId: "guide", message: "Open a guided passage to hear its explanation." });
      return;
    }
    if (message.type === "speechSpeak") {
      const answer = tutor.getAnswerText(message.turnId);
      if (answer) speech.speak(message.turnId, answer);
      else send({ type: "speech-error", turnId: message.turnId,
        message: "This finished response is no longer available for narration." });
      return;
    }
    if (message.type === "pinGoto" || message.type === "tutorSource") {
      const source = message.type === "pinGoto" ? pins[message.number]
        : tutor.getCitation(message.turnId, message.id);
      if (source && !pageRequest && !guided.isWorking() && !tutor.isBusy()) {
        void (async () => {
          if (source.target) {
            if (await fileVersion(source.target) !== source.version) throw new Error("That PDF changed. Run the comparison again.");
            await openLearningMode(context, null, source);
          } else if (source.box) {
            const version = await fileVersion(backend);
            const rendered = pageData?.page === source.page && pageData.fileVersion === version ? pageData
              : await load(source.page, { zoom: message.zoom });
            if (!rendered || rendered !== pageData || rendered.sha256 !== source.fingerprint) throw new Error("The PDF region has changed.");
            send({ type: "region-source", page: source.page, fingerprint: source.fingerprint, box: source.box });
          } else {
            await guided.verifySource(source, source.fingerprint, message.zoom);
            send({ type: "evidence-source", step: source, fingerprint: source.fingerprint });
          }
        })()
          .catch(error => send({ type: "reader-notice", message: error.message }));
      }
      return;
    }
    if (message.type === "speechStop") { recapSerial++; speech.stop(); return; }
    if (message.type === "ready") {
      showProvider();
      study.publish();
      void (async () => {
        let initial = null;
        if (citation) {
          try {
            await guided.verifySource(citation, citation.fingerprint);
            send({ type: "evidence-source", step: citation, fingerprint: citation.fingerprint });
            initial = pageData;
          } catch (error) {
            send({ type: "reader-notice", message: error.message });
          }
        } else {
          if (position?.page > 1) {
            const loaded = await load(position.page, { restore: position, zoom: position.zoom });
            if (loaded?.sha256 === position.fingerprint) initial = loaded;
          }
          if (!initial) initial = await load(1, { restore: position, zoom: position?.zoom });
        }
        restoreHistory(initial);
      })();
    }
    if (message.type === "navigate" && !tutor.isBusy()) void load(message.page, { zoom: message.zoom });
    if (message.type === "ocr" && (tutor.isBusy() || guided.isWorking())) {
      send({ type: "reader-notice", message: "Finish the current request before running OCR." });
    }
    if (message.type === "ocr" && !tutor.isBusy() && !guided.isWorking() && pageData?.page === message.page &&
        typeof message.language === "string" && /^[a-z]{3}(?:\+[a-z]{3})*$/.test(message.language)) {
      void load(message.page, { language: message.language, zoom: message.zoom });
    }
    if (message.type === "position" && pageData?.page === message.page) {
      const { scroll, left, zoom } = message;
      if (Number.isFinite(scroll) && scroll >= 0 && Number.isFinite(zoom) && zoom >= 0 && zoom <= 3) {
        void context.workspaceState.update(positionKey, {
          page: pageData.page, scroll, left: Number.isFinite(left) && left >= 0 ? left : 0, zoom, fingerprint: pageData.sha256
        }).then(undefined, () => {});
      }
    }
    if (message.type === "ask") void tutor.explain(message);
    if (message.type === "cancelAsk") tutor.cancel();
    if (message.type === "selectionCleared" && !tutor.isBusy()) session.clearSelection();
    if (message.type === "readSelection" || message.type === "readPage") {
      const valid = !pageRequest && pageData?.page === message.page && pageData?.sha256 === message.fingerprint;
      const source = valid ? (message.type === "readPage"
        ? sourceFor(pageData, 0, pageData.words.length - 1)
        : sourceFor(pageData, message.start, message.end)) : null;
      if (!source) send({ type: "speech-error", turnId: 0, message: "Choose a page or passage with selectable text." });
      else if (message.type === "readSelection" && source.quote.length > 3500) {
        send({ type: "speech-error", turnId: 0, message: "Select a shorter passage (up to 3,500 characters)." });
      } else speech.speak(0, source.quote, { verbatim: true, source, speed: message.speed });
      return;
    }
    if (["quote", "pin", "copy"].includes(message.type) && pageData && !pageRequest) {
      const quote = selectedQuote(message);
      if (message.type === "copy") {
        if (["comparison", "visual"].includes(message.scope)) return;
        try { copy(tutor.promptFor(message.question, quote || session.passage, ["pins", "selection"].includes(message.scope) ? message.scope : "page", message.grounding)); }
        catch (error) { send({ type: "reader-notice", message: error.message }); }
      } else if (!quote) {
        send({ type: "reader-notice", message: "Select text on the current page first." });
      } else if (message.type === "quote") {
        copy("“" + quote + "” — " + picked.filename + ", PDF page " + pageData.page +
          (pageData.ocr ? " (OCR)" : ""));
      } else if (pins.length < 3) {
        const pin = tutor.boundedSource(sourceFor(pageData, message.start, message.end), 2500);
        if (!pin) return send({ type: "reader-notice", message: "Select a shorter passage." });
        pins.push(pin);
        send({ type: "pins", pins });
        persistHistory();
      } else {
        send({ type: "reader-notice", message: "Remove a pinned passage before adding another." });
      }
    }
    if (message.type === "unpin" && Number.isInteger(message.number) &&
        message.number >= 0 && message.number < pins.length) {
      pins.splice(message.number, 1);
      send({ type: "pins", pins });
      persistHistory();
    }
    if (message.type === "reset" && !tutor.isBusy()) {
      session.reset();
      tutor.clearAnswers();
      clearHistory();
      speech.stop();
      send({ type: "thread-reset", reason: "New discussion started." });
    }
  });
  panel.webview.html = makeHtml(context, panel.webview);
}

function activate(context) {
  context.subscriptions.push(
    vscode.commands.registerCommand("precisionpdfLearning.forgetKey", () => forgetKey(vscode, context)),
    vscode.commands.registerCommand("precisionpdfLearning.open", () => openLearningMode(context)),
    vscode.commands.registerCommand("precisionpdfLearning.openFile", uri => openLearningMode(context, uri))
  );
}

function deactivate() {}

module.exports = { activate, deactivate };
