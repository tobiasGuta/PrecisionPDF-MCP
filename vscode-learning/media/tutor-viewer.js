"use strict";

function setupPrecisionPDFTutor({ el, speechUI, remember, host, isLocked, setControls, onClearContext }) {
  let answerText = "";
  let activeAnswer = null;
  let turnFailed = false;

  function clearThread(reason, preserveSelection = false) {
    speechUI.clear();
    el("thread").replaceChildren();
    answerText = "";
    activeAnswer = null;
    el("threadStatus").textContent = reason || "";
    el("threadEmpty").hidden = false;
    setControls();
    onClearContext(preserveSelection);
  }

  function beginTurn(message) {
    const card = document.createElement("article");
    card.className = "turn";
    const label = document.createElement("div");
    label.className = "turn-label";
    label.textContent = "You · page " + message.page;
    const question = document.createElement("p");
    question.className = "turn-question";
    question.textContent = message.question;
    const evidence = document.createElement("p");
    evidence.className = "turn-source";
    evidence.textContent = message.passage ?
      "Passage: “" + message.passage.slice(0, 160) + (message.passage.length > 160 ? "…" : "") + "”" :
      message.scope === "pins" ? "Using pinned passages" :
        message.scope === "comparison" ? "Comparing selected PDFs" :
          message.scope === "visual" ? "Using selected image region" : "Using page context";
    const answerLabel = document.createElement("div");
    answerLabel.className = "turn-label tutor-label";
    answerLabel.textContent = "Copilot";
    const answer = document.createElement("div");
    answer.className = "turn-answer";
    answer.textContent = "Thinking…";
    card.append(label, question, evidence, answerLabel, answer, speechUI.createControls(message.turnId));
    el("thread").appendChild(card);
    el("threadEmpty").hidden = true;
    el("threadStatus").textContent = "";
    activeAnswer = answer;
    answerText = "";
    const scroller = el("tutorScroll");
    scroller.scrollTop = scroller.scrollHeight;
  }

  // Do not re-render the entire page while streaming a response.
  function updateAnswer() {
    if (!activeAnswer) return;
    const scroller = el("tutorScroll");
    const nearBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 140;
    globalThis.PrecisionPDFMarkdown.renderMarkdown(activeAnswer, answerText);
    // Follow a streaming answer only when the reader is already near the bottom.
    if (nearBottom) scroller.scrollTop = scroller.scrollHeight;
  }

  function appendChunk(text) {
    answerText += String(text || "");
    updateAnswer();
  }

  function setReviewing() {
    if (activeAnswer) activeAnswer.textContent = "Checking which claims the supplied passages support…";
  }

  function renderAnswer(message) {
    if (!activeAnswer) return;
    answerText = message.text;
    activeAnswer.replaceChildren();
    if (message.notice) {
      const note = document.createElement("p");
      note.textContent = message.notice;
      activeAnswer.appendChild(note);
    }
    for (const claim of message.claims) {
      const paragraph = document.createElement("p");
      paragraph.textContent = claim.text + " ";
      for (const source of claim.sources) {
        const button = document.createElement("button");
        button.textContent = (source.document ? source.document + " · " : "") +
          "PDF page " + source.page + (source.region ? " · Image region" : source.ocr ? " · OCR" : "");
        if (source.quote) button.title = source.quote;
        button.addEventListener("click", () => {
          if (isLocked()) return;
          remember();
          host.postMessage({ type: "tutorSource", turnId: message.turnId, id: source.id, zoom: Number(el("zoom").value) });
        });
        paragraph.appendChild(button);
      }
      activeAnswer.appendChild(paragraph);
    }
    if (message.coverage?.length) {
      const coverage = document.createElement("p");
      coverage.className = "hint";
      coverage.textContent = "Local retrieval · " + message.coverage.join(" · ");
      activeAnswer.appendChild(coverage);
    }
    if (message.limited || message.truncated) {
      const note = document.createElement("p");
      note.className = "hint";
      note.textContent = [
        message.limited ? "Some drafted claims lacked sufficient support and were omitted." : "",
        message.truncated ? "Some source text was shortened before review." : ""
      ].filter(Boolean).join(" ");
      activeAnswer.appendChild(note);
    }
    for (const [label, text] of [["Hypothetical example", message.example], ["Additional model context", message.context]]) {
      if (!text) continue;
      const heading = document.createElement("h3");
      heading.textContent = label;
      const paragraph = document.createElement("p");
      paragraph.textContent = text;
      activeAnswer.append(heading, paragraph);
    }
  }

  function renderPins(pins) {
    el("pins").replaceChildren(...pins.map((pin, number) => {
      const card = document.createElement("p");
      card.textContent = "PDF page " + pin.page + (pin.ocr ? " (OCR)" : "") + " · " + pin.quote.slice(0, 180) + " ";
      const remove = document.createElement("button");
      remove.textContent = "Remove pin";
      remove.addEventListener("click", () => host.postMessage({ type: "unpin", number }));
      const go = document.createElement("button");
      go.textContent = "Show source";
      go.addEventListener("click", () => {
        if (isLocked()) return;
        remember();
        host.postMessage({ type: "pinGoto", number, zoom: Number(el("zoom").value) });
      });
      card.append(go, remove);
      return card;
    }));
  }

  function renderError(message) {
    turnFailed = true;
    if (activeAnswer) {
      if (!answerText) activeAnswer.textContent = "";
      const error = document.createElement("p");
      error.className = "error";
      error.textContent = message;
      activeAnswer.appendChild(error);
    }
  }

  function finishTurn(success, onDone) {
    if (activeAnswer && !answerText && !turnFailed) activeAnswer.textContent = "No explanation was returned.";
    const succeeded = Boolean(success && !turnFailed);
    if (succeeded) el("question").value = "";
    activeAnswer = null;
    onDone();
  }

  return {
    clearThread,
    beginTurn,
    appendChunk,
    setReviewing,
    renderAnswer,
    renderPins,
    renderError,
    finishTurn,
    resetTurnState: () => { turnFailed = false; },
    hasAnswer: () => Boolean(answerText),
  };
}
globalThis.setupPrecisionPDFTutor = setupPrecisionPDFTutor;
