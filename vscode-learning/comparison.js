"use strict";

const TERMS = /[\p{L}\p{N}]+/gu;
const COMMON = new Set("about across also an and are as at be by can compare could differ difference do does each from have how if in into is it of on or should than that the their them these they this those to us we what when where which who why will with would".split(" "));
const terms = text => (text.toLowerCase().match(TERMS) || []).filter(word => word.length > 1 && !COMMON.has(word));

const K1 = 1.2;
const B = 0.75;

function comparisonSources(documents, question) {
  const query = new Set(terms(question));
  const docWindows = [];
  const df = new Map();
  let totalWindows = 0;
  let totalLength = 0;

  for (const doc of documents) {
    const windows = [];
    for (const [page, words] of doc.index.word_pages.entries()) {
      for (let start = 0; start < words.length; start += 75) {
        const slice = words.slice(start, start + 110);
        const quote = slice.map(word => word[0]).join(" ");
        const tokens = terms(quote);
        const tf = new Map();
        for (const token of tokens) {
          if (query.has(token)) tf.set(token, (tf.get(token) || 0) + 1);
        }
        if (tf.size) {
          for (const term of tf.keys()) df.set(term, (df.get(term) || 0) + 1);
          windows.push({
            page: page + 1,
            start_word: start,
            end_word: start + slice.length - 1,
            quote,
            tf,
            length: tokens.length,
          });
        }
        totalWindows++;
        totalLength += tokens.length;
      }
    }
    docWindows.push({ doc, windows });
  }

  const avgdl = totalWindows && totalLength ? totalLength / totalWindows : 1;
  let id = 0;
  const sources = [];
  const coverage = [];

  for (const { doc: { target, label, index, version }, windows } of docWindows) {
    const matches = [];
    for (const window of windows) {
      let score = 0;
      for (const [term, count] of window.tf.entries()) {
        const docFreq = df.get(term) || 0;
        const idf = Math.log(1 + (totalWindows - docFreq + 0.5) / (docFreq + 0.5));
        score += idf * ((count * (K1 + 1)) / (count + K1 * (1 - B + B * (window.length / avgdl))));
      }
      if (score > 0) matches.push({ page: window.page, start_word: window.start_word, end_word: window.end_word, quote: window.quote, score });
    }
    matches.sort((a, b) => b.score - a.score);
    const picked = [];
    const seen = new Set();
    for (const match of matches) {
      const key = match.quote.toLowerCase().replace(/\s+/g, " ").trim();
      if (seen.has(key)) continue;
      if (picked.some(previous => previous.page === match.page && previous.end_word >= match.start_word &&
        previous.start_word <= match.end_word)) continue;
      seen.add(key);
      picked.push(match);
      if (picked.length === 5) break;
    }
    coverage.push(label + ": " + picked.length + " matching excerpts" +
      (index.skipped_pages.length ? ", " + index.skipped_pages.length + " pages without text" : ""));
    for (const { page, start_word, end_word, quote } of picked) {
      sources.push({ id: "s" + (++id), page, start_word, end_word, quote, document: label,
        role: "comparison excerpt", fingerprint: index.sha256, target, version, truncated: true });
    }
  }
  return { sources, coverage };
}

module.exports = { comparisonSources };
