import argparse
import contextlib
import importlib.metadata
import json
import re
import sys
from pathlib import Path


class LocalEnricher:
    """Lazy models that remain available for every worker job."""

    def __init__(self) -> None:
        self.ocr_engine = None
        self.whisper_model = None

    def do_ocr(self, path: Path) -> str:
        if self.ocr_engine is None:
            from rapidocr_onnxruntime import RapidOCR

            self.ocr_engine = RapidOCR()
        result, _ = self.ocr_engine(str(path))
        if not result:
            return ""
        lines = [item[1] for item in result if len(item) > 1 and item[1]]
        return "\n".join(lines)

    def do_transcribe(self, path: Path) -> str:
        if self.whisper_model is None:
            from faster_whisper import WhisperModel

            self.whisper_model = WhisperModel("tiny", device="cpu", compute_type="int8")
        segments, _ = self.whisper_model.transcribe(str(path), vad_filter=True)
        return "\n".join(segment.text.strip() for segment in segments if segment.text.strip())


def package_version(package_name: str) -> str | None:
    try:
        return importlib.metadata.version(package_name)
    except importlib.metadata.PackageNotFoundError:
        return None


def tool_metadata(mode: str) -> dict:
    if mode == "ocr":
        return {"tool": "rapidocr-onnxruntime", "tool_version": package_version("rapidocr-onnxruntime"), "model": "RapidOCR"}
    if mode == "transcribe":
        return {"tool": "faster-whisper", "tool_version": package_version("faster-whisper"), "model": "tiny"}
    return {"tool": "local_enrich.py", "tool_version": "1", "model": "extractive-summary"}


def simple_summary(text: str) -> str:
    cleaned = re.sub(r"\s+", " ", text).strip()
    if not cleaned:
        return ""
    sentences = re.split(r"(?<=[.!?])\s+", cleaned)
    bullets = [sentence.strip() for sentence in sentences if sentence.strip()][:5]
    return "\n".join(f"- {bullet}" for bullet in bullets)


def process(enricher: LocalEnricher, mode: str, input_path: Path) -> str:
    if not input_path.is_file():
        raise ValueError("Input file does not exist.")
    if mode == "ocr":
        return enricher.do_ocr(input_path)
    if mode == "transcribe":
        return enricher.do_transcribe(input_path)
    if mode == "summarize":
        return simple_summary(input_path.read_text(encoding="utf-8", errors="ignore"))
    raise ValueError("Unsupported enrichment mode.")


def encode_response(payload: dict, maximum_bytes: int) -> str:
    """Keep a worker response below the main-process protocol limit."""
    text = payload.get("text")
    if not isinstance(text, str):
        return json.dumps(payload, ensure_ascii=False)
    low = 0
    high = len(text)
    best = ""
    while low <= high:
        midpoint = (low + high) // 2
        candidate = {**payload, "text": text[:midpoint]}
        encoded = json.dumps(candidate, ensure_ascii=False)
        if len(encoded.encode("utf-8")) + 1 <= maximum_bytes:
            best = encoded
            low = midpoint + 1
        else:
            high = midpoint - 1
    return best or json.dumps({"id": payload.get("id"), "ok": False, "error": "Worker output limit is too small."})


def emit(protocol_output, payload: dict, maximum_bytes: int = 65536) -> None:
    protocol_output.write(encode_response(payload, maximum_bytes) + "\n")
    protocol_output.flush()


def run_worker() -> None:
    protocol_output = sys.stdout
    enricher = LocalEnricher()
    emit(protocol_output, {"type": "ready"})
    for raw_line in sys.stdin:
        request = None
        try:
            request = json.loads(raw_line)
            if request.get("type") == "shutdown":
                return
            job_id = request.get("id")
            mode = request.get("mode")
            input_path = request.get("input")
            maximum_bytes = min(max(int(request.get("max_output_bytes", 1048576)), 1024), 16 * 1024 * 1024)
            if not isinstance(job_id, str) or not isinstance(mode, str) or not isinstance(input_path, str):
                raise ValueError("Worker request is invalid.")
            # Model libraries may log to stdout; reserve it exclusively for protocol JSON.
            with contextlib.redirect_stdout(sys.stderr):
                output = process(enricher, mode, Path(input_path))
            emit(protocol_output, {"id": job_id, "ok": True, "text": output, **tool_metadata(mode)}, maximum_bytes)
        except Exception as error:
            emit(
                protocol_output,
                {"id": request.get("id") if isinstance(request, dict) else None, "ok": False, "error": str(error)[:500]},
            )


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("mode", choices=["ocr", "transcribe", "summarize"], nargs="?")
    parser.add_argument("input", nargs="?")
    parser.add_argument("--worker", action="store_true")
    args = parser.parse_args()

    if args.worker:
        run_worker()
        return
    if not args.mode or not args.input:
        parser.error("mode and input are required unless --worker is used")

    output = process(LocalEnricher(), args.mode, Path(args.input))
    print(json.dumps({"text": output}))


if __name__ == "__main__":
    main()
