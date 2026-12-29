"""Check the exact 2026-12-28 base, stage a standard patch, then optionally install it."""
from pathlib import Path
import argparse
import hashlib
import json
import shutil
import subprocess
import tempfile

HERE = Path(__file__).resolve().parent


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("project", type=Path)
    parser.add_argument("--apply", action="store_true", help="install in the supplied, clean copy")
    args = parser.parse_args()
    root = args.project.resolve(strict=True)
    files = json.loads((HERE / "files.json").read_text())
    for name in files:
        file = root / name
        if not file.is_file() or file.resolve() != file or not file.is_relative_to(root):
            parser.error(f"Missing file or unexpected link: {name}")
    def matches(stage, tag):
        return all(digest(stage / name) == info[tag] for name, info in files.items())
    if matches(root, "after"):
        print("Already applied. No changes.")
        return
    if not matches(root, "before"):
        parser.error("The project differs from the checked 2026-12-28 base. No changes.")
    with tempfile.TemporaryDirectory(prefix="native-stage-") as directory:
        stage = Path(directory)
        for name in files:
            (stage / name).parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(root / name, stage / name)
        subprocess.run(["patch", "-f", "-p1", "-i", str(HERE / "freefinder.patch")],
                       cwd=stage, check=True, stdout=subprocess.DEVNULL)
        if not matches(stage, "after") or not matches(root, "before"):
            parser.error("Staging mismatch or concurrent change. No changes.")
        if not args.apply:
            print("Check passed. No changes.")
            return
        originals = {name: (root / name).read_bytes() for name in files}
        changed = []
        try:
            for name in files:
                if digest(root / name) != files[name]['before']:
                    raise RuntimeError(f"Concurrent change: {name}")
                changed.append(name)
                shutil.copyfile(stage / name, root / name)
            if not matches(root, "after"):
                raise RuntimeError("Final verification failed")
        except BaseException:
            for name in changed:
                (root / name).write_bytes(originals[name])
            raise
        print(f"Installed and verified {len(files)} files.")


if __name__ == "__main__":
    main()
