# PrecisionPDF-MCP

A local PDF toolkit with an MCP server for reviewable PDF annotations and an optional VS Code Learning Mode extension for reading, exact document search, and AI-assisted explanations.

> **Development build** · Learning Mode 0.9.3 adds [model selection and CLI thinking effort](vscode-learning/README.md#choose-a-provider), reviewed citation repairs and verification details. Use the [matching branch setup](vscode-learning/README.md#install-in-normal-vs-code-on-fedora-local-vsix). The source checkout also provides a separate [read-only MCP server](#read-only-mcp-for-antigravity-and-codex).

## Features

- Ten MCP tools: `list_pdfs`, `read_pdf_page`, `propose_highlight`, `apply_highlight`, `list_annotations`, `render_pdf_page`, `propose_annotation_update`, `apply_annotation_update`, `propose_annotation_removal`, and `apply_annotation_removal`.
- Match normalized whole words and reject ambiguity. Signs, operators, identifiers and internal punctuation matter. Copy the source spacing around operators. Case, equivalent typography and ordinary trailing commas and periods can normalize.
- Group word positions by PDF text line to create colored highlights.
- Yellow, blue, green, pink and orange with configurable opacity.
- 1-based page numbering; source SHA-256 fingerprint between proposal and application.
- Confine all PDF and image I/O to a single workspace directory (including symlink resolution).
- Refuse accidental original-file overwrite. Only explicitly update `*-annotated.pdf` copies.
- Atomic replacement when saving an annotated working copy, so Okular can reload after each save.
- Optional read-only VS Code reader with a single **Study assistant** panel (**Strict Source**, **PDF First**, and **Socratic** modes), floating selection bar, resizable split view, saved reading position, per-PDF chat and pin history, page review badges, figure and table jumps, local Find and definition lookup, and page OCR.
- Guided explanations for a PDF, section, or page range with source highlights. Understanding checks and saved review questions link back to the original passage.
- Offline Kokoro narration for a page, selection, tutor response, or Guided Reading explanation, with follow-along highlighting when reading the PDF.

## Local VS Code installation

Build the VSIX [from this branch](vscode-learning/README.md#build-from-source), then choose **Extensions: Install from VSIX…** in the VS Code Command Palette. The reader also requires the matching Python backend in a local repository clone. Follow the [installation guide](vscode-learning/README.md#install-in-normal-vs-code-on-fedora-local-vsix) to set it up.

## Fedora install

1. Ensure `uv` and `okular` are available (`sudo dnf install uv okular`).
2. Clone this repo, then from inside it:

```bash
uv sync --extra dev
uv run pytest
```

3. In the PDF workspace `.vscode/mcp.json`, configure:

```json
{
  "servers": {
    "precisionpdf": {
      "type": "stdio",
      "command": "uv",
      "args": ["--directory", "/home/YOU/Development/PrecisionPDF-MCP", "run", "precisionpdf-mcp"],
      "env": {"PRECISIONPDF_ROOT": "${workspaceFolder}"}
    }
  }
}
```

Replace the source directory with your clone location. Open **MCP: List Servers** in VS Code and start `precisionpdf`.


## VS Code Learning Mode: setup and use

The optional extension lives in [vscode-learning/](vscode-learning/) and is separate from the MCP server. **Learning Mode is read-only:** selecting or automatically highlighting passages does **not** add annotations or modify your PDF. The [MCP tools](#mcp-tool-reference) handle persistent highlights.

### Start Learning Mode (development installation)

Use the local VSIX for regular reading. The **Extension Development Host** is available for testing changes to the extension.

1. Install VS Code, Python 3.11+, [uv](https://docs.astral.sh/uv/), and (for tests) Node.js 20+. From the repository root, run `uv sync --extra dev`.
2. Open the extension folder in VS Code, **not** the repository root:

   ```bash
   cd /absolute/path/to/PrecisionPDF-MCP
   code vscode-learning
   ```

3. Review and trust the workspace if prompted, then press **F5** (or **Run → Start Debugging**). A separate **Extension Development Host** window opens.
4. **In that new window**, choose **File → Open Folder** and open the folder containing your PDF files. This PDF folder is the *PDF workspace*, not the extension source folder.
5. Open the Command Palette (**Ctrl+Shift+P**) and run **PrecisionPDF: Open Learning Mode**.
6. Choose a PDF. The reader opens with the PDF on the left and learning tools on the right.

If the extension cannot find the repository, set `precisionpdfLearning.repositoryPath` in VS Code Settings to your clone's absolute path. If it cannot find `uv`, set `precisionpdfLearning.uvPath` to the executable shown by `command -v uv`.

### Study assistant: questions about a page, passage, or figure

The right side of the reader holds one **Study assistant** panel for page chat, passage questions, image regions, multi-PDF comparison, and document-wide Guided Reading. Drag the divider between the PDF and the panel to resize it (double-click resets).

1. Select text on the page to open the floating bar (**Ask**, **Quiz**, **Pin**, **Define**, **Listen**, **Copy**) and attach the passage to the composer. Or pick **Image region** from the scope dropdown (or click the crop button in the composer or **Explain figure / equation** in the toolbar) and drag a box around a figure or equation.
2. Pick a scope: **Page & chat**, **Selection only**, **Pinned passages**, **Compare PDFs**, or **Image region**.
3. Pick an explanation mode: **Strict Source** (PDF evidence only), **PDF First** (default, keeps outside knowledge in a separate section), or **Socratic** (gives a short clue and one guiding question so you can work out the answer).
4. Type a question and press **Enter** or **Ctrl+Enter** (**Shift+Enter** adds a newline). Check the provider and what will be sent. Copilot can also request VS Code authorization.
5. Completed replies include **Read aloud**, **Copy**, **Retry** (reloads the question and scope into the composer), and **Save card** (opens the understanding-check dialog with the Q&A linked to the cited passage).
6. For an **Image region**, use **Redraw** on the chip to adjust the box. Follow-up questions on the same page keep prior visual context while the region stays selected.

Recent chat turns (up to 15) and pins (up to 3) are saved per PDF in VS Code workspace state as long as the file fingerprint matches. Click **New chat** to clear them.

**Copy** places the question and page context on the clipboard for pasting into another chat, such as Codex or Antigravity. It does not connect to those accounts.

### Guided Reading: document-wide questions and highlighted evidence

1. In the **Study assistant** scope dropdown, choose **Whole PDF**, **Current section**, or **Page range**.
2. Type a question, then select a **Method**:
   - **Automatic** treats a short term like `black box` or "Where does it mention 'black box'?" as a local exact-phrase search. Questions such as "Explain why deep learning models are called black boxes" use the selected model.
   - **Exact wording · local** scans all indexed pages for occurrences of the phrase. Click a result to jump to and temporarily highlight the match. The full match count is reported, with at most 150 clickable results.
   - **Explanation · AI** asks, for example, "What are the main ideas of this PDF?" or "Why are neural networks difficult to interpret?"
3. Click **Find** or **Analyze**.
4. For AI-guided analysis, inspect the estimated number of model requests and approve before the extension sends extracted PDF text.
5. Read the **Answer from reviewed direct evidence** and step through its passages with **Previous**, **Next**, or **Play / Pause** (12 seconds per step). Click an evidence item to jump to its page.
6. Optional contextual examples stay separate from direct answers. After exact search, **Explore related ideas with AI** runs a separate, non-exhaustive AI-assisted tour.

**Exact wording search and AI interpretation are different:** exact search does not catch paraphrases, and the guided tour is not a full list of relevant ideas. The reader checks document fingerprints, page positions, and exact source text before showing guided highlights, but those checks do **not** prove an AI explanation is correct.

### Provider access, privacy, and limitations

- **Local exact search:** no AI request or additional API key.
- **AI tutoring and guided explanations** use your [chosen provider](vscode-learning/README.md#choose-a-provider). Click **Copilot ▾** beside **Study assistant** to select Copilot, ChatGPT via Codex, Antigravity CLI, OpenAI API, Gemini API or Ollama. Provider limits and charges apply. The OpenAI API uses separate billing from ChatGPT. Use **Copy** for manual ChatGPT handoff.
- The Python PDF-rendering bridge makes no outbound network requests. **PDF text sent to a provider can leave your machine.** Study assistant turns, Guided Reading, and AI study actions ask before sending source text. See [source grounding and comparison](vscode-learning/README.md#source-grounding-and-comparing-passages).
- Use **OCR this page** for pages without selectable text. OCR requires local Tesseract language data. Password-protected PDFs are unsupported, and complex layouts can affect reading order.
- Guided analysis can use the whole PDF, an outline section, or a page range. Each run has limits of 60 pages, 350,000 indexed characters, 1,600 excerpts, and 30 analysis batches, plus synthesis and relevance-review requests. Oversized documents are rejected rather than summarized as though fully analyzed.
- Neither mode changes the original PDF. To **save** a highlight or change an existing one, use the separate MCP annotation tools.

See the [reader guide](vscode-learning/README.md#reading-a-pdf), [figure and table navigation](vscode-learning/README.md#jump-to-a-figure-or-table), [study and review guide](vscode-learning/README.md#practice-while-reading), and [offline audio setup](experiments/KOKORO_VOICE_PROBE.md).

### Test Learning Mode

From the repository root:

```bash
npm --prefix vscode-learning test
uv run pytest -q
```

The JavaScript suite uses Node's built-in test runner and needs no `npm install` for this repository. Automated tests do not replace testing the webview and live model integrations in the Extension Development Host.

## Read-only MCP for Antigravity and Codex

Use this optional server for reading without write tools. It exposes only `list_pdfs`, `read_pdf_page` and `search_pdf`. Run `uv sync` in the matching clone first. Replace both paths in the example for your client. Limit the PDF folder to documents you intend to share with that client. The client controls approvals and model access. Its answers do not receive the VS Code reader’s automatic evidence review.

### Antigravity

Merge this entry into the existing `mcpServers` map in your [MCP configuration](https://antigravity.google/docs/mcp/).

```json
{
  "mcpServers": {
    "precisionpdf-reader": {
      "command": "uv",
      "args": ["--directory", "/absolute/path/PrecisionPDF-MCP", "run", "--offline", "--no-sync", "python", "-m", "precisionpdf_mcp.reader_server"],
      "env": {"PRECISIONPDF_ROOT": "/absolute/path/PDFs"}
    }
  }
}
```

### Codex

Add this entry to `~/.codex/config.toml`.

```toml
[mcp_servers.precisionpdf-reader]
command = "uv"
args = ["--directory", "/absolute/path/PrecisionPDF-MCP", "run", "--offline", "--no-sync", "python", "-m", "precisionpdf_mcp.reader_server"]
env = { PRECISIONPDF_ROOT = "/absolute/path/PDFs" }
```

Ask the client to find a phrase in one PDF, read the matching page, and answer with a page number and short exact quotation. Check that the fingerprint is unchanged between search and reading. Search takes `file`, `phrase` (1–40 words, up to 500 characters), and optional `limit` (1–25 results). It reports total matches, skipped pages and truncation. It searches selectable words within each page using the reader’s block order. Complex layouts can differ from the annotation engine’s visual order. Scanned pages may need OCR in Learning Mode.

## MCP tool reference

The server uses stdio. Set `PRECISIONPDF_ROOT` to the folder containing your PDFs. Use paths within that directory and count PDF pages and repeated occurrences from 1. Pass the `fingerprint` from a proposal as `expected_fingerprint` when applying it.

| Tool | Inputs and result |
| --- | --- |
| `list_pdfs` | Lists up to 200 PDFs in the workspace. |
| `read_pdf_page` | Takes `file` and optional `page` (default 1). Returns selectable text and the document fingerprint. |
| `propose_highlight` | Takes `file`, `page`, `exact_quote`, and optional `occurrence`. Returns matched words, highlight coordinates, and the fingerprint. Supply the occurrence if the quote repeats. |
| `apply_highlight` | Takes `file`, `output_file`, `page`, `exact_quote`, and `expected_fingerprint`. Optional inputs are `color` (yellow by default), `opacity` (0.35 by default), `occurrence`, and `overwrite_annotated_copy`. Saves a new copy or explicitly updates the same annotated copy. |
| `list_annotations` | Takes `file` and optional `page`. Returns existing annotations with their page numbers and object references (`xref`). |
| `render_pdf_page` | Takes `file` and optional `page` (default 1). Saves a PNG preview beside the PDF and returns its path and dimensions. |
| `propose_annotation_update` | Takes `file`, `page`, `xref`, `color`, and optional `opacity`. Previews an edit to an existing highlight. |
| `apply_annotation_update` | Takes the update inputs plus `expected_fingerprint`. Updates the highlight on the annotated copy. |
| `propose_annotation_removal` | Takes `file`, `page`, and `xref`. Identifies the highlight to remove and returns the fingerprint. |
| `apply_annotation_removal` | Takes the removal inputs plus `expected_fingerprint`. Removes the specified highlight from the annotated copy. |

## Suggested MCP annotation workflow

1. Ask the AI to call `read_pdf_page` to inspect a particular page.
2. Ask it to call `propose_highlight` with a passage from the page. Inspect the returned matched text, page and rectangles.
3. Approve and call `apply_highlight` using the exact returned `fingerprint`. Use an output filename such as `lesson-annotated.pdf`.
4. Open the output in Okular and review it. Use `render_pdf_page` to capture a PNG.
5. For the next highlight, propose against the **annotated copy** and apply with `file=output_file=lesson-annotated.pdf`, `overwrite_annotated_copy=true`. Keep the original separate.

**Important:** Proposal/apply separation and client-side manual tool permissions help user review but are *not* a cryptographic human-approval gate. AI clients may call permitted tools automatically; choose **Manual permissions** if you want to inspect each edit before it is allowed.

## MCP annotation scope and limitations

- The MCP annotation server does not provide OCR for scanned PDFs or independently decide which text is important. Learning Mode's experimental AI evidence selection is a separate feature.
- Word-level matching, unusual layouts, and rotated text require care; validate highlights on complex PDFs.
- No network calls made by the server. The AI host/provider may still send document text to its model; consider your privacy needs.
- Verify each visual highlight in Okular before trusting it. PDFs with complex layout need further tests.
- Annotation counts may include annotations that already existed in the source PDF.
- Changes to `*-annotated.pdf` are atomic file replacements, not PDF-incremental saves. Keep backups as appropriate.

## Edit or remove an existing highlight

Use `list_annotations(file, page)` on an existing `*-annotated.pdf` document to inspect page, `xref`, color, opacity, and stored annotation content. Identify the exact target before editing.

- To **recolor**: call `propose_annotation_update(file, page, xref, color, opacity?)`, review the current annotation and proposed values, then (only after user permission) pass the returned `fingerprint` to `apply_annotation_update(file, page, xref, expected_fingerprint, color, opacity?)`. Omit opacity to preserve the original.
- To **remove**: call `propose_annotation_removal(file, page, xref)`, review the target, then (only after user permission) call `apply_annotation_removal(file, page, xref, expected_fingerprint)`.
- Proposals never change the PDF. Each application edits exactly one identified highlight in the existing annotated copy; it does **not** delete the file or rebuild highlights from scratch. It saves to a temporary PDF, verifies other annotations are unchanged, then atomically replaces that working copy.
- Editing is limited to `*-annotated.pdf` files inside `PRECISIONPDF_ROOT`. Original PDFs, invalid colors, wrong-page or non-highlight xrefs, and stale SHA-256 fingerprints are rejected. Other annotations and their object references are checked after saving.
- A successful edit changes the PDF fingerprint; run a new proposal before the next edit. Keep backups for important documents, and visually verify changes in Okular.

**Client safety:** MCP tool permission prompts remain the approval mechanism. The server checks the fingerprint and target but cannot independently authenticate a human's approval. Do not grant automatic write permission if you want to review each change. Do not use `rm` or a shell-based rebuild as a workaround for an unsupported edit.

## License

MIT.
