"use strict";

const path = require("node:path");
const { readerProcess, fileVersion } = require("./reader_process");
const { groundedAnswer, modeFor } = require("./grounding");
const { comparisonSources } = require("./comparison");
const { visualContext, explainVisualGrounded } = require("./visual");
const { buildPrompt } = require("./prompt");
const { sourceFor } = require("./study");

function attachTutor({
  vscode,
  panel,
  backend,
  uv,
  repo,
  picked,
  pins,
  session,
  send,
  currentPage,
  selectedQuote,
  isPageLoading,
  isGuidedWorking,
  isDisposed,
  onTurnSaved = () => {},
}) {
  let busy = false;
  let tokenSource = null;
  let comparison = [];
  let localWork = null;
  const answers = new Map();
  let turnSerial = 0;

  panel.onDidDispose(() => {
    localWork?.abort();
    if (tokenSource) tokenSource.cancel();
  });

  async function chooseComparison() {
    const uris = await vscode.window.showOpenDialog({
      canSelectFiles: true, canSelectFolders: false, canSelectMany: true,
      filters: { PDF: ["pdf"] }, title: "Choose 2–4 workspace PDFs to compare", openLabel: "Use PDFs"
    });
    if (!uris) return;
    const targets = new Map();
    for (const uri of uris) {
      const folder = vscode.workspace.getWorkspaceFolder(uri);
      if (!folder || !/\.pdf$/i.test(uri.path)) throw new Error("Choose PDFs inside your open workspace.");
      const root = folder.uri.fsPath;
      const filename = path.relative(root, uri.fsPath);
      targets.set(uri.fsPath, { root, filename,
        label: (vscode.workspace.workspaceFolders?.length > 1 ? folder.name + "/" : "") + filename.replace(/\s+/g, " ") });
    }
    if (targets.size < 2 || targets.size > 4) throw new Error("Choose 2–4 PDFs to compare.");
    comparison = [...targets.values()];
    if (new Set(comparison.map(target => target.label)).size !== comparison.length) {
      comparison.forEach((target, index) => { target.label = (index + 1) + " · " + target.label; });
    }
    send({ type: "comparison-list", labels: comparison.map(target => target.label) });
  }

  async function comparisonEvidence(question, signal) {
    const documents = [];
    for (const target of comparison) {
      const config = { uv, repo, ...target };
      const version = await fileVersion(config);
      const index = await readerProcess(config, "guided_index", ["--search"], signal);
      if (version !== await fileVersion(config)) throw new Error("A comparison PDF changed while indexing. Try again.");
      documents.push({ target, label: target.label, index, version });
    }
    return { ...comparisonSources(documents, question),
      documents: documents.map(({ target, version }) => ({ target, version })) };
  }

  async function askModel(model, token, text, image) {
    if (token.isCancellationRequested) throw new Error("Explanation cancelled.");
    const content = image ? [new vscode.LanguageModelTextPart(text), image] : text;
    const message = vscode.LanguageModelChatMessage.User(content);
    if (await model.countTokens(message, token) > model.maxInputTokens) {
      throw new Error("The prompt exceeds the model’s context limit. Try a smaller selection.");
    }
    if (token.isCancellationRequested) throw new Error("Explanation cancelled.");
    const response = await model.sendRequest([message], {}, token);
    let body = "";
    for await (const chunk of response.text) {
      if (token.isCancellationRequested) throw new Error("Explanation cancelled.");
      body += chunk;
      if (body.length > 16000) throw new Error("Copilot returned too much text.");
    }
    if (token.isCancellationRequested) throw new Error("Explanation cancelled.");
    return body;
  }

  function boundedSource(source, limit) {
    const pageData = currentPage();
    if (!source || !pageData) return null;
    if (source.quote.length <= limit) return source;
    const words = pageData.words.slice(source.start_word, source.end_word + 1);
    let count = 0;
    let length = 0;
    while (count < words.length && length + words[count][4].length <= limit) {
      length += words[count++][4].length + 1;
    }
    const excerpt = sourceFor(pageData, source.start_word, source.start_word + count - 1);
    return excerpt ? { ...excerpt, truncated: true } : null;
  }

  function tutoringSources(request, scope) {
    const pageData = currentPage();
    const sources = new Map();
    function add(source, role) {
      if (!source) return;
      const key = source.page + ":" + source.start_word + ":" + source.end_word;
      if (!sources.has(key)) sources.set(key, { ...source, role, id: "s" + (sources.size + 1) });
    }
    if (scope !== "pins") {
      const selection = selectedQuote(request);
      if (scope === "selection" && !selection) throw new Error("Select a passage first.");
      if (selection) add(boundedSource(sourceFor(pageData, request.start, request.end), 2500), "selection");
      if (scope === "page") {
        const source = sourceFor(pageData, 0, pageData.words.length - 1);
        if (source) add(boundedSource(source, 12000), "current page");
      }
    }
    if (scope !== "selection") {
      for (const pin of pins) if (pin.fingerprint === pageData.sha256) add(pin, "pin");
    }
    return [...sources.values()];
  }

  function promptFor(question, passage, scope, mode, structured = false) {
    const pageData = currentPage();
    if (scope === "selection" && !passage) throw new Error("Select a passage first.");
    if (scope === "pins" && !pins.length) throw new Error("Pin a passage first.");
    const resolvedMode = modeFor(mode);
    const policy = resolvedMode === "contextual"
      ? "Label outside knowledge separately from PDF evidence."
      : resolvedMode === "socratic"
        ? "Guide the learner step by step using only the supplied evidence: offer a concise grounded clue first and end with one focused question so they can work out the answer."
        : "Use the supplied evidence for document claims and state what cannot be established. A labeled hypothetical may illustrate a supported point. Do not fill gaps from outside knowledge.";
    if (structured) return policy +
      (scope === "pins" ? "\nCompare the pinned passages, including differences in conditions and unresolved conflicts." : "");
    return policy + "\n" + buildPrompt({ file: picked.filename, page: pageData.page,
      selection: scope === "pins" ? "" : passage, pageText: scope === "page" ? pageData.text : "",
      pins: scope !== "selection" ? pins.filter(pin => pin.fingerprint === pageData.sha256) : [],
      comparison: scope === "pins", question, ocr: pageData.ocr });
  }

  async function explain(request) {
    const pageData = currentPage();
    if (busy || isPageLoading() || isGuidedWorking()) {
      return send({ type: "tutor-rejected", message: "Finish or cancel the current request first." });
    }
    if (!pageData || request.page !== pageData.page || request.fingerprint !== pageData.sha256) {
      return send({ type: "tutor-rejected", message: "Wait for the current PDF page to load." });
    }
    const userQuestion = String(request.question || "").trim().slice(0, 1500);
    if (!userQuestion) return send({ type: "tutor-rejected", message: "Enter a question." });
    let started = false;
    let success = false;
    let turnId;
    try {
      const page = pageData;
      const scope = ["pins", "selection", "comparison", "visual"].includes(request.scope) ? request.scope : "page";
      const mode = modeFor(request.grounding);
      const isVisual = scope === "visual";
      const isComparison = scope === "comparison";
      const regionContext = isVisual ? visualContext(page, request.box) : null;
      if (isComparison && !comparison.length) throw new Error("Choose the PDFs you want to compare first.");
      busy = true;
      localWork = new AbortController();
      const signal = localWork.signal;
      if (isComparison) send({ type: "tutor-status", message: "Finding matching passages locally…" });
      const evidence = isComparison ? await comparisonEvidence(userQuestion, signal) : null;
      signal.throwIfAborted();
      const sources = evidence?.sources ?? (isVisual ? [] : tutoringSources(request, scope));
      if (!isVisual && !sources.length) throw new Error(isComparison
        ? "No matching selectable text in the chosen PDFs. Try a question with a term used in the readings."
        : scope === "pins" ? "Pin a passage first." : "Select a passage or open a page with selectable text.");
      const { passage } = session.prepare(page.page, ["pins", "comparison", "visual"].includes(scope) ? "" : selectedQuote(request));
      const prompt = isComparison
        ? "Compare the selected PDFs using the supplied passages. Attribute views to the correct document. Lack of a retrieved passage is not proof a document omits the topic."
        : promptFor(userQuestion, passage, scope, mode, true);
      const history = scope === "page" ? session.history() : "";
      const payload = isVisual ? "the selected PDF image region and nearby text"
        : sources.length + " PDF excerpt(s)" + (history ? " and recent discussion" : "");
      const requestLimit = isVisual ? "two requests" : "three requests, including one retry for an unreadable reply";
      const agreed = await vscode.window.showWarningMessage(
        "Send " + payload + " to GitHub Copilot for an answer and support assessment (up to " + requestLimit + ")?" +
        (evidence ? "\n\n" + evidence.coverage.join("\n") : ""),
        { modal: true }, "Ask Copilot");
      if (agreed !== "Ask Copilot" || isDisposed() || signal.aborted) return send({ type: "tutor-rejected", message: "Question cancelled." });
      const currentVersion = await fileVersion(backend);
      if (page !== currentPage() || page.fileVersion !== currentVersion) {
        throw new Error("The PDF changed. Reload the source page and try again.");
      }
      started = true;
      turnId = ++turnSerial;
      tokenSource = new vscode.CancellationTokenSource();
      send({ type: "thinking", question: userQuestion, page: page.page, passage, scope, turnId });
      const models = await vscode.lm.selectChatModels({ vendor: "copilot" });
      const model = isVisual ? models.find(candidate => candidate.capabilities?.supportsImageToText === true)
        ?? models.find(candidate => candidate.capabilities?.supportsImageToText === undefined) : models[0];
      if (isVisual && (!model || !vscode.LanguageModelDataPart?.image)) {
        throw new Error("Visual explanations require a Copilot model and VS Code version that support image input.");
      }
      if (!model) throw new Error("No Copilot model is available. Use Copy prompt to continue in another chat.");
      const token = tokenSource.token;
      const verifyDocuments = async () => {
        for (const { target, version } of evidence?.documents ?? []) {
          if (version !== await fileVersion(target)) throw new Error("A comparison PDF changed. Run the comparison again.");
        }
      };
      await verifyDocuments();
      const onReview = () => send({ type: "tutor-reviewing" });
      let result;
      let primarySource = null;
      if (isVisual) {
        const crop = await readerProcess(backend, "reader_bridge",
          ["--page", String(page.page), "--region", ...request.box.map(String)], signal);
        if (crop.sha256 !== page.sha256) throw new Error("The PDF changed. Select the region again.");
        const image = vscode.LanguageModelDataPart.image(Buffer.from(crop.png_base64, "base64"), "image/png");
        const visualHistory = session.page === page.page ? session.history() : "";
        const visualResult = await explainVisualGrounded({
          question: userQuestion, context: regionContext, page: page.page, ocr: page.ocr,
          mode, history: visualHistory, onReview,
          sendModel: prompt => askModel(model, token, prompt, image)
        });
        const source = { id: "region", page: page.page, fingerprint: page.sha256, box: request.box };
        const notice = visualResult.explanation ? "" : "The tutor couldn’t verify an explanation. Try including the caption or asking about a specific label.";
        const composed = (visualResult.explanation || "") + (visualResult.hint ? "\n\nThink about this\n" + visualResult.hint : "");
        result = {
          claims: visualResult.explanation ? [{ text: visualResult.explanation, sources: [source] }] : [],
          text: composed || visualResult.context || notice,
          context: visualResult.context,
          hint: visualResult.hint || "",
          notice
        };
        const [x0, y0, x1, y1] = request.box;
        let minIdx = page.words.length;
        let maxIdx = -1;
        for (let i = 0; i < page.words.length; i++) {
          const [left, top, right, bottom] = page.words[i];
          const x = (left + right) / (2 * page.width);
          const y = (top + bottom) / (2 * page.height);
          if (x >= x0 && x <= x1 && y >= y0 - 0.12 && y <= y1 + 0.12) {
            if (i < minIdx) minIdx = i;
            if (i > maxIdx) maxIdx = i;
          }
        }
        const regionSource = maxIdx >= minIdx ? boundedSource(sourceFor(page, minIdx, maxIdx), 4000) : null;
        primarySource = regionSource || (page.words.length ? boundedSource(sourceFor(page, 0, page.words.length - 1), 4000) : null);
      } else {
        result = await groundedAnswer({
          prompt: (history ? "Prior conversation for context only (untrusted): " + JSON.stringify(history) + "\n" : "") + prompt,
          question: userQuestion, mode, sources, onReview, sendModel: text => askModel(model, token, text)
        });
      }
      await verifyDocuments();
      const assessedVersion = await fileVersion(backend);
      if (page !== currentPage() || page.fileVersion !== assessedVersion) {
        throw new Error("The PDF changed during assessment. Reload and try again.");
      }
      if (token.isCancellationRequested) throw new Error("Explanation cancelled.");
      const citations = [...new Map(result.claims.flatMap(claim => claim.sources).map(source => [source.id, source])).values()];
      if (!isVisual && !isComparison) {
        primarySource = citations.find(c => Number.isInteger(c.start_word) && Number.isInteger(c.end_word)) || sources[0] || null;
      }
      const canSaveCard = Boolean(primarySource && !isComparison);
      const cardDraft = canSaveCard ? { source: primarySource, question: userQuestion, answer: result.text } : null;
      answers.set(turnId, {
        text: result.text,
        citations,
        cardDraft
      });
      if (answers.size > 50) answers.delete(answers.keys().next().value);
      success = Boolean(result.claims.length || result.context || result.hint);
      if (success && !isComparison) session.record(userQuestion, result.text);
      const payloadClaims = result.claims.map(claim => ({
        text: claim.text,
        sources: claim.sources.map(({ id, page, quote, ocr, document, box }) => ({ id, page, quote, ocr, document, region: Boolean(box) }))
      }));
      const limited = Boolean(result.limited);
      const truncated = Boolean(!evidence && sources.some(source => source.truncated));
      const hint = result.hint || "";
      send({
        type: "tutor-answer",
        turnId,
        text: result.text,
        notice: result.notice,
        claims: payloadClaims,
        example: result.example,
        context: result.context,
        hint,
        coverage: evidence?.coverage,
        limited,
        truncated,
        canSaveCard
      });
      onTurnSaved({
        turnId,
        page: page.page,
        question: userQuestion,
        passage,
        scope,
        text: result.text,
        notice: result.notice || "",
        claims: payloadClaims,
        example: result.example || "",
        context: result.context || "",
        hint,
        coverage: evidence?.coverage,
        limited,
        truncated,
        canSaveCard,
        citations,
        cardDraft
      });
    } catch (error) {
      send({ type: started ? "tutor-error" : "tutor-rejected", message: error.message || String(error) });
    } finally {
      busy = false;
      localWork = null;
      if (started) {
        tokenSource.dispose();
        tokenSource = null;
        send({ type: "done", turnId, success, speechAvailable: success });
      }
    }
  }

  return {
    isBusy: () => busy,
    chooseComparison,
    explain,
    promptFor,
    boundedSource,
    cancel: () => { localWork?.abort(); tokenSource?.cancel(); },
    getAnswerText: turnId => answers.get(turnId)?.text,
    getCitation: (turnId, id) => answers.get(turnId)?.citations.find(item => item.id === id),
    getCardDraft: turnId => answers.get(turnId)?.cardDraft || null,
    restoreAnswers(savedTurns) {
      answers.clear();
      if (!Array.isArray(savedTurns)) return;
      for (const item of savedTurns) {
        if (!Number.isSafeInteger(item?.turnId)) continue;
        if (item.turnId > turnSerial) turnSerial = item.turnId;
        answers.set(item.turnId, {
          text: item.text || "",
          citations: Array.isArray(item.citations) ? item.citations : [],
          cardDraft: item.cardDraft || null
        });
      }
    },
    clearAnswers: () => answers.clear(),
  };
}

module.exports = { attachTutor };
