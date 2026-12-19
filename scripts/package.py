#!/usr/bin/env python3
"""Package the SpeechClone extension.

The extension has no build step: this script copies `clone/` to `dist/` and
optionally bakes the TTS models into the package so it works offline.

Usage:
  python3 scripts/package.py                        # plain package
  python3 scripts/package.py --zip                  # + zip archive
  python3 scripts/package.py --bake-models          # Kokoro + Supertonic
  python3 scripts/package.py --bake-models kokoro   # only Kokoro
  python3 scripts/package.py --bake-models supertonic --zip

Notes:
  * Baked packages are fully offline: every file the runtime can request is
    bundled (all Kokoro voices + both ONNX dtypes it selects between, all
    Supertonic graphs + voice styles), and the runtime is patched to never
    fall back to the network. Kokoro alone is ~430 MB, Supertonic ~400 MB.
  * Model licenses still apply to baked copies: Kokoro-82M is Apache-2.0,
    Supertonic-3 is OpenRAIL-M (use restrictions), see README.
"""

import argparse
import json
import re
import shutil
import sys
import time
import urllib.error
import urllib.request
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "clone"

HF = "https://huggingface.co"
KOKORO_REPO = "onnx-community/Kokoro-82M-v1.0-ONNX"
SUPERTONIC_REPO = "Supertone/supertonic-3"


def log(msg):
    print(msg, flush=True)


def download(url, dest, optional=False):
    dest = Path(dest)
    if dest.exists() and dest.stat().st_size > 0:
        log(f"  cached {dest.relative_to(ROOT) if dest.is_relative_to(ROOT) else dest}")
        return True
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_suffix(dest.suffix + ".part")
    try:
        req = urllib.request.Request(url, headers={"User-Agent": "SpeechClone-packager"})
        with urllib.request.urlopen(req, timeout=120) as r:
            total = int(r.headers.get("content-length") or 0)
            got, last = 0, 0.0
            with open(tmp, "wb") as f:
                while True:
                    chunk = r.read(1 << 20)
                    if not chunk:
                        break
                    f.write(chunk)
                    got += len(chunk)
                    now = time.time()
                    if now - last > 2:
                        last = now
                        pct = f" {got * 100 // total}%" if total else ""
                        log(f"  {dest.name}: {got // (1 << 20)} MB{pct}")
        tmp.replace(dest)
        return True
    except urllib.error.HTTPError as e:
        tmp.unlink(missing_ok=True)
        if optional and e.code == 404:
            return False
        raise
    except Exception:
        tmp.unlink(missing_ok=True)
        raise


def hf(repo, path):
    return f"{HF}/{repo}/resolve/main/{path}"


def hf_tree(repo):
    """Every file path in a Hugging Face repo (recursive), from the public API."""
    url = f"{HF}/api/models/{repo}/tree/main?recursive=true"
    req = urllib.request.Request(url, headers={"User-Agent": "SpeechClone-packager"})
    with urllib.request.urlopen(req, timeout=120) as r:
        entries = json.load(r)
    return [e["path"] for e in entries if e.get("type") == "file"]


def patch(path, old, new):
    path = Path(path)
    text = path.read_text()
    if old not in text:
        raise SystemExit(f"patch target not found in {path}:\n{old[:120]}")
    path.write_text(text.replace(old, new, 1))


def kokoro_voice_names(bundle_text):
    # every voice entry is `xx_name: { name: "...", language: "..." }`; the
    # language field distinguishes them from unrelated `name:` objects.
    names = sorted(set(re.findall(r"([a-z]{2}_[a-z0-9]+):\s*\{\s*name:\s*\"[^\"]+\",\s*language:", bundle_text)))
    if not names:
        raise SystemExit("could not find Kokoro voice names in kokoro.bundle.js")
    return names


# ONNX dtypes the runtime can select: q8 on CPU/WASM, fp32 on WebGPU. Other
# quantizations in the repo are never requested (there is no dtype setting).
KOKORO_ONNX = ("onnx/model_quantized.onnx", "onnx/model.onnx")


def bake_kokoro(out):
    log("Baking Kokoro model…")
    bundle = out / "vendor" / "kokoro.bundle.js"
    voices = kokoro_voice_names(bundle.read_text())
    model_dir = out / "vendor" / "kokoro-model" / KOKORO_REPO
    paths = hf_tree(KOKORO_REPO)
    missing_onnx = [p for p in KOKORO_ONNX if p not in paths]
    if missing_onnx:
        raise SystemExit(f"missing from {KOKORO_REPO}: {missing_onnx}")
    # Everything the runtime can request: root config/tokenizer JSON, every
    # voice embedding and both ONNX dtypes (CPU/WASM q8 + WebGPU fp32).
    wanted = [p for p in paths
              if p in KOKORO_ONNX
              or p.startswith("voices/")
              or ("/" not in p and p.endswith(".json"))
              or p.upper().startswith("LICENSE") or p == "NOTICE"]
    for p in wanted:
        download(hf(KOKORO_REPO, p), model_dir / p)
    missing_voices = [v for v in voices if f"voices/{v}.bin" not in paths]
    if missing_voices:
        log(f"  warning: voices not in the model repo: {', '.join(missing_voices)}")
    log(f"  {len([p for p in wanted if p.startswith('voices/')])} voice files, {len(wanted)} files total")

    # transformers.js: point at the baked model tree...
    patch(out / "offscreen" / "offscreen.js",
          'const tf = K.tfEnv;\n    if (tf) { try { tf.useBrowserCache = true; } catch {} }',
          'const tf = K.tfEnv;\n    if (tf) { try { tf.useBrowserCache = true; } catch {} }\n'
          '    if (tf) { try { tf.allowRemoteModels = false; tf.localModelPath = chrome.runtime.getURL("vendor/kokoro-model/"); } catch {} }')
    # ...and redirect any Hugging Face request to the packaged files (some
    # internal loader paths ignore env.allowRemoteModels).
    patch(out / "offscreen" / "offscreen.js",
          'const env = K.env;',
          'const env = K.env;\n'
          '  try {\n'
          '    const origFetch = globalThis.fetch.bind(globalThis);\n'
          '    const localRoot = chrome.runtime.getURL("vendor/kokoro-model/onnx-community/Kokoro-82M-v1.0-ONNX/");\n'
          '    globalThis.fetch = (input, init) => {\n'
          '      const url = typeof input === "string" ? input : (input && input.url) || String(input);\n'
          '      const m = url.match(/^https:\\/\\/huggingface\\.co\\/onnx-community\\/Kokoro-82M-v1\\.0-ONNX\\/resolve\\/main\\/(.+)$/);\n'
          '      return origFetch(m ? localRoot + m[1] : input, init);\n'
          '    };\n'
          '  } catch { /* keep network fetch if the redirect cannot be installed */ }')
    # kokoro-js loads voice embeddings from a hardcoded Hugging Face URL
    patch(bundle,
          'const A3 = `https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main/voices/${e5}.bin`;',
          'const A3 = chrome.runtime.getURL(`vendor/kokoro-model/onnx-community/Kokoro-82M-v1.0-ONNX/voices/${e5}.bin`);')
    # local files cannot be written to CacheStorage; skip that warning path
    patch(bundle,
          'if (t2) try {\n      await t2.put(A3, new Response(n2, { headers: r2.headers }));',
          'if (t2 && !String(A3).startsWith("chrome-extension:")) try {\n      await t2.put(A3, new Response(n2, { headers: r2.headers }));')


def bake_supertonic(out):
    log("Baking Supertonic model…")
    model_dir = out / "vendor" / "supertonic-3"
    paths = hf_tree(SUPERTONIC_REPO)
    # Everything the runtime can request: the four ONNX graphs, tts.json, the
    # unicode indexer and every voice style (plus config/licenses).
    wanted = [p for p in paths
              if p.startswith("onnx/") or p.startswith("voice_styles/")
              or p == "config.json" or p.upper().startswith("LICENSE") or p == "NOTICE"]
    for p in wanted:
        download(hf(SUPERTONIC_REPO, p), model_dir / p)
    log(f"  {len(wanted)} files")
    patch(out / "vendor" / "supertonic.bundle.js",
          'var MODEL_BASE = "https://huggingface.co/Supertone/supertonic-3/resolve/main";',
          'var MODEL_BASE = chrome.runtime.getURL("vendor/supertonic-3/");')


def write_model_notices(out, baked):
    lines = ["Bundled model data and its licenses", ""]
    if "kokoro" in baked:
        lines += [f"Kokoro-82M ({KOKORO_REPO}) - Apache-2.0",
                  f"  https://huggingface.co/{KOKORO_REPO}", ""]
    if "supertonic" in baked:
        lines += [f"Supertonic-3 ({SUPERTONIC_REPO}) - OpenRAIL-M",
                  "  OpenRAIL-M is an open-access license with mandatory use restrictions.",
                  "  Keep this notice and the use restrictions with any redistribution.",
                  f"  https://huggingface.co/{SUPERTONIC_REPO}", ""]
    lines += ["The SpeechClone application code is GPL-3.0-or-later (see LICENSE).",
              "Model data is not covered by that license."]
    (out / "MODELS-LICENSE.txt").write_text("\n".join(lines) + "\n")


def zip_dir(src, dest):
    with zipfile.ZipFile(dest, "w", zipfile.ZIP_DEFLATED) as z:
        for p in sorted(Path(src).rglob("*")):
            if p.is_file():
                z.write(p, p.relative_to(src))
    log(f"Wrote {dest} ({dest.stat().st_size // (1 << 20)} MB)")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--out", default=None, help="output directory (default dist/SpeechClone)")
    ap.add_argument("--bake-models", nargs="?", const="kokoro,supertonic", default=None, metavar="LIST",
                    help="comma list of models to bake: kokoro,supertonic (default both)")
    ap.add_argument("--zip", action="store_true", help="also write a zip archive")
    args = ap.parse_args()

    manifest = json.loads((SRC / "manifest.json").read_text())
    out = Path(args.out) if args.out else ROOT / "dist" / "SpeechClone"
    if out.exists():
        shutil.rmtree(out)
    out.parent.mkdir(parents=True, exist_ok=True)
    shutil.copytree(SRC, out)
    log(f"Copied extension to {out}")

    baked = []
    if args.bake_models:
        wanted = [m.strip() for m in args.bake_models.split(",") if m.strip()]
        unknown = set(wanted) - {"kokoro", "supertonic"}
        if unknown:
            raise SystemExit(f"unknown model(s): {sorted(unknown)}")
        if "kokoro" in wanted:
            bake_kokoro(out); baked.append("kokoro")
        if "supertonic" in wanted:
            bake_supertonic(out); baked.append("supertonic")
        write_model_notices(out, baked)

    name = f"SpeechClone-{manifest.get('version', '0')}" + ("-models" if baked else "")
    if args.zip:
        zip_dir(out, out.parent / f"{name}.zip")
    log(f"Done: {out}" + (f" (baked: {', '.join(baked)})" if baked else ""))


if __name__ == "__main__":
    main()
