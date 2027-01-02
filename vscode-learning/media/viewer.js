"use strict";

const host = acquireVsCodeApi();
const el = (id) => document.getElementById(id);
const stage = el("stage");
const overlay = el("overlay");
const reader = stage.parentElement;
let guiding = false;
const isGuidedScope = (s = el("tutorScope").value) => s.startsWith("guide-");
const guidedUI = globalThis.setupPrecisionPDFGuided({ host, el, overlay, highlight, scope: guideScope, remember,
  stopNarration: () => { speechUI.stopTurn("guide"); speechUI.stopTurn("recap"); },
  onBusyChange: (busy, succeeded) => {
    guiding = busy;
    el("question").readOnly = busy;
    el("stopAsk").hidden = !busy;
    if (!busy && succeeded) { el("question").value = ""; resizeQuestion(); }
    setControls();
    if (busy || succeeded) el("guidePanel").scrollIntoView({ block: "nearest", behavior: "smooth" });
  },
  onVisibilityChange: updateEmptyState,
  onClear: () => { setRecap(null); guideSource = null; setControls(); },
  getGrounding: () => el("tutorGrounding").value });
const findUI = globalThis.setupPrecisionPDFFind({ host, el, highlight, remember,
  clear: () => clearHighlight("found") });
const speechUI = globalThis.setupPrecisionPDFSpeech({ host, onSpan: followSpeech, continuePlayback: continueRecap });
const studyUI = globalThis.setupPrecisionPDFStudy({ host, el, remember, highlight,
  selected: () => ({ ...requestSource(), quote: selectionText() }),
  pause: () => { guidedUI.pause(); speechUI.stop(); } });
let guideSource = null;
let page = null;
let selectedStart = -1;
let selectedEnd = -1;
let dragging = false;
let answering = false;
let currentContext = "";
let loading = true;
let zoom = 0;
let sections = [];
let locations = [];
let restoreScroll = null;
let positionTimer;
let referencePending = false;
let referenceOrigin = null;
let selectingRegion = false;
let regionStart = null;
let region = null;
let recap = null;
let recapIndex = 0;
const tutorUI = globalThis.setupPrecisionPDFTutor({
  el, speechUI, remember, host,
  isLocked: () => loading || answering || guiding,
  onAssist: (action, turn, options) => {
    if (action === "find") {
      if (el("findBar").hidden) el("findToggle").click();
      el("findQuery").value = options.searchTerm;
      el("findForm").requestSubmit();
      return;
    }
    if (action !== "guide" && page?.page !== turn.page) {
      el("threadStatus").textContent = "Return to page " + turn.page + " to continue this question.";
      return;
    }
    const question = action === "follow" ? options.followUp : turn.question;
    const draft = el("question").value.trim();
    if (draft && draft !== question && draft !== turn.question) {
      el("threadStatus").textContent = "Finish or clear your current draft first.";
      return;
    }
    el("question").value = question;
    if (options.mode) el("tutorGrounding").value = options.mode;
    if (options.level) el("tutorLevel").value = options.level;
    if (action === "guide") {
      el("tutorScope").value = "guide-all";
      el("guideApproach").value = "guided";
    } else {
      el("tutorScope").value = action === "crop" ? "visual" : turn.scope;
    }
    selectScope();
    resizeQuestion();
    if (action === "crop") {
      setRegionMode(true);
      el("threadStatus").textContent = "Draw a box around the relevant part of the page, then choose Explain.";
    } else if (action === "guide" && question.length <= 800) {
      el("ask").click();
    } else {
      if (action === "guide") el("threadStatus").textContent = "Shorten the question to 800 characters for Guided Reading.";
      el("question").focus();
    }
  },
  setControls: () => setControls(),
  onClearContext: preserveSelection => {
    if (!preserveSelection) currentContext = "";
    updateComposerContext();
  },
  onThreadChange: updateEmptyState,
  onRetry: ({ question, scope }) => {
    el("question").value = question || "";
    const nextScope = scope === "visual" && !region ? "page" : (scope || "page");
    el("tutorScope").value = nextScope;
    selectScope();
    resizeQuestion();
    el("question").focus();
  },
  onAnswerHint: () => {
    if (el("tutorPane").hidden) el("assistantToggle").click();
    el("question").focus();
  },
});

function updateEmptyState() {
  el("threadEmpty").hidden = el("thread").children.length > 0 || !el("guidePanel").hidden;
  setControls();
}

function resizeQuestion() {
  const q = el("question");
  q.style.height = "auto";
  q.style.height = Math.min(q.scrollHeight, 140) + "px";
}

function requestSource() {
  return { page: page?.page, fingerprint: page?.sha256,
    start: Math.min(selectedStart, selectedEnd), end: Math.max(selectedStart, selectedEnd) };
}

function savePosition() {
  if (!page || loading) return;
  host.postMessage({ type: "position", page: page.page, zoom, scroll: reader.scrollTop, left: reader.scrollLeft });
}

reader.addEventListener("scroll", () => {
  clearTimeout(positionTimer);
  positionTimer = setTimeout(savePosition, 150);
});

function readingPosition() {
  return { page: page.page, scroll: reader.scrollTop, left: reader.scrollLeft, zoom, fingerprint: page.sha256 };
}

function remember(position) {
  if (!page || loading) return;
  position ||= readingPosition();
  const last = locations.at(-1);
  if (last?.page === position.page && last.scroll === position.scroll && last.left === position.left) return;
  locations.push(position);
  if (locations.length > 50) locations.shift();
  el("back").disabled = false;
}

function clearHighlight(kind) {
  overlay.querySelectorAll(".word." + kind).forEach(node => node.classList.remove(kind));
}

function highlight({ step, fingerprint }, kind) {
  clearHighlight(kind);
  if (loading || page?.page !== step.page || page.sha256 !== fingerprint) return false;
  const quote = page.words.slice(step.start_word, step.end_word + 1).map(word => word[4]).join(" ");
  if (quote !== step.quote) return false;
  const first = overlay.children[step.start_word];
  if (!first || !overlay.children[step.end_word]) return false;
  if (kind !== "spoken") clearHighlight(kind === "guided" ? "found" : "guided");
  for (let i = step.start_word; i <= step.end_word; i++) overlay.children[i].classList.add(kind);
  const top = parseFloat(first.style.top) / 100 * stage.clientHeight + stage.offsetTop;
  const left = parseFloat(first.style.left) / 100 * stage.clientWidth + stage.offsetLeft;
  const visibleLeft = left >= reader.scrollLeft && left <= reader.scrollLeft + reader.clientWidth * 0.9;
  reader.scrollTo({ top: Math.max(0, top - reader.clientHeight * 0.32),
    left: visibleLeft ? reader.scrollLeft : Math.max(0, left - reader.clientWidth * 0.15) });
  return true;
}

function followSpeech(span) {
  clearHighlight("spoken");
  if (!span || !el("listenFollow").checked || span.page !== page?.page || span.fingerprint !== page.sha256) return;
  const quote = page.words.slice(span.start, span.end + 1).map(word => word[4]).join(" ");
  highlight({ fingerprint: span.fingerprint, step: { page: span.page, start_word: span.start, end_word: span.end, quote } }, "spoken");
}

function guideScope() {
  const scope = el("tutorScope").value;
  if (scope === "guide-range") return { start: el("guideFirst").value, end: el("guideLast").value };
  if (scope !== "guide-section" || !page) return {};
  const currentIndex = sections.findLastIndex(item => item.page <= page.page);
  if (currentIndex === -1) return { start: page.page, end: page.page };
  const current = sections[currentIndex];
  const next = sections.slice(currentIndex + 1).find(item => item.page > current.page && item.level <= current.level);
  return { start: current.page, end: next ? next.page - 1 : page.pages };
}

function setZoom(value) {
  zoom = value;
  el("zoom").value = String(value);
  stage.style.width = value && page ? Math.round(page.width * value) + "px" : "";
  stage.classList.toggle("zoomed", Boolean(value));
}

function jump(number, save = true) {
  if (!page || answering || guiding || loading) return;
  if (!Number.isInteger(number) || number < 1 || number > page.pages) {
    el("notice").textContent = "Enter a PDF page from 1 to " + page.pages + ".";
    return;
  }
  savePosition();
  if (save) remember();
  host.postMessage({ type: "navigate", page: number, zoom });
}

function setControls() {
  const selected = !loading && selectedStart >= 0 && selectedEnd >= 0;
  const busy = answering || guiding;
  el("quote").disabled = !selected;
  el("clear").disabled = !selected;
  el("newThread").disabled = busy || (el("thread").children.length === 0 && el("guidePanel").hidden);
  el("guideClear").disabled = guiding;
  el("zoom").disabled = loading || busy;
  el("visualSelect").disabled = loading || busy;
  el("composerVisual").disabled = loading || busy;
  el("comparisonChoose").disabled = busy;
  el("ocr").disabled = loading || busy;
  el("tutorScope").disabled = busy;
  el("guideApproach").disabled = busy;
  el("guideFirst").disabled = busy;
  el("guideLast").disabled = busy;
  el("pin").disabled = !selected;
  speechUI.setAvailable(0, !loading && Boolean(page?.words.length));
  el("studyStart").disabled = loading || !page?.words.length;
  const term = selectionText();
  el("definitionStart").disabled = !selected || term.length > 120 || term.split(/\s+/).length > 12;
  el("studyGuide").hidden = loading || !guideSource || guideSource.page !== page?.page ||
    guideSource.fingerprint !== page.sha256;
  el("guideSpeech").hidden = el("studyGuide").hidden || !guideSource.narrationAvailable;
  el("ask").disabled = loading || busy || !page;
  el("prev").disabled = loading || busy || !page || page.page <= 1;
  el("next").disabled = loading || busy || !page || page.page >= page.pages;
}

function selectScope() {
  const scope = el("tutorScope").value;
  const guided = isGuidedScope(scope);
  const exact = guided && el("guideApproach").value === "exact";
  el("comparisonControls").hidden = scope !== "comparison";
  el("guideOptionsBar").hidden = !guided;
  el("guideRange").hidden = scope !== "guide-range";
  if (scope === "guide-range" && page && !el("guideFirst").value) {
    el("guideFirst").value = page.page;
    el("guideLast").value = page.page;
  }
  el("tutorGrounding").disabled = exact;
  el("tutorLevel").disabled = exact;
  const hideCopy = scope === "visual" || scope === "comparison" || guided;
  el("copy").disabled = hideCopy;
  el("copy").hidden = hideCopy;
  el("askLabel").textContent = exact ? "Find" : guided ? "Analyze" : scope === "comparison" ? "Compare" : scope === "visual" ? "Explain" : "Ask";
  el("question").placeholder = exact
    ? "Enter an exact word or phrase to find…"
    : guided
      ? "What would you like to find or analyze across these pages?"
      : scope === "comparison"
        ? "Ask how the selected PDFs compare on a topic…"
        : scope === "visual"
          ? "Ask about a label, symbol, or trend in the selected region…"
          : "Ask about this page or highlighted passage…";
  if (scope === "visual") {
    if (!region && !loading && page && !selectingRegion) setRegionMode(true);
  } else if (selectingRegion) {
    setRegionMode(false);
  }
  updateComposerContext();
}
el("tutorScope").addEventListener("change", selectScope);
el("guideApproach").addEventListener("change", selectScope);
el("composerVisual").addEventListener("click", () => {
  if (loading || answering || guiding || !page) return;
  if (selectingRegion) {
    setRegionMode(false);
    if (!region && el("tutorScope").value === "visual") {
      el("tutorScope").value = "page";
      selectScope();
    }
  } else {
    el("tutorScope").value = "visual";
    selectScope();
    setRegionMode(true);
  }
});
el("visualReselect").addEventListener("click", () => {
  if (!loading && !answering && !guiding && page) setRegionMode(true);
});
el("comparisonChoose").addEventListener("click", () => host.postMessage({ type: "comparisonChoose" }));

function hideSelectionPopover() {
  el("selectionPopover").hidden = true;
}

function positionSelectionPopover() {
  const pop = el("selectionPopover");
  if (loading || !page || selectedStart < 0 || selectedEnd < 0 || selectingRegion) {
    pop.hidden = true;
    return;
  }
  const min = Math.min(selectedStart, selectedEnd);
  const max = Math.max(selectedStart, selectedEnd);
  let minLeft = Infinity;
  let maxRight = -Infinity;
  let minTop = Infinity;
  let maxBottom = -Infinity;
  for (let i = min; i <= max; i++) {
    const node = overlay.children[i];
    if (!node) continue;
    const l = parseFloat(node.style.left) / 100 * stage.clientWidth;
    const t = parseFloat(node.style.top) / 100 * stage.clientHeight;
    const w = parseFloat(node.style.width) / 100 * stage.clientWidth;
    const h = parseFloat(node.style.height) / 100 * stage.clientHeight;
    minLeft = Math.min(minLeft, l);
    maxRight = Math.max(maxRight, l + w);
    minTop = Math.min(minTop, t);
    maxBottom = Math.max(maxBottom, t + h);
  }
  if (!Number.isFinite(minLeft)) { pop.hidden = true; return; }
  el("popDefine").hidden = el("definitionStart").disabled;
  pop.hidden = false;
  const popW = pop.offsetWidth || 240;
  const popH = pop.offsetHeight || 34;
  const center = (minLeft + maxRight) / 2;
  const left = Math.max(8, Math.min(center - popW / 2, Math.max(8, stage.clientWidth - popW - 8)));
  const top = minTop >= popH + 12 ? minTop - popH - 8 : Math.min(stage.clientHeight - popH - 8, maxBottom + 8);
  pop.style.left = Math.round(left) + "px";
  pop.style.top = Math.round(Math.max(4, top)) + "px";
}

function setRegionMode(active) {
  selectingRegion = active;
  regionStart = null;
  overlay.classList.toggle("select-region", active);
  el("visualSelect").setAttribute("aria-pressed", String(active));
  el("composerVisual").setAttribute("aria-pressed", String(active));
  if (active) {
    hideSelectionPopover();
    el("notice").textContent = "Drag a box around a figure, chart, or equation. Include its caption if helpful.";
  } else if (el("notice").textContent.startsWith("Drag a box around")) {
    el("notice").textContent = "";
  }
  updateComposerContext();
}

function showRegion(box) {
  const node = el("visualBox");
  node.hidden = !box;
  if (!box) return;
  const [x0, y0, x1, y1] = box;
  Object.assign(node.style, { left: x0 * 100 + "%", top: y0 * 100 + "%",
    width: (x1 - x0) * 100 + "%", height: (y1 - y0) * 100 + "%" });
}

function regionPoint(event) {
  const rect = overlay.getBoundingClientRect();
  const clip = value => Math.min(1, Math.max(0, value));
  return [clip((event.clientX - rect.left) / rect.width), clip((event.clientY - rect.top) / rect.height)];
}

function dragRegion(event) {
  const [x, y] = regionPoint(event);
  const [left, top] = regionStart;
  return [Math.min(left, x), Math.min(top, y), Math.max(left, x), Math.max(top, y)];
}

el("visualSelect").addEventListener("click", () => {
  setRegionMode(!selectingRegion);
  if (!selectingRegion) showRegion(region);
});
overlay.addEventListener("pointermove", event => { if (regionStart) showRegion(dragRegion(event)); });
overlay.addEventListener("pointercancel", () => { setRegionMode(false); showRegion(region); });

function sendRecap() {
  return { type: "recapStep", id: recap?.id, number: recapIndex, zoom, speed: Number(el("listenSpeed").value) };
}

function continueRecap(id) {
  if (id !== "recap" || !recap) return false;
  if (++recapIndex < recap.steps.length) {
    host.postMessage(sendRecap());
    return true;
  }
  el("recapRecall").hidden = false;
  el("recapAnswer").focus();
  return false;
}

function setRecap(plan) {
  speechUI.stopTurn("recap");
  recap = plan?.recapId && plan.directCount
    ? { id: plan.recapId, question: plan.question, steps: plan.steps.slice(0, Math.min(3, plan.directCount)) } : null;
  el("recap").hidden = !recap;
  el("recapRecall").hidden = true;
  el("recapEvidence").hidden = true;
  el("recapEvidence").replaceChildren();
  el("recapAnswer").value = "";
  el("recapQuestion").textContent = recap?.question || "";
}

el("recapSpeech").appendChild(speechUI.createControls("recap", () => {
  guidedUI.pause();
  remember();
  recapIndex = 0;
  el("recapRecall").hidden = true;
  el("recapEvidence").hidden = true;
  return sendRecap();
}, "Listen to recap"));
speechUI.complete("recap", true);
el("recapReveal").addEventListener("click", () => {
  if (!recap) return;
  const entries = recap.steps.map((step, number) => {
    const entry = document.createElement("p");
    const source = document.createElement("button");
    source.textContent = "PDF page " + step.page;
    source.addEventListener("click", () => {
      if (!loading && !answering) {
        remember();
        host.postMessage({ type: "guideGoto", number, zoom });
      }
    });
    entry.textContent = step.quote + " ";
    entry.append(source);
    return entry;
  });
  el("recapEvidence").replaceChildren(...entries);
  el("recapEvidence").hidden = false;
});

el("selectionSpeech").appendChild(speechUI.createControls(0, () => {
  guidedUI.pause();
  return { type: selectionText() ? "readSelection" : "readPage", ...requestSource(),
    speed: Number(el("listenSpeed").value) };
}));
el("guideSpeech").appendChild(speechUI.createControls("guide", () => {
  guidedUI.pause();
  return { type: "speechGuide", evidenceId: guideSource?.evidenceId,
    speed: Number(el("listenSpeed").value) };
}, "Read aloud"));
speechUI.complete("guide", true);
el("studyGuide").addEventListener("click", () => {
  if (!guideSource) return;
  studyUI.start({ page: guideSource.page, fingerprint: guideSource.fingerprint,
    start: guideSource.start_word, end: guideSource.end_word });
});
speechUI.complete(0, true);
el("back").disabled = true;

function selectionText() {
  if (!page || selectedStart < 0 || selectedEnd < 0) return "";
  const first = Math.min(selectedStart, selectedEnd);
  const last = Math.max(selectedStart, selectedEnd);
  return page.words.slice(first, last + 1).map((w) => w[4]).join(" ").slice(0, 2500);
}

function updateStarterCards() {
  const cards = document.querySelectorAll(".starter-card");
  if (cards.length < 4) return;
  const passage = selectionText() || currentContext;
  let specs;
  if (region) {
    specs = [
      { title: "Walk through diagram", desc: "Explain the visible steps and flow", prompt: "Walk through what this figure shows step by step.", scope: "visual" },
      { title: "Explain labels & axes", desc: "Break down every visible label or symbol", prompt: "Explain the key labels, axes, and symbols in this figure.", scope: "visual" },
      { title: "Check assumptions", desc: "Separate visible details from inference", prompt: "What does the selected region establish, and what remains uncertain?", scope: "visual" },
      { title: "Check understanding", desc: "Practice recall on this page", action: "study" },
    ];
  } else if (passage) {
    const canDefine = passage.length <= 120 && passage.trim().split(/\s+/).length <= 12;
    specs = [
      { title: "Explain simply", desc: "Plain language with a practical example", prompt: "Explain this passage simply, with a practical example.", scope: "selection" },
      { title: "Check understanding", desc: "Quiz yourself on this selection", action: "study" },
      { title: "Pin for comparison", desc: "Keep this quote while reading ahead", action: "pin" },
      canDefine
        ? { title: "Find definition", desc: "Look up this term in the PDF", action: "define" }
        : { title: "Summarize passage", desc: "Distill the core point concisely", prompt: "Summarize the core point of this passage concisely.", scope: "selection" },
    ];
  } else {
    specs = [
      { title: "Explain with example", desc: "Break down this page clearly", prompt: "Explain the main concept on this page simply, with a practical example.", scope: "page" },
      { title: "Key takeaways", desc: "Extract core ideas and definitions", prompt: "Summarize the main ideas and key terms on this page.", scope: "page" },
      { title: "Analyze whole PDF", desc: "Source-verified tour across all pages", prompt: "What are the main ideas in this document?", scope: "guide-all" },
      { title: "Check understanding", desc: "Practice recall on this page", action: "study" },
    ];
  }
  specs.forEach((spec, index) => {
    const card = cards[index];
    if (!card) return;
    delete card.dataset.action;
    delete card.dataset.prompt;
    delete card.dataset.scope;
    if (spec.action) card.dataset.action = spec.action;
    if (spec.prompt) card.dataset.prompt = spec.prompt;
    if (spec.scope) card.dataset.scope = spec.scope;
    const titleEl = card.querySelector(".starter-title");
    const descEl = card.querySelector(".starter-desc");
    if (titleEl) titleEl.textContent = spec.title;
    if (descEl) descEl.textContent = spec.desc;
  });
}

function updateComposerContext() {
  const passage = selectionText() || currentContext;
  const source = page ? "Page " + page.page : "Opening PDF…";
  const showVisual = Boolean(region) || el("tutorScope").value === "visual" || selectingRegion;
  el("composerContext").textContent = source + (region ? " · Image region" : passage ? " · Selection" : "");
  el("selectionLabel").textContent = page ? "Selected passage · Page " + page.page : "Selected passage";
  el("selection").textContent = passage;
  el("selection").hidden = !passage;
  el("selectionWrap").hidden = !passage;
  el("visualPillText").textContent = region
    ? (page ? "Image region · Page " + page.page : "Image region")
    : "Drag a box on the PDF to select a graph or figure";
  el("visualPill").classList.toggle("pending", !region);
  el("visualPill").hidden = !showVisual;
  el("visualReselect").hidden = !region;
  updateStarterCards();
}

function drawSelection() {
  const min = Math.min(selectedStart, selectedEnd);
  const max = Math.max(selectedStart, selectedEnd);
  overlay.querySelectorAll(".word").forEach((node) => {
    const idx = Number(node.dataset.index);
    node.classList.toggle("selected", min >= 0 && idx >= min && idx <= max);
  });
  updateComposerContext();
  setControls();
}

function resetSelection() {
  selectedStart = -1;
  selectedEnd = -1;
  dragging = false;
  hideSelectionPopover();
  drawSelection();
}

function render(data, restore) {
  const changed = page && data.sha256 !== page.sha256;
  if (changed) {
    locations = [];
    el("back").disabled = true;
    el("definitionResults").hidden = true;
    findUI.reset("PDF changed. Search again.");
    guidedUI.clearResults();
    el("pins").replaceChildren();
  }
  if (restore && restore.page === data.page) restoreScroll = restore;
  if (restoreScroll?.page !== data.page || restoreScroll.fingerprint !== data.sha256) restoreScroll = null;
  const scroll = restoreScroll?.scroll || 0;
  const left = restoreScroll?.left || 0;
  const image = el("pageImage");
  page = data;
  region = null;
  showRegion(null);
  setRegionMode(false);
  if (el("tutorScope").value === "visual") {
    el("tutorScope").value = "page";
    selectScope();
  }
  if (!referencePending) { referenceOrigin = null; closeReferenceResults(); }
  loading = false;
  setZoom(restoreScroll?.zoom ?? zoom);
  restoreScroll = null;
  // Keep page geometry stable before the PNG loads so jump-to-source scrolls reliably.
  image.width = Math.round(data.width);
  image.height = Math.round(data.height);
  image.style.aspectRatio = data.width + " / " + data.height;
  el("pageNumber").value = data.page;
  el("pageNumber").max = data.pages;
  el("guideFirst").max = data.pages;
  el("guideLast").max = data.pages;
  if (data.sections) {
    sections = data.sections;
    const select = el("outline");
    select.replaceChildren(new Option("PDF outline", ""));
    for (const item of sections) select.add(new Option("  ".repeat(Math.min(item.level - 1, 10)) + item.title, item.page));
    select.hidden = !sections.length;
    el("guideSectionOption").disabled = !sections.length;
    if (!sections.length && el("tutorScope").value === "guide-section") {
      el("tutorScope").value = "guide-all";
      selectScope();
    }
  }
  el("ocr").hidden = data.words.length > 0 && !data.ocr;
  el("ocrLanguage").hidden = el("ocr").hidden;
  el("notice").textContent = "";
  stage.hidden = false;
  el("pageImage").src = "data:image/png;base64," + data.png_base64;
  el("pageImage").alt = "PDF page " + data.page + " of " + data.pages;
  el("pages").textContent = "/ " + data.pages;
  const filename = data.file ? data.file.split(/[\\/]/).at(-1).replace(/[\r\n\t]+/g, " ") : "PrecisionPDF";
  el("documentName").textContent = filename;
  el("documentName").title = filename;
  el("prev").disabled = data.page <= 1;
  el("next").disabled = data.page >= data.pages;
  overlay.replaceChildren();
  const fragment = document.createDocumentFragment();
  const { pageReferences, referenceAt, captionAt } = globalThis.precisionPDFReferences;
  const rows = pageReferences(data);
  const references = new Map();
  for (let index = 0; index < rows.length; index++) {
    const item = referenceAt(rows, index);
    if (!item || captionAt(rows, index)) continue;
    for (let word = item.start; word <= item.end; word++) references.set(word, item);
    index = item.end;
  }
  data.words.forEach((word, index) => {
    const [x0, y0, x1, y1, text] = word;
    const box = document.createElement("span");
    box.className = "word";
    box.dataset.index = String(index);
    const reference = references.get(index);
    box.title = reference ? "Go to " + reference.label : text;
    if (reference) {
      box.classList.add("reference");
      box.dataset.reference = reference.start;
      if (index === reference.start) {
        box.tabIndex = 0;
        box.setAttribute("role", "link");
      }
    }
    box.setAttribute("aria-label", reference ? "Go to " + reference.label : text);
    box.style.left = (100 * x0 / data.width) + "%";
    box.style.top = (100 * y0 / data.height) + "%";
    box.style.width = (100 * (x1 - x0) / data.width) + "%";
    box.style.height = (100 * (y1 - y0) / data.height) + "%";
    fragment.appendChild(box);
  });
  overlay.appendChild(fragment);
  guidedUI.onPage();
  // A previous page's passage must not be treated as evidence on this page.
  currentContext = "";
  resetSelection();
  updateEmptyState();
  studyUI.updatePageCue(data.page);
  reader.scrollTo({ top: scroll, left });
  savePosition();
  if (data.ocr) el("notice").textContent = "OCR text · check quotations against the page.";
  else if (!data.words.length) el("notice").textContent = "No selectable text on this page. Try OCR this page.";

}

overlay.addEventListener("pointerdown", (event) => {
  if (selectingRegion && !loading && event.button === 0) {
    event.preventDefault();
    overlay.setPointerCapture(event.pointerId);
    regionStart = regionPoint(event);
    return;
  }
  const word = event.target.closest(".word");
  if (loading || !word || event.button !== 0) return;
  event.preventDefault();
  if (el("notice").textContent === "Image region selected.") el("notice").textContent = "";
  hideSelectionPopover();
  selectedStart = Number(word.dataset.index);
  selectedEnd = selectedStart;
  dragging = true;
  drawSelection();
});
overlay.addEventListener("pointerover", (event) => {
  if (!dragging) return;
  const word = event.target.closest(".word");
  if (word) {
    selectedEnd = Number(word.dataset.index);
    drawSelection();
  }
});
function followReference(start) {
  if (!page || loading || answering || referencePending) return;
  referenceOrigin = readingPosition();
  resetSelection();
  currentContext = "";
  updateComposerContext();
  guidedUI.pause();
  speechUI.stop();
  el("referenceList").replaceChildren();
  el("referenceResults").hidden = false;
  el("referenceStatus").textContent = "Looking for the caption…";
  referencePending = true;
  host.postMessage({ type: "referenceStart", start, page: page.page, fingerprint: page.sha256, zoom });
}

function closeReferenceResults() {
  el("referenceResults").hidden = true;
  el("referenceList").replaceChildren();
}

el("referenceClose").addEventListener("click", () => {
  if (!referencePending) closeReferenceResults();
});

overlay.addEventListener("keydown", event => {
  const start = event.target.dataset.reference;
  if (start !== undefined && (event.key === "Enter" || event.key === " ")) {
    event.preventDefault();
    followReference(Number(start));
  }
});

window.addEventListener("pointerup", event => {
  if (regionStart) {
    const box = dragRegion(event);
    setRegionMode(false);
    if (box[2] - box[0] < .005 || box[3] - box[1] < .005) {
      showRegion(region);
      el("notice").textContent = "Select a larger area using Explain figure / equation.";
      return;
    }
    region = box;
    showRegion(region);
    if (el("tutorPane").hidden) el("assistantToggle").click();
    guidedUI.pause();
    el("tutorScope").value = "visual";
    selectScope();
    updateComposerContext();
    el("notice").textContent = "Image region selected.";
    el("question").value = "";
    resizeQuestion();
    el("question").focus();
    return;
  }
  if (!dragging) return;
  dragging = false;
  const word = event.target?.closest?.(".word");
  if (selectedStart === selectedEnd && word?.dataset.index === String(selectedStart) &&
      word.dataset.reference !== undefined) {
    followReference(Number(word.dataset.reference));
    return;
  }
  const selection = selectionText();
  currentContext = selection;
  updateComposerContext();
  positionSelectionPopover();
});
window.addEventListener("blur", () => { dragging = false; });

function navigate(delta) {
  if (page && page.page + delta >= 1 && page.page + delta <= page.pages) jump(page.page + delta, false);
}

el("assistantToggle").addEventListener("click", event => {
  const panel = el("tutorPane");
  const show = panel.hidden;
  panel.hidden = !show;
  panel.parentElement.classList.toggle("reading-only", !show);
  event.currentTarget.setAttribute("aria-pressed", String(show));
  if (!show) {
    guidedUI.pause();
    speechUI.stopTurn("guide");
  }
});

el("pageNumber").addEventListener("keydown", event => {
  if (event.key === "Enter") jump(Number(event.target.value));
});
el("outline").addEventListener("change", event => jump(Number(event.target.value)));
el("zoom").addEventListener("change", event => {
  if (!page || loading || answering) return;
  setZoom(Number(event.target.value));
  savePosition();
  restoreScroll = { page: page.page, scroll: reader.scrollTop, left: reader.scrollLeft, zoom, fingerprint: page.sha256 };
  jump(page.page, false);
});
el("back").addEventListener("click", () => {
  if (!locations.length || loading || answering) return;
  restoreScroll = locations.pop();
  el("back").disabled = !locations.length;
  setZoom(restoreScroll.zoom);
  jump(restoreScroll.page, false);
});
el("ocr").addEventListener("click", () => {
  if (!page || loading || answering) return;
  const language = el("ocrLanguage").value.trim();
  if (!/^[a-z]{3}(?:\+[a-z]{3})*$/.test(language)) {
    el("notice").textContent = "Enter installed Tesseract languages such as eng or eng+spa.";
    return;
  }
  restoreScroll = { page: page.page, scroll: reader.scrollTop, left: reader.scrollLeft, zoom, fingerprint: page.sha256 };
  host.postMessage({ type: "ocr", page: page.page, zoom, language });
});
for (const type of ["pin", "quote"]) {
  el(type).addEventListener("click", () => host.postMessage({ type, ...requestSource() }));
}

window.addEventListener("keydown", event => {
  if (event.ctrlKey || event.metaKey || event.altKey || event.defaultPrevented ||
      event.target.closest("input, textarea, select, button, [contenteditable]")) return;
  if (event.key === "ArrowLeft") { event.preventDefault(); navigate(-1); }
  if (event.key === "ArrowRight") { event.preventDefault(); navigate(1); }
});

el("listenFollow").addEventListener("change", () => {
  if (!el("listenFollow").checked) clearHighlight("spoken");
});
el("prev").addEventListener("click", () => navigate(-1));
el("next").addEventListener("click", () => navigate(1));
function clearActiveSelection() {
  currentContext = "";
  resetSelection();
  host.postMessage({ type: "selectionCleared" });
}
el("clear").addEventListener("click", clearActiveSelection);
el("clearSelectionInline").addEventListener("click", clearActiveSelection);
el("popAsk").addEventListener("click", () => {
  if (el("tutorPane").hidden) el("assistantToggle").click();
  el("question").focus();
});
el("popStudy").addEventListener("click", () => el("studyStart").click());
el("popPin").addEventListener("click", () => el("pin").click());
el("popDefine").addEventListener("click", () => el("definitionStart").click());
el("popListen").addEventListener("click", () => el("selectionSpeech").querySelector("button")?.click());
el("popQuote").addEventListener("click", () => el("quote").click());
el("popClear").addEventListener("click", clearActiveSelection);

const mainEl = document.querySelector("main");
const resizer = el("paneResizer");
const savedState = host.getState?.() || {};
function applyTutorWidth(px) {
  if (typeof px === "number" && Number.isFinite(px)) {
    const clamped = Math.max(300, Math.min(px, Math.max(300, window.innerWidth - 285)));
    mainEl.style.setProperty("--tutor-width", Math.round(clamped) + "px");
    return Math.round(clamped);
  }
  mainEl.style.removeProperty("--tutor-width");
  return null;
}
if (savedState.tutorWidth) applyTutorWidth(savedState.tutorWidth);
let resizing = false;
resizer.addEventListener("pointerdown", event => {
  if (event.button !== 0 || mainEl.classList.contains("reading-only")) return;
  event.preventDefault();
  resizing = true;
  resizer.classList.add("dragging");
  resizer.setPointerCapture(event.pointerId);
});
resizer.addEventListener("pointermove", event => {
  if (!resizing) return;
  const rect = mainEl.getBoundingClientRect();
  applyTutorWidth(rect.right - event.clientX);
});
resizer.addEventListener("pointerup", event => {
  if (!resizing) return;
  resizing = false;
  resizer.classList.remove("dragging");
  const rect = mainEl.getBoundingClientRect();
  const width = applyTutorWidth(rect.right - event.clientX);
  host.setState?.({ ...(host.getState?.() || {}), tutorWidth: width });
});
resizer.addEventListener("pointercancel", () => {
  resizing = false;
  resizer.classList.remove("dragging");
});
resizer.addEventListener("dblclick", () => {
  applyTutorWidth(null);
  host.setState?.({ ...(host.getState?.() || {}), tutorWidth: null });
});
resizer.addEventListener("keydown", event => {
  if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
  event.preventDefault();
  const current = el("tutorPane").getBoundingClientRect().width;
  const delta = event.key === "ArrowLeft" ? 24 : -24;
  const width = applyTutorWidth(current + delta);
  host.setState?.({ ...(host.getState?.() || {}), tutorWidth: width });
});
el("clearVisualInline").addEventListener("click", () => {
  region = null;
  showRegion(null);
  setRegionMode(false);
  if (el("notice").textContent === "Image region selected.") el("notice").textContent = "";
  if (el("tutorScope").value === "visual") {
    el("tutorScope").value = "page";
    selectScope();
  }
  updateComposerContext();
  setControls();
});
document.querySelectorAll(".starter-card").forEach(card => {
  card.addEventListener("click", () => {
    if (loading || answering || guiding || !page) return;
    if (card.dataset.action === "study") {
      el("studyStart").click();
      return;
    }
    if (card.dataset.action === "pin") {
      el("pin").click();
      return;
    }
    if (card.dataset.action === "define") {
      el("definitionStart").click();
      return;
    }
    if (card.dataset.scope) {
      el("tutorScope").value = card.dataset.scope;
      selectScope();
    }
    if (card.dataset.prompt) {
      el("question").value = card.dataset.prompt;
      resizeQuestion();
      el("ask").click();
    }
  });
});
el("newThread").addEventListener("click", () => {
  if (answering || guiding) return;
  currentContext = "";
  resetSelection();
  guidedUI.clearResults(true);
  setRecap(null);
  guideSource = null;
  host.postMessage({ type: "reset" });
});
el("question").addEventListener("input", resizeQuestion);
el("ask").addEventListener("click", () => {
  if (!page || answering || guiding || loading) return;
  const question = el("question").value.trim();
  if (!question) { el("threadStatus").textContent = "Enter a question first."; return; }
  el("threadStatus").textContent = "";
  const scope = el("tutorScope").value;
  if (isGuidedScope(scope)) {
    speechUI.stop();
    guidedUI.start({ question, approach: el("guideApproach").value, grounding: el("tutorGrounding").value });
    return;
  }
  if (scope === "visual" && !region) {
    setRegionMode(true);
    el("threadStatus").textContent = "Drag a box around a graph, figure, or equation on the PDF first.";
    return;
  }
  if (!page.words.length && scope === "page" && !el("pins").childElementCount) {
    el("threadStatus").textContent = "This page has no selectable words. Use OCR this page or select an image region.";
    return;
  }
  answering = true;
  tutorUI.resetTurnState();
  el("question").readOnly = true;
  el("stopAsk").hidden = false;
  setControls();
  host.postMessage({ type: "ask", level: el("tutorLevel").value, ...requestSource(), scope, grounding: el("tutorGrounding").value, question,
    ...(scope === "visual" ? { box: region } : {}) });
});
el("question").addEventListener("keydown", (event) => {
  if (event.key === "Enter" && (event.ctrlKey || event.metaKey || (!event.shiftKey && !event.isComposing))) {
    event.preventDefault();
    el("ask").click();
  }
});
el("copy").addEventListener("click", () => {
  if (!page || loading || answering || guiding) return;
  host.postMessage({ type: "copy", ...requestSource(), scope: el("tutorScope").value, grounding: el("tutorGrounding").value,
    question: el("question").value });
});

el("stopAsk").addEventListener("click", () => {
  if (answering) host.postMessage({ type: "cancelAsk" });
  else if (guiding) {
    host.postMessage({ type: "guideCancel" });
    el("guideStatus").textContent = "Cancelling analysis…";
  }
});

function finishTurn(success) {
  tutorUI.finishTurn(success, () => {
    answering = false;
    el("stopAsk").hidden = true;
    el("question").readOnly = false;
    if (success) resizeQuestion();
    setControls();
  });
}

el("providerPicker").addEventListener("click", () => host.postMessage({ type: "pickProvider" }));
window.addEventListener("message", (event) => {
  const message = event.data;
  if (!message || typeof message !== "object") return;
  if (message.type === "provider") {
    const picker = el("providerPicker");
    picker.textContent = message.name + " ▾";
    picker.title = "Choose AI provider · " + message.label;
    picker.disabled = false;
    return;
  }
  if (message.type === "guide-plan") setRecap(message.plan);
  if (["guide-clear", "guide-error", "reader-text-changed"].includes(message.type)) setRecap(null);
  if (message.type === "recap-source") { highlight(message, "guided"); return; }
  if (message.type === "comparison-list") {
    el("comparisonList").textContent = message.labels.join(" · ");
    return;
  }
  if (message.type === "tutor-status") { el("threadStatus").textContent = message.message; return; }
  if (message.type === "region-source" && page?.sha256 === message.fingerprint && page.page === message.page) {
    showRegion(message.box);
    el("visualBox").scrollIntoView({ block: "center", inline: "nearest" });
    return;
  }
  if (speechUI.onMessage(message) || studyUI.onMessage(message)) return;
  if (message.type === "reference-progress") {
    el("referenceStatus").textContent = message.message;
    return;
  }
  if (message.type === "reference-error") {
    referencePending = false;
    el("referenceStatus").textContent = message.message;
    el("referenceResults").hidden = false;
    return;
  }
  if (message.type === "reference-leaving") {
    remember(referenceOrigin);
    return;
  }
  if (message.type === "reference-plan") {
    referencePending = false;
    const { steps } = message.plan;
    el("referenceStatus").textContent = steps.length ? "Choose a caption for " + message.label :
      "No matching caption found for " + message.label + ".";
    el("referenceList").replaceChildren(...steps.map((step, number) => {
      const button = document.createElement("button");
      button.textContent = "Page " + step.page + " · " + step.quote;
      button.addEventListener("click", () => {
        if (loading || answering || referencePending) return;
        referencePending = true;
        host.postMessage({ type: "referenceGoto", number, zoom });
      });
      return button;
    }));
    return;
  }
  if (message.type === "reference-activate" || message.type === "reference-link") {
    referencePending = false;
    referenceOrigin = null;
    if (message.fingerprint !== page?.sha256) return;
    closeReferenceResults();
    if (message.step && highlight(message, "found")) return;
    if (message.type === "reference-link" && message.page === page.page && message.to) {
      const [x, y] = message.to;
      reader.scrollTo({
        top: Math.max(0, stage.offsetTop + y / page.height * stage.clientHeight - 12),
        left: Math.max(0, stage.offsetLeft + x / page.width * stage.clientWidth - reader.clientWidth * 0.15)
      });
    }
    return;
  }
  if (message.type === "guide-activate") {
    speechUI.stopTurn("guide");
    guideSource = { ...message.step, fingerprint: message.fingerprint, narrationAvailable: message.narrationAvailable };
    setControls();
  }
  if (["guide-clear", "guide-plan", "guide-error", "reader-text-changed"].includes(message.type)) {
    speechUI.stopTurn("guide");
    guideSource = null;
    setControls();
  }
  if (guidedUI.onMessage(message)) return;
  if (findUI.onMessage(message)) return;
  if (message.type === "loading") {
    if (!message.recap) speechUI.stop();
    el("notice").textContent = "Loading page…";
    loading = true;
    setControls();
  } else if (message.type === "page") {
    render(message.data, message.restore);
  } else if (message.type === "page-error") {
    loading = false;
    restoreScroll = null;
    el("notice").textContent = message.message;
    setControls();
  } else if (message.type === "reader-text-changed") {
    guidedUI.clearResults();
    findUI.reset("Page text changed. Search again.");
  } else if (message.type === "pins") {
    tutorUI.renderPins(message.pins);
  } else if (message.type === "evidence-source") {
    highlight(message, "found");
  } else if (message.type === "tutor-reviewing") {
    tutorUI.setReviewing(message.repairing);
  } else if (message.type === "tutor-answer") {
    tutorUI.renderAnswer(message);
  } else if (message.type === "reader-notice") {
    el("notice").textContent = message.message;
  } else if (message.type === "thread-reset") {
    tutorUI.clearThread(message.reason, message.preserveSelection === true);
  } else if (message.type === "thread-restore") {
    tutorUI.restoreTurns(message.turns || []);
  } else if (message.type === "context-updated") {
    updateComposerContext();
  } else if (message.type === "thinking") {
    tutorUI.beginTurn(message);
  } else if (message.type === "chunk") {
    tutorUI.appendChunk(message.text);
  } else if (message.type === "done") {
    speechUI.complete(message.turnId, message.speechAvailable === true);
    finishTurn(message.success);
  } else if (message.type === "tutor-rejected") {
    el("threadStatus").textContent = message.message;
    finishTurn(false);
  } else if (message.type === "tutor-error") {
    tutorUI.renderError(message.message);
  } else if (message.type === "copied") {
    el("threadStatus").textContent = "Copied to clipboard.";
  }
});

selectScope();
setControls();
updateEmptyState();
host.postMessage({ type: "ready" });
