"""Apply the native review changes to the separate app project, after a dry run."""
from argparse import ArgumentParser
from pathlib import Path
import re
from subprocess import run

def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("project", type=Path, help="directory containing FreeFinderWien and FreeFinderWien-Android")
    parser.add_argument("--apply", action="store_true", help="write changes after checking them")
    args = parser.parse_args()
    root = args.project.resolve(strict=True)
    patch = Path(__file__).with_name("freefinder.patch").read_bytes()
    # The old test imported Sharp from a machine-specific absolute path.
    # Substitute only its original import, in memory, without publishing it.
    test_file = root / "scripts/test-artwork-library-assets.mjs"
    original = test_file.read_bytes()
    matches = re.findall(rb"^import sharp from '(?:sharp|/[^'\r\n]+/sharp/dist/index.cjs)';$", original, re.MULTILINE)
    if len(matches) != 1 or patch.count(b"-import sharp from 'sharp';") != 1:
        parser.error("Expected the original artwork test. Check whether this update is already installed.")
    patch = patch.replace(b"-import sharp from 'sharp';", b"-" + matches[0])
    opts = ["git", "apply", "--whitespace=error"]
    run([*opts, "--check", "-"], cwd=root, input=patch, check=True)
    if args.apply:
        run([*opts, "-"], cwd=root, input=patch, check=True)
    print("Applied" if args.apply else "Check passed, no changes written")

if __name__ == "__main__":
    main()
