"use strict";

function setupPrecisionPDFTutor({ el, speechUI, remember, host, isLocked, setControls, onClearContext, onThreadChange, onRetry = () => {}, onAnswerHint = () => {}, onAssist = () => {} }) {
  let answerText = "";
  let activeAnswer = null;
  let activeTurn = null;
  let turnFailed = false;

  const SCOPE_LABELS = {
    selection: "Selection",
    pins: "Pins",
    comparison: "Compare PDFs",
    visual: "Image region",
    page: "Page context",
  };

  function setThinking(target, text) {
    const indicator = document.createElement("span");
    indicator.className = "thinking-indicator";
    indicator.textContent = text;
    target.replaceChildren(indicator);
  }

  function clearThread(reason, preserveSelection = false) {
    speechUI.clear();
    el("thread").replaceChildren();
    answerText = "";
    activeAnswer = null;
    activeTurn = null;
    el("threadStatus").textContent = reason || "";
    if (onThreadChange) onThreadChange();
    else el("threadEmpty").hidden = false;
    setControls();
    onClearContext(preserveSelection);
  }

  function beginTurn(message) {
    const card = document.createElement("article");
    card.className = "turn";
    const head = document.createElement("div");
    head.className = "turn-head";
    const metaRow = document.createElement("div");
    metaRow.className = "turn-meta-row";
    const author = document.createElement("span");
    author.className = "turn-author";
    author.textContent = "You";
    const pageBadge = document.createElement("span");
    pageBadge.className = "turn-badge";
    pageBadge.textContent = "Page " + message.page;
    const scopeBadge = document.createElement("span");
    scopeBadge.className = "turn-badge subtle";
    scopeBadge.textContent = SCOPE_LABELS[message.scope] || "Page context";
    metaRow.append(author, pageBadge, scopeBadge);
    const question = document.createElement("p");
    question.className = "turn-question";
    question.textContent = message.question;
    head.append(metaRow, question);
    if (message.passage) {
      const quote = document.createElement("blockquote");
      quote.className = "turn-quote";
      quote.textContent = "“" + message.passage.slice(0, 180) + (message.passage.length > 180 ? "…" : "") + "”";
      head.appendChild(quote);
    }
    const body = document.createElement("div");
    body.className = "turn-body";
    const answerLabel = document.createElement("div");
    answerLabel.className = "turn-label tutor-label";
    answerLabel.textContent = message.provider || "Copilot";
    const answer = document.createElement("div");
    answer.className = "turn-answer";
    setThinking(answer, "Thinking…");
    const footer = document.createElement("div");
    footer.className = "turn-footer";
    footer.hidden = true;
    const actions = document.createElement("div");
    actions.className = "turn-actions";
    const turn = {
      turnId: message.turnId,
      page: message.page,
      question: message.question,
      scope: message.scope,
      text: "",
      canSaveCard: false,
      footer,
    };
    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "turn-action-btn";
    copyBtn.textContent = "Copy";
    copyBtn.hidden = true;
    copyBtn.title = "Copy this answer";
    copyBtn.addEventListener("click", () => {
      if (!turn.text) return;
      host.postMessage({ type: "copyText", text: turn.text });
      copyBtn.textContent = "Copied";
      setTimeout(() => { copyBtn.textContent = "Copy"; }, 1400);
    });
    const retryBtn = document.createElement("button");
    retryBtn.type = "button";
    retryBtn.className = "turn-action-btn";
    retryBtn.textContent = "Retry";
    retryBtn.title = "Load this question back into the composer to refine or retry";
    retryBtn.addEventListener("click", () => {
      if (!isLocked()) onRetry({ question: turn.question, scope: turn.scope });
    });
    const saveBtn = document.createElement("button");
    saveBtn.type = "button";
    saveBtn.className = "turn-action-btn";
    saveBtn.textContent = "Save card";
    saveBtn.hidden = true;
    saveBtn.title = "Save this Q&A as a spaced-repetition review card";
    saveBtn.addEventListener("click", () => {
      if (!isLocked()) host.postMessage({ type: "tutorSaveCard", turnId: turn.turnId });
    });
    turn.copyBtn = copyBtn;
    turn.retryBtn = retryBtn;
    turn.saveBtn = saveBtn;
    actions.append(copyBtn, retryBtn, saveBtn);
    footer.append(speechUI.createControls(message.turnId), actions);
    body.append(answerLabel, answer, footer);
    card.append(head, body);
    el("thread").appendChild(card);
    if (onThreadChange) onThreadChange();
    else el("threadEmpty").hidden = true;
    el("threadStatus").textContent = "";
    activeAnswer = answer;
    activeTurn = turn;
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

  function setReviewing(repairing) {
    if (activeAnswer) setThinking(activeAnswer, repairing ? "Checking omitted points against the PDF again…" : "Checking which claims the supplied passages support…");
  }

  function renderAnswer(message) {
    if (!activeAnswer) return;
    const md = globalThis.PrecisionPDFMarkdown;
    answerText = message.text;
    if (activeTurn) {
      activeTurn.text = message.text || "";
      activeTurn.canSaveCard = Boolean(message.canSaveCard);
    }
    activeAnswer.replaceChildren();
    if (message.notice) {
      const note = document.createElement("p");
      note.className = "turn-notice";
      if (md?.renderInline) md.renderInline(note, message.notice);
      else note.textContent = message.notice;
      activeAnswer.appendChild(note);
    }
    const blockPattern = /^(?:#{1,4}\s+|`{3,}|~{3,}|[-*+]\s+|\d+\.\s+|>\s?)/;
    const preview = document.createElement("blockquote");
    preview.className = "citation-preview";
    preview.hidden = true;
    for (const claim of message.claims) {
      const groups = new Map();
      for (const source of claim.sources) {
        const key = JSON.stringify([source.document, source.page, source.region, source.ocr]);
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(source);
      }
      const buttons = [...groups.values()].map(group => {
        const source = group[0];
        const button = document.createElement("button");
        button.className = "citation-pill";
        button.textContent = (source.document ? source.document + " · " : "") +
          "PDF page " + source.page + (source.region ? " · Image region" : source.ocr ? " · OCR" : "") +
          (group.length > 1 ? " · " + group.length + " passages" : "");
        const jump = target => {
          if (isLocked()) return;
          remember();
          host.postMessage({ type: "tutorSource", turnId: message.turnId, id: target.id, zoom: Number(el("zoom").value) });
        };
        const show = () => {
          preview.textContent = group.map(s => "“" + s.quote + "”").join(" · ");
          preview.hidden = false;
          button.closest(".claim-block, p")?.after(preview);
        };
        const hide = () => { preview.hidden = true; };
        if (source.quote) {
          button.addEventListener("focus", show);
          button.addEventListener("blur", hide);
          button.addEventListener("mouseenter", show);
          button.addEventListener("mouseleave", hide);
          button.addEventListener("keydown", event => { if (event.key === "Escape") hide(); });
        }
        if (group.length === 1) {
          button.addEventListener("click", () => jump(source));
        } else {
          const list = document.createElement("div");
          list.className = "citation-options";
          list.hidden = true;
          button.setAttribute("aria-expanded", "false");
          const toggle = open => {
            hide();
            list.hidden = !open;
            button.setAttribute("aria-expanded", String(open));
          };
          for (const target of group) {
            const link = document.createElement("button");
            link.textContent = target.quote || "Show passage";
            link.addEventListener("click", () => jump(target));
            list.appendChild(link);
          }
          button.addEventListener("click", () => {
            button.closest(".claim-block, p")?.after(list);
            toggle(list.hidden);
            if (!list.hidden) list.firstChild.focus();
          });
          list.addEventListener("keydown", event => {
            if (event.key === "Escape") { button.focus(); toggle(false); }
          });
        }
        return button;
      });
      const isBlock = /\n/.test(claim.text) || blockPattern.test(claim.text.trimStart());
      if (isBlock) {
        const block = document.createElement("div");
        block.className = "claim-block";
        if (md?.renderMarkdown) md.renderMarkdown(block, claim.text);
        else block.textContent = claim.text;
        if (buttons.length) {
          if (block.lastElementChild?.tagName === "P") {
            block.lastElementChild.append(" ", ...buttons);
          } else {
            const cites = document.createElement("div");
            cites.className = "claim-citations";
            cites.append(...buttons);
            block.appendChild(cites);
          }
        }
        activeAnswer.appendChild(block);
      } else {
        const paragraph = document.createElement("p");
        if (md?.renderInline) md.renderInline(paragraph, claim.text);
        else paragraph.textContent = claim.text;
        if (buttons.length) paragraph.append(" ", ...buttons);
        activeAnswer.appendChild(paragraph);
      }
    }
    const metaNotes = [];
    if (message.coverage?.length) {
      const coverage = document.createElement("p");
      coverage.className = "hint";
      coverage.textContent = "Local retrieval · " + message.coverage.join(" · ");
      metaNotes.push(coverage);
    }
    if (message.limited || message.truncated) {
      const note = document.createElement("p");
      note.className = "hint";
      note.textContent = [
        message.limited ? "Some draft claims were omitted." : "",
        message.truncated ? "Some source text was shortened before review." : ""
      ].filter(Boolean).join(" ");
      metaNotes.push(note);
    }
    if (message.diagnostics?.length) {
      const details = document.createElement("details");
      const summary = document.createElement("summary");
      summary.textContent = "Verification details";
      details.appendChild(summary);
      for (const text of message.diagnostics) {
        const row = document.createElement("p");
        row.textContent = text;
        details.appendChild(row);
      }
      metaNotes.push(details);
    }
    if (metaNotes.length) {
      const meta = document.createElement("div");
      meta.className = "turn-meta";
      meta.append(...metaNotes);
      activeAnswer.appendChild(meta);
    }
    for (const [label, text, isContext] of [["Hypothetical example", message.example, false], ["Additional model context", message.context, true]]) {
      if (!text) continue;
      const callout = document.createElement("div");
      callout.className = isContext ? "turn-callout turn-callout-context" : "turn-callout";
      const heading = document.createElement("h3");
      heading.textContent = label;
      const body = document.createElement("div");
      body.className = "turn-callout-body";
      if (md?.renderMarkdown) md.renderMarkdown(body, text);
      else body.textContent = text;
      callout.append(heading, body);
      activeAnswer.appendChild(callout);
    }
    const turn = activeTurn;
    const actions = document.createElement("div");
    actions.className = "answer-actions";
    function offer(action, label) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = label;
      button.addEventListener("click", () => {
        if (!isLocked()) onAssist(action, turn, message);
      });
      actions.appendChild(button);
    }
    if (turn && message.notice && turn.scope !== "comparison") {
      const coverage = document.createElement("p");
      coverage.className = "hint";
      coverage.textContent = "Checked " + (SCOPE_LABELS[turn.scope] || "supplied evidence") +
        (turn.scope === "pins" ? "." : " on page " + turn.page + ".") + " Other passages may contain the answer.";
      activeAnswer.appendChild(coverage);
      if (message.searchTerm) offer("find", "Find “" + message.searchTerm + "” in PDF");
      if (message.mode !== "socratic") offer("guide", "Ask whole PDF");
    }
    if (turn && message.needsImage) offer("crop", "Select region to check visual details");
    if (turn && message.followUp) offer("follow", message.followUp);
    if (actions.childElementCount) activeAnswer.appendChild(actions);
    if (message.hint) {
      const socratic = document.createElement("div");
      socratic.className = "turn-callout turn-callout-socratic";
      const heading = document.createElement("h3");
      heading.textContent = "Think about this";
      const body = document.createElement("div");
      body.className = "turn-callout-body";
      if (md?.renderMarkdown) md.renderMarkdown(body, message.hint);
      else body.textContent = message.hint;
      const reply = document.createElement("button");
      reply.type = "button";
      reply.className = "socratic-reply";
      reply.textContent = "Answer this";
      reply.addEventListener("click", () => { if (!isLocked()) onAnswerHint(); });
      socratic.append(heading, body, reply);
      activeAnswer.appendChild(socratic);
    }
  }

  function renderPins(pins) {
    el("pins").replaceChildren(...pins.map((pin, number) => {
      const card = document.createElement("div");
      card.className = "pin-card";
      const head = document.createElement("div");
      head.className = "pin-head";
      const badge = document.createElement("span");
      badge.className = "pin-badge";
      badge.textContent = "PDF page " + pin.page + (pin.ocr ? " · OCR" : "");
      const actions = document.createElement("div");
      actions.className = "pin-actions";
      const go = document.createElement("button");
      go.textContent = "Show source";
      go.addEventListener("click", () => {
        if (isLocked()) return;
        remember();
        host.postMessage({ type: "pinGoto", number, zoom: Number(el("zoom").value) });
      });
      const remove = document.createElement("button");
      remove.textContent = "Remove pin";
      remove.addEventListener("click", () => host.postMessage({ type: "unpin", number }));
      actions.append(go, remove);
      head.append(badge, actions);
      const quote = document.createElement("p");
      quote.className = "pin-quote";
      quote.textContent = pin.quote.slice(0, 180) + (pin.quote.length > 180 ? "…" : "");
      card.append(head, quote);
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
    if (activeTurn) {
      activeTurn.text = activeTurn.text || answerText;
      activeTurn.footer.hidden = false;
      activeTurn.copyBtn.hidden = !activeTurn.text;
      activeTurn.saveBtn.hidden = !activeTurn.canSaveCard;
    }
    const succeeded = Boolean(success && !turnFailed);
    if (succeeded) el("question").value = "";
    activeAnswer = null;
    activeTurn = null;
    onDone();
  }

  function restoreTurns(turns) {
    if (!Array.isArray(turns) || !turns.length) return;
    speechUI.clear();
    el("thread").replaceChildren();
    for (const turn of turns) {
      beginTurn(turn);
      renderAnswer(turn);
      speechUI.complete(turn.turnId, Boolean(turn.text));
      if (activeTurn) {
        activeTurn.footer.hidden = false;
        activeTurn.copyBtn.hidden = !activeTurn.text;
        activeTurn.saveBtn.hidden = !activeTurn.canSaveCard;
      }
      activeAnswer = null;
      activeTurn = null;
    }
    if (onThreadChange) onThreadChange();
    const scroller = el("tutorScroll");
    scroller.scrollTop = scroller.scrollHeight;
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
    restoreTurns,
    resetTurnState: () => { turnFailed = false; },
    hasAnswer: () => Boolean(answerText),
  };
}
globalThis.setupPrecisionPDFTutor = setupPrecisionPDFTutor;
