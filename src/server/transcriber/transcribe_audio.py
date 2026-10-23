"""Local speech-to-text worker for introduction videos.

Runs offline with faster-whisper on the CPU. Prints exactly one JSON line to
stdout. On failure it prints only ERROR_KIND=<kind> to stderr, never any
transcript text, because the Node server may read stderr for diagnostics.
"""

import argparse
import json
import sys
import time

EXIT_FAILED = 1
EXIT_MODEL_MISSING = 2
EXIT_DEPENDENCY_MISSING = 3
EXIT_AUDIO_UNREADABLE = 4


def fail(kind: str, code: int) -> None:
    sys.stderr.write(f"ERROR_KIND={kind}\n")
    sys.stderr.flush()
    sys.exit(code)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Transcribe a 16 kHz WAV file locally.")
    parser.add_argument("--model-dir", required=True)
    parser.add_argument("--audio")
    parser.add_argument("--language", default="en")
    parser.add_argument("--beam-size", type=int, default=5)
    parser.add_argument("--threads", type=int, default=0)
    parser.add_argument("--self-test", action="store_true")
    return parser.parse_args()


def load_model(model_dir: str, threads: int):
    try:
        from faster_whisper import WhisperModel
    except ImportError:
        fail("dependency_missing", EXIT_DEPENDENCY_MISSING)
    try:
        return WhisperModel(model_dir, device="cpu", compute_type="int8",
                            cpu_threads=threads, local_files_only=True)
    except (OSError, ValueError, RuntimeError):
        fail("model_missing", EXIT_MODEL_MISSING)
    return None


def transcribe(model, args: argparse.Namespace) -> dict:
    started = time.monotonic()
    try:
        segments, info = model.transcribe(
            args.audio,
            language=args.language,
            beam_size=args.beam_size,
            vad_filter=True,
            condition_on_previous_text=False,
        )
        texts = [segment.text.strip() for segment in segments]
    except (OSError, ValueError):
        # PyAV decode failures surface as OSError/ValueError subclasses.
        fail("audio_unreadable", EXIT_AUDIO_UNREADABLE)
    speech_seconds = info.duration_after_vad if info.duration_after_vad is not None else info.duration
    return {
        "text": " ".join(text for text in texts if text),
        "segmentCount": len(texts),
        "audioSeconds": round(float(info.duration), 2),
        "speechSeconds": round(float(speech_seconds), 2),
        "elapsedSeconds": round(time.monotonic() - started, 2),
    }


def main() -> None:
    args = parse_args()
    loaded_at = time.monotonic()
    model = load_model(args.model_dir, args.threads)
    load_seconds = round(time.monotonic() - loaded_at, 2)
    if args.self_test:
        print(json.dumps({"ok": True, "loadSeconds": load_seconds}, ensure_ascii=True))
        return
    if not args.audio:
        fail("audio_unreadable", EXIT_AUDIO_UNREADABLE)
    result = transcribe(model, args)
    result["loadSeconds"] = load_seconds
    print(json.dumps(result, ensure_ascii=True))


if __name__ == "__main__":
    try:
        main()
    except SystemExit:
        raise
    except Exception:  # noqa: BLE001 - report only the kind, never the message
        fail("failed", EXIT_FAILED)
