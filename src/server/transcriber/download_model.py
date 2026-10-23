"""One-time download of a faster-whisper model into the project's models folder."""

import argparse
import sys


def main() -> None:
    parser = argparse.ArgumentParser(description="Download a faster-whisper model.")
    parser.add_argument("--model", required=True)
    parser.add_argument("--output-dir", required=True)
    args = parser.parse_args()
    from faster_whisper import download_model

    path = download_model(args.model, output_dir=args.output_dir)
    sys.stdout.write(f"{path}\n")


if __name__ == "__main__":
    main()
