"use strict";

const { stripVTControlCharacters } = require("node:util");

const validEffort = value => typeof value === "string" && /^[a-z][a-z0-9_-]{0,30}$/i.test(value);

function effortList(values) {
  if (!Array.isArray(values)) return [];
  const levels = values.map(v => typeof v === "string" ? v : v?.reasoningEffort ?? v?.level ?? v?.id ?? v?.effort);
  return [...new Set(levels.filter(validEffort))];
}

// The app-server uses newline-delimited JSON-RPC. Complete the handshake before requesting pages.
async function codexModels(run) {
  let id = 1;
  const models = [];
  const cursors = new Set();
  const init = { id, method: "initialize", params: { clientInfo: { name: "precisionpdf",
    title: "PrecisionPDF", version: require("./package.json").version } } };
  let finished = false;
  await run(["app-server", "-c", 'model_provider="openai"', "--disable", "hooks", "--disable", "plugins"],
    JSON.stringify(init) + "\n", (line, stdin) => {
      const msg = JSON.parse(line);
      if (msg.id !== id || finished) return;
      if (!msg.result) throw new Error();
      let cursor;
      if (id === 1) {
        stdin.write('{"method":"initialized"}\n');
      } else {
        for (const row of msg.result.data) {
          if (row.hidden || row.isAvailable === false) continue;
          models.push({ model: row.model || row.id, label: row.displayName,
            efforts: effortList(row.supportedReasoningEfforts), defaultEffort: row.defaultReasoningEffort });
        }
        cursor = msg.result.nextCursor;
        if (!cursor) {
          finished = true;
          stdin.end();
          return;
        }
        if (cursors.has(cursor) || cursors.size >= 20) throw new Error();
        cursors.add(cursor);
      }
      stdin.write(JSON.stringify({ id: ++id, method: "model/list", params: { includeHidden: false, limit: 100, cursor } }) + "\n");
    });
  return finished ? models : [];
}

function agyModels(output) {
  const text = stripVTControlCharacters(output).trim();
  if (/^[\[{]/.test(text)) {
    const data = JSON.parse(text);
    const rows = Array.isArray(data) ? data : data.models ?? data.data;
    return rows.filter(row => row && !row.hidden && row.available !== false).map(row =>
      typeof row === "string" ? { model: row } : {
        model: row.id || row.modelId || row.model_id || row.model || row.name || row.displayName || row.display_name,
        label: row.displayName || row.display_name || row.label || row.name,
        efforts: effortList(row.supportedReasoningEfforts ?? row.availableEfforts ?? row.efforts)
      });
  }
  return text.split(/\r?\n/).map(l => l.trim().replace(/^[-*•▶✓]\s*/, ""))
    .filter(l => l && !/^(?:fetching |available models|models:|(?:model )?id\s|model\s+name\s)/i.test(l))
    .map(l => {
      const [first, second] = l.split(/\t+|\s{2,}/);
      return second && / /.test(first) && !/ /.test(second) ?
        { model: second, label: first } : { model: first, label: second };
    });
}

function agyEfforts(output) {
  let data = stripVTControlCharacters(output).trim();
  for (let depth = 0; depth < 4 && data; depth++) {
    if (typeof data === "string") {
      if (/^[\[{]/.test(data)) { data = JSON.parse(data); continue; }
      if (/not adjustable|fixed (?:reasoning|effort)/i.test(data)) return [];
      const line = data.match(/(?:available|supported|options)[^:\n]*:\s*([^\n]+)/i)?.[1];
      const items = line?.replace(/[\[\]"\x27]/g, "").replace(/\s*\(current\)/gi, "")
        .toLowerCase().split(/\s*[,|/]\s*|\s+or\s+/).map(tier => tier.trim().replace(/\.$/, ""));
      return effortList(items);
    }
    if (data.adjustable === false || data.isAdjustable === false) return [];
    const values = Object.entries(data).find(([key,v]) => Array.isArray(v) &&
      /^(?:(?:available|supported)(?:reasoning)?(?:efforts?)?(?:levels?|tiers?|options?)?|efforts|levels|tiers|options)$/i.test(key.replaceAll("_","")));
    if (values) return effortList(values[1]);
    data = data.result ?? data.response ?? data.effort ?? data.data;
  }
  return [];
}

module.exports = { codexModels, agyModels, agyEfforts, validEffort };
