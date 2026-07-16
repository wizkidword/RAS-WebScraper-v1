import argparse
import json
import re
from pathlib import Path


def do_ocr(path: Path) -> str:
    from rapidocr_onnxruntime import RapidOCR

    engine = RapidOCR()
    result, _ = engine(str(path))
    if not result:
        return ""
    lines = [item[1] for item in result if len(item) > 1 and item[1]]
    return "\n".join(lines)


def do_transcribe(path: Path) -> str:
    from faster_whisper import WhisperModel

    model = WhisperModel("tiny", device="cpu", compute_type="int8")
    segments, _ = model.transcribe(str(path), vad_filter=True)
    return "\n".join(segment.text.strip() for segment in segments if segment.text.strip())


def simple_summary(text: str) -> str:
    cleaned = re.sub(r"\s+", " ", text).strip()
    if not cleaned:
        return ""
    sentences = re.split(r"(?<=[.!?])\s+", cleaned)
    bullets = [sentence.strip() for sentence in sentences if sentence.strip()][:5]
    return "\n".join(f"- {bullet}" for bullet in bullets)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("mode", choices=["ocr", "transcribe", "summarize"])
    parser.add_argument("input")
    args = parser.parse_args()

    input_path = Path(args.input)

    if args.mode == "ocr":
        output = do_ocr(input_path)
    elif args.mode == "transcribe":
        output = do_transcribe(input_path)
    else:
        output = simple_summary(input_path.read_text(encoding="utf-8", errors="ignore"))

    print(json.dumps({"text": output}))


if __name__ == "__main__":
    main()
