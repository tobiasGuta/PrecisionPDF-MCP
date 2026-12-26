"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");

test("question composer lives outside the unified scrolling feed", () => {
  const html = readFileSync(join(__dirname, "../media/viewer.html"), "utf8");
  const css = readFileSync(join(__dirname, "../media/viewer.css"), "utf8");
  const scroller = html.indexOf('id="tutorScroll"');
  const pins = html.indexOf('id="pins"');
  const empty = html.indexOf('id="threadEmpty"');
  const thread = html.indexOf('id="thread"');
  const guidePanel = html.indexOf('id="guidePanel"');
  const composer = html.indexOf('class="composer"');
  const question = html.indexOf('id="question"');
  assert.ok(scroller > 0 && pins > scroller && empty > scroller && thread > scroller && guidePanel > scroller);
  assert.ok(composer > guidePanel && question > composer);
  assert.match(css, /\.tutor\s*\{[^}]*grid-template-rows:\s*auto\s+minmax\(0,\s*1fr\)\s+auto/s);
  assert.match(css, /\.tutor-scroll\s*\{[^}]*overflow:\s*auto/s);
});

test("single-panel layout removes mode tabs and unifies chat and guided scopes", () => {
  const html = readFileSync(join(__dirname, "../media/viewer.html"), "utf8");
  assert.doesNotMatch(html, /id="manualMode"|id="guidedMode"|class="mode-switch"/);
  const scopeStart = html.indexOf('id="tutorScope"');
  const scopeEnd = html.indexOf("</select>", scopeStart);
  assert.ok(scopeStart > 0 && scopeEnd > scopeStart);
  const scopeHtml = html.slice(scopeStart, scopeEnd);
  for (const value of ["page", "selection", "pins", "comparison", "visual", "guide-all", "guide-section", "guide-range"]) {
    assert.match(scopeHtml, new RegExp(`value="${value}"`), `missing scope option ${value}`);
  }
  assert.doesNotMatch(scopeHtml, /id="visualScope"[^>]*disabled/);
});

test("all DOM IDs referenced by webview scripts exist in viewer.html", () => {
  const html = readFileSync(join(__dirname, "../media/viewer.html"), "utf8");
  const htmlIds = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]));
  for (const file of ["viewer.js", "tutor-viewer.js", "study-viewer.js", "find-viewer.js"]) {
    const code = readFileSync(join(__dirname, "../media", file), "utf8");
    const refs = new Set([...code.matchAll(/\bel\("([^"]+)"\)/g)].map(match => match[1]));
    for (const id of refs) {
      assert.ok(htmlIds.has(id), `${file} references missing DOM id "${id}"`);
    }
  }
});

test("new discussion and page-bound selections remain wired", () => {
  const viewer = readFileSync(join(__dirname, "../media/viewer.js"), "utf8");
  const extension = readFileSync(join(__dirname, "../extension.js"), "utf8");
  assert.match(viewer, /id|newThread/);
  assert.match(viewer, /fingerprint: page\?\.sha256/);
  assert.match(viewer, /preserveSelection/);
  assert.match(extension, /function selectedQuote/);
  assert.match(extension, /session\.reset\(\)/);
});

test("pane resizer, selection popover, and 2x2 starter grid are wired", () => {
  const html = readFileSync(join(__dirname, "../media/viewer.html"), "utf8");
  const css = readFileSync(join(__dirname, "../media/viewer.css"), "utf8");
  assert.match(html, /id="paneResizer"/);
  assert.match(html, /id="selectionPopover"/);
  assert.match(css, /\.starter-grid\s*\{[^}]*repeat\(2,\s*minmax\(0,\s*1fr\)\)/s);
  assert.match(css, /\.selection-actions\s+\.selection-only\s*\{\s*display:\s*none;\s*\}/);
});

test("socratic grounding mode and page review cue are present in viewer.html", () => {
  const html = readFileSync(join(__dirname, "../media/viewer.html"), "utf8");
  assert.match(html, /<option value="socratic">Socratic<\/option>/);
  assert.match(html, /id="pageReviewCue"/);
});
