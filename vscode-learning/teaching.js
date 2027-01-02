"use strict";

const levels = new Map([
  ["beginner", "Start with familiar language. Define necessary terminology using the evidence and explain one relationship at a time."],
  ["intermediate", "Connect the key ideas. Explain how the mechanism works and the conditions under which it applies."],
  ["advanced", "Preserve precise notation and terminology. Examine assumptions, limitations and supported implications."]
]);

function teachingStyle(level) {
  return [
    levels.get(level) || "Adapt the depth to the learner’s question and apparent familiarity.",
    "Use the learner’s language unless they request another. Explain in your own words and reserve verbatim text for evidence or explicit quotation requests.",
    "Answer directly first. For a complex answer, use short descriptive Markdown headings and numbered steps where the evidence establishes a sequence. Keep simple answers short.",
    "Respect the selected evidence and tutoring mode. Do not invent missing definitions or facts. In Socratic mode keep the answer to a clue and a guiding question."
  ].join(" ");
}

function readingActions(draft, question) {
  const term = typeof draft.searchTerm === "string" ? draft.searchTerm.trim() : "";
  return {
    needsImage: draft.needsImage === true,
    searchTerm: term && term.length <= 120 && term.split(/\s+/).length <= 12 && question?.includes(term) ? term : ""
  };
}

module.exports = { teachingStyle, readingActions };
