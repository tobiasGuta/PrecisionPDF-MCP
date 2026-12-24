#!/usr/bin/env python3
"""On-demand offline speech synthesis. Line-delimited JSON requests, streamed WAV chunks."""
import base64
import io
import json
from pathlib import Path
import re
import sys

MAX_TEXT = 3500
RELATIONS = {
    "<=": "less than or equal to", ">=": "greater than or equal to",
    "≤": "less than or equal to", "≥": "greater than or equal to",
    "<": "less than", ">": "greater than", "≠": "does not equal", "=": "equals",
    "−": "minus", "±": "plus or minus",
}


def spoken_text(text):
    # Expand notation after segmenting so audio spans still count PDF words.
    text = re.sub(r"<=|>=|[<>≤≥≠=−±]", lambda match: f" {RELATIONS[match[0]]} ", text)
    text = re.sub(r"(?<![\w-])-(?=\d|\s)", " minus ", text)
    text = re.sub(r"(?<=\d)\s*[µμ]g\b", " micrograms", text)
    text = re.sub(r"(?<=\d)\s*°C\b", " degrees Celsius", text)
    text = re.sub(r"(?<=\d)\s*%", " percent", text)
    return " ".join(text.split())


def segments(text, limit=230):
    out, part = [], []
    length = 0
    for word in text.split():
        if len(word) > limit:
            raise ValueError("One word is too long to narrate")
        if part and length + len(word) + 1 > limit:
            out.append(" ".join(part))
            part, length = [], 0
        part.append(word)
        length += len(word) + (1 if length else 0)
        if length > 30 and re.search(r"[.!?;:]$", word):
            out.append(" ".join(part))
            part, length = [], 0
    if part:
        out.append(" ".join(part))
    return out


def emit(value):
    print(json.dumps(value, ensure_ascii=True), flush=True)


def load_kokoro():
    cache = Path.home() / ".cache" / "precisionpdf-kokoro"
    model, voices = cache / "kokoro-v1.0.onnx", cache / "voices-v1.0.bin"
    if not model.is_file() or not voices.is_file():
        raise FileNotFoundError("Kokoro models missing from ~/.cache/precisionpdf-kokoro")
    import onnxruntime as ort
    from kokoro_onnx import Kokoro

    opts = ort.SessionOptions()
    opts.intra_op_num_threads = 4
    opts.inter_op_num_threads = 1
    session = ort.InferenceSession(str(model), sess_options=opts,
                                   providers=["CPUExecutionProvider"])
    kokoro = Kokoro.from_session(session, str(voices))
    if "af_heart" not in kokoro.get_voices():
        raise ValueError("Voice af_heart is not installed")
    return kokoro


def process_request(request, get_kokoro, emit_fn=emit):
    if not isinstance(request, dict):
        raise ValueError("Speech request must be a JSON object")
    req_id = request.get("id")
    extra = {"id": req_id} if req_id is not None else {}
    text = request.get("text")
    follow = request.get("follow") is True
    limit = 24_000 if follow else MAX_TEXT
    speed = request.get("speed", 1.0)
    if isinstance(speed, bool) or speed not in (0.8, 1.0, 1.2):
        raise ValueError("Unsupported narration speed")
    if not isinstance(text, str) or not text.strip() or len(text) > limit:
        raise ValueError("Narration exceeds the text limit")
    import soundfile as sf

    kokoro = get_kokoro()
    offset = 0
    for sentence in segments(text, limit=160 if follow else 230):
        samples, rate = kokoro.create(spoken_text(sentence), voice="af_heart",
                                      speed=speed, lang="en-us")
        if len(samples) == 0:
            raise RuntimeError("Kokoro returned no audio")
        wave = io.BytesIO()
        sf.write(wave, samples, rate, format="WAV", subtype="PCM_16")
        count = len(sentence.split())
        emit_fn({"type": "audio", "data": base64.b64encode(wave.getvalue()).decode("ascii"),
                 "start": offset, "end": offset + count - 1, **extra})
        offset += count
    emit_fn({"type": "done", **extra})


def run_worker(stream=sys.stdin, get_kokoro=None, emit_fn=emit):
    cached = None
    loader = load_kokoro if get_kokoro is None else get_kokoro

    def get_cached():
        nonlocal cached
        if cached is None:
            cached = loader()
        return cached

    while True:
        req_id = None
        try:
            line = stream.readline()
            if not line:
                return 0
            if not line.strip():
                continue
            request = json.loads(line)
            if isinstance(request, dict):
                req_id = request.get("id")
            process_request(request, get_cached, emit_fn)
        except Exception as exc:
            error = {"type": "error", "message": str(exc)[:400]}
            if req_id is not None:
                error["id"] = req_id
            emit_fn(error)
            return 1


def main():
    return run_worker()


if __name__ == "__main__":
    raise SystemExit(main())
