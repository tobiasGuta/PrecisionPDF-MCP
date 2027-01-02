"use strict";

const { cliProvider } = require("./cli_provider");
const { validEffort } = require("./model_catalog");
const { httpModels } = require("./http_catalog");
const coreOnly = new Set();
async function copilotModels(vscode) {
  const models = await vscode.lm.selectChatModels({ vendor: "copilot" });
  return models.filter(model => !coreOnly.has(model.id));
}

const names = Object.freeze({
  copilot: "Copilot", codex: "ChatGPT via Codex", antigravity: "Antigravity CLI",
  openai: "OpenAI API", gemini: "Gemini API", ollama: "Ollama (127.0.0.1)"
});
const preference = "precisionpdf.provider";
const keyName = id => preference + "." + id + ".key";
const needsKey = id => id === "openai" || id === "gemini";
const isCli = id => id === "codex" || id === "antigravity";
const validChoice = (id, model, effort) => Object.hasOwn(names, id) &&
  (effort === undefined || (isCli(id) && !!model && validEffort(effort))) &&
  (id === "copilot" || (isCli(id) && model === undefined) || validModel(id, model));
const validModel = (id, model) => typeof model === "string" && !/^(sk-|AIza|AQ\.)/.test(model) &&
  (id === "antigravity" ? /^[a-zA-Z0-9][\w. ()+-]{0,119}$/ :
    id === "ollama" ? /^[a-zA-Z0-9][\w.:/-]{0,119}$/ : /^[a-zA-Z0-9][\w.-]{0,119}$/).test(model);

function restoreChoice(context) {
  const saved = context.globalState.get(preference);
  if (!saved) return { id: "copilot" };
  if (!validChoice(saved.id, saved.model, saved.effort)) {
    throw new Error("Invalid saved PDF provider. Choose a provider again.");
  }
  return saved;
}

async function pickModel(vscode, id, current, key) {
  const cli = isCli(id) && cliProvider(vscode, { id }, names[id]);
  const progress = (title, work) => vscode.window.withProgress({
    location: vscode.ProgressLocation.Notification, title, cancellable: true
  }, (_, token) => work(token));
  const rows = await progress("Checking " + names[id] + " models…", async token => {
    if (cli) await cli.checkLogin(token);
    try {
      const models = await (cli ? cli.models(token) : httpModels(id, key, token));
      if (token.isCancellationRequested) return;
      return [...new Map(models.filter(m => validModel(id, m.model)).map(m => [m.model, m])).values()];
    } catch {
      return token.isCancellationRequested ? undefined : [];
    }
  });
  if (!rows) return;
  const list = rows.map(row => ({
    label: typeof row.label === "string" && row.label.trim() ? row.label : row.model,
    description: [row.label && row.label !== row.model ? row.model : "", current.id === id && current.model === row.model ? "Current" : ""].filter(Boolean).join(" · "),
    model: row.model, row
  }));
  if (cli) list.unshift({ label: "CLI default", description: "Use the CLI's model and effort defaults" });
  list.push({ label: "Enter model manually…", manual: true });
  const picked = await vscode.window.showQuickPick(list, {
    title: "Choose a " + names[id] + " model", matchOnDescription: true,
    placeHolder: !rows.length ? "No model list returned. Check access or enter a model manually." :
      id === "openai" ? "Select a model compatible with the Responses API" : "Search available models"
  });
  if (!picked) return;
  const choice = { id };
  if (picked.manual) {
    const model = await vscode.window.showInputBox({
      title: names[id] + " model ID", value: current.id === id ? current.model || "" : "",
      validateInput: value => validModel(id, value.trim()) ? undefined : "Enter a model ID, without a URL or API key."
    });
    if (!model || !validModel(id, model.trim())) return;
    choice.model = model.trim();
  } else if (picked.model) choice.model = picked.model;
  if (!choice.model || !cli) return choice;

  let levels = picked.row?.efforts;
  if (!levels?.length && id === "antigravity") {
    levels = await progress("Checking thinking effort…", async token => {
      try {
        const supported = await cli.efforts(token, choice.model);
        return token.isCancellationRequested ? undefined : supported;
      } catch { return token.isCancellationRequested ? undefined : []; }
    });
    if (!levels) return;
  }
  if (levels?.length) {
    const defaultLevel = picked.row?.defaultEffort;
    const selected = await vscode.window.showQuickPick([
      { label: "Model default", description: levels.includes(defaultLevel) ? defaultLevel : "" },
      ...levels.map(effort => ({ label: effort, effort, description:
        current.id === id && current.model === choice.model && current.effort === effort ? "Current" : "" }))
    ], { title: "Thinking effort · " + choice.model, placeHolder: "Higher effort can take longer and use more quota" });
    if (!selected) return;
    if (selected.effort) choice.effort = selected.effort;
  } else {
    vscode.window.showInformationMessage("No adjustable effort levels reported. Using the model default.");
  }
  return choice;
}

async function chooseProvider(vscode, context, current) {
  const item = await vscode.window.showQuickPick(Object.entries(names).map(([id, label]) => ({
    id, label, description: id === current.id ? "Current" : "",
    detail: id === "codex" ? "Use codex login with ChatGPT · account limits apply" :
      id === "antigravity" ? "Use agy login · text only · account limits apply" :
      needsKey(id) ? "List models with your API key · separate quota" :
      id === "ollama" ? "Use an installed model on the extension host" : "Uses VS Code model access"
  })), { title: "Choose a provider for this reader and future readers" });
  if (!item) return;
  const { id } = item;
  const choice = { id };
  if (id === "copilot") {
    const models = await copilotModels(vscode);
    const selected = await vscode.window.showQuickPick([
      { label: "Automatic", description: "Choose an available model for each request" },
      ...models.filter(m => m.id).map(m => ({ label: m.name || m.id, description: m.id, model: m.id }))
    ], { title: "Choose a Copilot model" });
    if (!selected) return;
    if (selected.model) choice.model = selected.model;
  } else {
    let key = needsKey(id) ? await context.secrets.get(keyName(id)) : undefined;
    const saveKey = needsKey(id) && !key;
    if (saveKey) {
      key = (await vscode.window.showInputBox({
        title: "Use " + item.label + " key to list models and save it in VS Code SecretStorage", password: true, ignoreFocusOut: true
      }))?.trim();
      if (!key) return;
    }
    try {
      const selected = await pickModel(vscode, id, current, key);
      if (!selected) return;
      Object.assign(choice, selected);
    } catch (error) {
      vscode.window.showErrorMessage(error.message);
      return;
    }
    if (saveKey) await context.secrets.store(keyName(id), key);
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
  const available = await copilotModels(vscode);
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
    try {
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
    } catch (error) {
      if (model.id && /only available to VS Code core/i.test(error.message)) {
        coreOnly.add(model.id);
        throw new Error("VS Code reserves this model for internal use. Choose another model in Study assistant.");
      }
      throw error;
    }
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
function providerFor(vscode, secrets, { id, model, effort } = { id: "copilot" }, fetchImpl = globalThis.fetch) {
  if (!validChoice(id, model, effort)) throw new Error("Invalid PDF provider or model.");
  const choice = { id, model, effort };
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
