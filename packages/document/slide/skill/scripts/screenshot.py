#!/usr/bin/env python3
"""Capture a web page screenshot with a headless Chrome that stays quiet.

Chrome launched against a throwaway user-data directory still asks macOS for the
"Chrome Safe Storage" Keychain item, which puts a modal dialog in front of whoever is
using the machine and stalls the capture until it is dismissed. Every launch here goes
through `_runtime_utils.launch_chromium`, which passes the switches that avoid it.

Examples:
    python3 scripts/screenshot.py --url https://example.com --out assets/brand/homepage.png
    python3 scripts/screenshot.py --url https://example.com --out shot.png --full-page --wait-ms 2500
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import _runtime_utils as ru  # noqa: E402


def capture_with_playwright(url: str, out: Path, width: int, height: int, wait_ms: int, full_page: bool) -> bool:
    """Render the page through Playwright and save a PNG.

    Args:
        url: page to open.
        out: PNG path to write.
        width: viewport width in CSS pixels.
        height: viewport height in CSS pixels.
        wait_ms: settle time after load before the capture.
        full_page: capture the whole scrollable page instead of the viewport.

    Returns:
        True when the file was written.
    """
    try:
        from playwright.sync_api import sync_playwright
    except Exception:
        return False
    try:
        with sync_playwright() as playwright:
            browser = ru.launch_chromium(playwright, headless=True)
            page = browser.new_page(viewport={"width": width, "height": height})
            page.goto(url, wait_until="load", timeout=45_000)
            if wait_ms > 0:
                page.wait_for_timeout(wait_ms)
            out.parent.mkdir(parents=True, exist_ok=True)
            page.screenshot(path=str(out), full_page=full_page)
            browser.close()
        return True
    except Exception as exc:  # noqa: BLE001 - fall back to the CLI path below
        print(f"screenshot: playwright path failed: {exc}", file=sys.stderr)
        return False


def capture_with_cli(url: str, out: Path, width: int, height: int, wait_ms: int) -> bool:
    """Render the page with Chrome's own headless screenshot switch.

    Args:
        url: page to open.
        out: PNG path to write.
        width: window width in CSS pixels.
        height: window height in CSS pixels.
        wait_ms: virtual time budget in milliseconds.

    Returns:
        True when the file was written.
    """
    chrome = ru.find_browser()
    if not chrome:
        return False
    out.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="slide-shot-") as profile:
        command = [
            chrome,
            "--headless=new",
            f"--user-data-dir={profile}",
            f"--window-size={width},{height}",
            f"--virtual-time-budget={max(wait_ms, 1000)}",
            "--hide-scrollbars",
            *ru.quiet_chromium_args(),
            f"--screenshot={out}",
            url,
        ]
        result = subprocess.run(command, capture_output=True, text=True, timeout=120)
    if result.returncode != 0:
        print(f"screenshot: chrome cli failed: {result.stderr[-400:]}", file=sys.stderr)
        return False
    return out.exists()


def main() -> int:
    """Run the capture and report the written file as JSON.

    Returns:
        Process exit code.
    """
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--url", required=True, help="page to open")
    parser.add_argument("--out", required=True, help="PNG path to write")
    parser.add_argument("--width", type=int, default=1440, help="viewport width (default 1440)")
    parser.add_argument("--height", type=int, default=900, help="viewport height (default 900)")
    parser.add_argument("--wait-ms", type=int, default=1500, help="settle time before capture (default 1500)")
    parser.add_argument("--full-page", action="store_true", help="capture the whole page, not the viewport")
    args = parser.parse_args()

    out = Path(args.out).expanduser().resolve()
    ok = capture_with_playwright(args.url, out, args.width, args.height, args.wait_ms, args.full_page)
    if not ok:
        ok = capture_with_cli(args.url, out, args.width, args.height, args.wait_ms)
    if not ok:
        print(json.dumps({"ok": False, "url": args.url, "error": "no usable Chrome/Chromium for capture"}, ensure_ascii=False))
        return 1
    size = out.stat().st_size if out.exists() else 0
    print(json.dumps({"ok": True, "url": args.url, "out": str(out), "bytes": size}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
