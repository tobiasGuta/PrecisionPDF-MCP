"use strict";

const { cliProvider } = require("./cli_provider");
const names = Object.freeze({
  copilot: "Copilot", codex: "ChatGPT via Codex", antigravity: "Antigravity CLI",
  openai: "OpenAI API", gemini: "Gemini API", ollama: "Ollama (127.0.0.1)"
});
const preference = "precisionpdf.provider";
const keyName = id => preference + "." + id + ".key";
const needsKey = id => id === "openai" || id === "gemini";
const isCli = id => id === "codex" || id === "antigravity";
const validChoice = (id, model) => Object.hasOwn(names, id) &&
  (id === "copilot" || (isCli(id) && model === undefined) || validModel(id, model));
const validModel = (id, model) => typeof model === "string" && !/^(sk-|AIza|AQ\.)/.test(model) &&
  (id === "antigravity" ? /^[a-zA-Z0-9][\w. ()+-]{0,119}$/ :
    id === "ollama" ? /^[a-zA-Z0-9][\w.:/-]{0,119}$/ : /^[a-zA-Z0-9][\w.-]{0,119}$/).test(model);

function restoreChoice(context) {
  const saved = context.globalState.get(preference);
  if (!saved) return { id: "copilot" };
  if (!validChoice(saved.id, saved.model)) {
    throw new Error("Invalid saved PDF provider. Choose a provider again.");
  }
  return saved;
}

async function chooseProvider(vscode, context, current) {
  const item = await vscode.window.showQuickPick(Object.entries(names).map(([id, label]) => ({
    id, label, description: id === current.id ? "Current" : "",
    detail: id === "codex" ? "Use codex login with ChatGPT · account limits apply" :
      id === "antigravity" ? "Use agy login · text only · account limits apply" :
      needsKey(id) ? "Uses a separate API key and quota" :
      id === "ollama" ? "Use an installed model on the extension host" : "Uses VS Code model access"
  })), { title: "Choose a provider for this reader and future readers" });
  if (!item) return;
  const { id } = item;
  const choice = { id };
  if (id === "copilot") {
    const models = await vscode.lm.selectChatModels({ vendor: "copilot" });
    const selected = await vscode.window.showQuickPick([
      { label: "Automatic", description: "Choose an available model for each request" },
      ...models.filter(m => m.id).map(m => ({ label: m.name || m.id, description: m.id, model: m.id }))
    ], { title: "Choose a Copilot model" });
    if (!selected) return;
    if (selected.model) choice.model = selected.model;
  } else {
    const cli = isCli(id);
    const model = await vscode.window.showInputBox({
      title: item.label + " model",
      prompt: cli ? "Press Enter for the CLI default or enter a model from " +
        (id === "codex" ? "Codex." : "agy models.") : "Enter the model ID from your provider or local installation",
      value: current.id === id ? current.model || "" : "",
      validateInput: value => (cli && !value.trim()) || validModel(id, value.trim()) ? undefined : "Enter a model ID, without a URL or API key."
    });
    if (model === undefined || !validChoice(id, model.trim() || undefined)) return;
    if (model.trim()) choice.model = model.trim();
    if (cli) {
      const provider = cliProvider(vscode, choice, names[id]);
      try {
        await vscode.window.withProgress({
          location: vscode.ProgressLocation.Notification, title: "Checking " + names[id] + " sign-in…", cancellable: true
        }, (_, token) => provider.checkLogin(token));
      } catch (error) {
        vscode.window.showErrorMessage(error.message);
        return;
      }
    }
  }
  if (needsKey(id) && !await context.secrets.get(keyName(id))) {
    const key = await vscode.window.showInputBox({
      title: "Save " + item.label + " key in VS Code SecretStorage", password: true, ignoreFocusOut: true
    });
    if (!key?.trim()) return;
    await context.secrets.store(keyName(id), key.trim());
  }
  await context.globalState.update(preference, choice);
  return choice;
}

async function forgetKey(vscode, context) {
  const item = await vscode.window.showQuickPick(["openai", "gemini"].map(id => ({ id, label: names[id] })),
    { title: "Remove a saved PrecisionPDF API key from this installation" });
  if (item) await context.secrets.delete(keyName(item.id));
}

function check(token) {
  if (token.isCancellationRequested) throw new Error("Request cancelled.");
}

async function copilot(vscode, token, limit, visual, selectedId) {
  const available = await vscode.lm.selectChatModels({ vendor: "copilot" });
  const models = selectedId ? available.filter(m => m.id === selectedId) : available;
  check(token);
  if (selectedId && !models.length) throw new Error("The selected Copilot model is unavailable. Choose another model.");
  const model = visual ? models.find(m => m.capabilities?.supportsImageToText === true)
    ?? models.find(m => m.capabilities?.supportsImageToText === undefined) : models[0];
  if (!model || (visual && !vscode.LanguageModelDataPart?.image)) {
    throw new Error(visual ? "Choose a Copilot model and VS Code version with image support." : "No Copilot model available. Check model access or choose a provider.");
  }
  return async (text, png) => {
    check(token);
    const content = png ? [new vscode.LanguageModelTextPart(text),
      vscode.LanguageModelDataPart.image(Buffer.from(png, "base64"), "image/png")] : text;
    const message = vscode.LanguageModelChatMessage.User(content);
    if (await model.countTokens(message, token) > model.maxInputTokens) {
      throw new Error("The prompt exceeds the context limit. Try a smaller selection.");
    }
    check(token);
    const response = await model.sendRequest([message], {}, token);
    let body = "";
    for await (const chunk of response.text) {
      check(token);
      body += chunk;
      if (body.length > limit) throw new Error("Copilot returned too much text.");
    }
    check(token);
    return body;
  };
}

function requestFor({ id, model }, key, text, png, limit) {
  const headers = { "Content-Type": "application/json" };
  const maxTokens = Math.ceil(limit / 2);
  if (id === "openai") {
    const content = [{ type: "input_text", text }];
    if (png) content.push({ type: "input_image", image_url: "data:image/png;base64," + png });
    headers.Authorization = "Bearer " + key;
    return { url: "https://api.openai.com/v1/responses", headers,
      body: { model, store: false, max_output_tokens: maxTokens, input: [{ role: "user", content }] } };
  }
  if (id === "gemini") {
    const parts = [{ text }];
    if (png) parts.push({ inline_data: { mime_type: "image/png", data: png } });
    headers["x-goog-api-key"] = key;
    return { url: "https://generativelanguage.googleapis.com/v1beta/models/" + model + ":generateContent", headers,
      body: { contents: [{ role: "user", parts }], generationConfig: { maxOutputTokens: maxTokens } } };
  }
  if (id !== "ollama") throw new Error("Unknown PDF provider.");
  const message = { role: "user", content: text };
  if (png) message.images = [png];
  return { url: "http://127.0.0.1:11434/api/chat", headers,
    body: { model, stream: false, messages: [message], options: { num_predict: maxTokens } } };
}

function outputText(id, data) {
  if (id === "openai" && data.status === "completed") {
    return data.output.filter(item => item.type === "message")
      .flatMap(item => item.content).filter(part => part.type === "output_text").map(part => part.text).join("");
  }
  if (id === "gemini" && data.candidates?.[0]?.finishReason === "STOP") {
    return data.candidates[0].content.parts.filter(p => !p.thought && typeof p.text === "string").map(p => p.text).join("");
  }
  if (id === "ollama" && data.done && data.done_reason !== "length") return data.message?.content;
}

// Bound the response before JSON parsing. Never surface provider errors containing source text.
async function sendHttp(fetchImpl, choice, request, token, limit) {
  check(token);
  const controller = new AbortController();
  const subscription = token.onCancellationRequested(() => controller.abort());
  const timeout = setTimeout(() => controller.abort(), 120000);
  const name = names[choice.id];
  let failure = " request failed. Check the connection and model ID.";
  try {
    const response = await fetchImpl(request.url, {
      method: "POST", headers: request.headers, body: JSON.stringify(request.body),
      signal: controller.signal, redirect: "error", credentials: "omit"
    });
    if (!response.ok) {
      failure = " returned HTTP " + response.status + ". Check model access, quota and input size.";
      throw new Error();
    }
    const chunks = [];
    let bytes = 0;
    for await (const chunk of response.body) {
      check(token);
      bytes += chunk.length;
      if (bytes > 1048576) { failure = " returned too much data."; throw new Error(); }
      chunks.push(chunk);
    }
    check(token);
    failure = " returned an incomplete or unreadable reply. Try a smaller selection or another model.";
    const result = outputText(choice.id, JSON.parse(Buffer.concat(chunks).toString("utf8")));
    if (typeof result !== "string" || !result.trim() || result.length > limit) throw new Error();
    return result;
  } catch {
    check(token);
    throw new Error(name + (controller.signal.aborted ? " timed out." : failure));
  } finally {
    clearTimeout(timeout);
    subscription.dispose();
    controller.abort();
  }
}

// Capture the destination before consent so switching providers cannot redirect a review or retry.
function providerFor(vscode, secrets, { id, model } = { id: "copilot" }, fetchImpl = globalThis.fetch) {
  if (!validChoice(id, model)) throw new Error("Invalid PDF provider or model.");
  const choice = { id, model };
  if (isCli(id)) return cliProvider(vscode, choice, names[id]);
  const label = !model ? names[id] : names[id] + " · " + model;
  const destination = id === "ollama" ? label + " (your server may use a cloud model)" : label;
  return {
    label, destination, name: names[id],
    async connect(token, limit, visual = false) {
      check(token);
      if (id === "copilot") return copilot(vscode, token, limit, visual, model);
      const key = needsKey(id) ? await secrets.get(keyName(id)) : undefined;
      if (needsKey(id) && !key) throw new Error("Choose " + names[id] + " again to enter an API key.");
      check(token);
      return (text, png) => sendHttp(fetchImpl, choice, requestFor(choice, key, text, png, limit), token, limit);
    }
  };
}

module.exports = { providerFor, chooseProvider, restoreChoice, forgetKey };
