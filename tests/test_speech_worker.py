"""Check spoken math and warm worker loop without loading the optional Kokoro model."""

import io
import json
from pathlib import Path
from runpy import run_path


def _load_worker():
    return run_path(str(Path(__file__).resolve().parents[1] / "experiments" / "kokoro_speech_worker.py"))


def test_spoken_math_preserves_relations_and_units():
    worker = _load_worker()
    spoken_text = worker["spoken_text"]
    assert spoken_text("If x<y and y > z, as t≥0.") == "If x less than y and y greater than z, as t greater than or equal to 0."
    assert spoken_text("Use -2 °C, 5 µg, and a change of −8%.") == "Use minus 2 degrees Celsius, 5 micrograms, and a change of minus 8 percent."
    assert spoken_text("The 10-20 range and long-term condition.") == "The 10-20 range and long-term condition."


def test_worker_reuses_loaded_model_and_echoes_request_id(monkeypatch):
    import sys
    import types

    fake_sf = types.SimpleNamespace(write=lambda buf, samples, rate, format, subtype: buf.write(b"RIFFdata"))
    monkeypatch.setitem(sys.modules, "soundfile", fake_sf)

    worker = _load_worker()
    loads = 0
    spoken = []

    class FakeKokoro:
        def create(self, text, voice, speed, lang):
            spoken.append((text, voice, speed, lang))
            return [0.0, 0.1], 24000

    def loader():
        nonlocal loads
        loads += 1
        return FakeKokoro()

    stream = io.StringIO(
        json.dumps({"id": 1, "text": "First line."}) + "\n"
        + "\n"
        + json.dumps({"id": 2, "text": "Second line.", "speed": 1.2}) + "\n"
    )
    events = []
    exit_code = worker["run_worker"](stream=stream, get_kokoro=loader, emit_fn=events.append)
    assert exit_code == 0
    assert loads == 1
    assert [s[2] for s in spoken] == [1.0, 1.2]
    assert [e["type"] for e in events] == ["audio", "done", "audio", "done"]
    assert [e["id"] for e in events] == [1, 1, 2, 2]


def test_worker_emits_error_with_id_for_invalid_request():
    worker = _load_worker()
    events = []
    stream = io.StringIO(json.dumps({"id": 7, "text": "Bad speed.", "speed": 2.0}) + "\n")
    assert worker["run_worker"](stream=stream, get_kokoro=lambda: None, emit_fn=events.append) == 1
    assert events == [{"type": "error", "message": "Unsupported narration speed", "id": 7}]
