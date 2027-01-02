"use strict";

// Model discovery uses only the selected provider's fixed endpoint and its own credentials.
async function httpModels(id, key, token, fetchImpl = globalThis.fetch) {
  const headers = {};
  let endpoint;
  if (id === "openai") {
    endpoint = "https://api.openai.com/v1/models";
    headers.Authorization = "Bearer " + key;
  } else if (id === "gemini") {
    endpoint = "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000";
    headers["x-goog-api-key"] = key;
  } else if (id === "ollama") {
    endpoint = "http://127.0.0.1:11434/api/tags";
  } else throw new Error("Unknown model catalog.");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  const listener = token.onCancellationRequested(() => controller.abort());
  try {
    const models = [];
    let bytes = 0, next;
    for (let page = 0; page < 10; page++) {
      if (token.isCancellationRequested) throw new Error();
      const res = await fetchImpl(endpoint + (next ? "&pageToken=" + encodeURIComponent(next) : ""),
        { headers, redirect: "error", credentials: "omit", signal: controller.signal });
      if (!res.ok) throw new Error();
      const chunks = [];
      for await (const chunk of res.body) {
        bytes += chunk.length;
        if (bytes > 4194304) throw new Error();
        chunks.push(chunk);
      }
      const data = JSON.parse(Buffer.concat(chunks).toString());
      for (const row of id === "openai" ? data.data : data.models) {
        if (id === "gemini" && !row.supportedGenerationMethods?.includes("generateContent")) continue;
        const model = id === "openai" ? row.id : id === "gemini" ? row.name.replace(/^models\//, "") : row.name;
        models.push({ model, label: row.displayName });
      }
      next = id === "gemini" && data.nextPageToken;
      if (!next) return models;
    }
    throw new Error();
  } finally {
    clearTimeout(timer);
    listener.dispose();
    controller.abort();
  }
}

module.exports = { httpModels };
