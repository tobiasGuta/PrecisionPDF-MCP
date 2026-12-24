"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { groundedBridge, quoteOffset, foldTypography } = require("../relevance");

test("context requires a verbatim source fragment and an appropriately qualified connection", () => {
  const quote = "The flight data recorder preserves instrument readings.";
  const review = {
    bridgeQuote: "preserves instrument readings",
    link: "The recorded readings provide context when investigators reconstruct flight conditions."
  };
  assert.equal(groundedBridge(quote, review), true);
  assert.equal(groundedBridge(quote, { ...review, bridgeQuote: "preserves pilot conversations" }), false);
  assert.equal(groundedBridge(quote, { ...review, reason: "This directly answers the question." }), false);
  assert.equal(groundedBridge(quote, { ...review, link: "Related." }), false);
});

test("typography folding handles dashes, soft hyphens, and curly quotes consistently", () => {
  assert.equal(foldTypography("long\u00adterm \u2013 \u201cit\u2019s\u201d"), "longterm - \"it's\"");
  const words = ["The", "long\u00adterm", "model\u2019s", "trade\u2013off", "held."];
  assert.equal(quoteOffset(words, ["longterm", "model's", "trade-off"], true), 1);
  assert.equal(groundedBridge(
    "The model\u2019s trade\u2013off affects recall.",
    {
      bridgeQuote: "model's trade-off affects",
      link: "The trade-off provides background context for interpreting model behavior."
    }
  ), true);
});
