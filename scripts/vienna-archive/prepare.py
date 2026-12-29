"""Fetch only the pinned public data into a fresh temporary directory. No keys."""
import json
import os
from pathlib import Path
import re
import subprocess
import sys

SOURCE = "https://github.com/ataalla24-ux/deal-finder.git"
DAILY = "source-state/vienna-daily.json"
STATE = "source-state/discovery-work/vienna-websites"
CLAIMS = Path(__file__).with_name("claims.json")


def inputs():
    rows = json.loads(CLAIMS.read_bytes())
    ledgers = {row[name] for row in rows for name in ("previous", "claim", "next")}
    archives = [sha for row in rows for sha in [*row["earlier"], row["latest"]]]
    if (len(rows) != 8 or len(set(archives)) != len(archives) or len(archives) != 17
            or ledgers.intersection(archives)
            or not all(re.fullmatch("[a-f0-9]{40}", sha) for sha in [*ledgers, *archives])):
        raise ValueError("Invalid archive plan")
    return {**dict.fromkeys(sorted(ledgers), DAILY), **dict.fromkeys(archives, STATE)}


def stage(root):
    if os.getenv("DISCOVERY_STATE_KEY"):
        raise ValueError("Only public data may be staged")
    os.umask(0o077)
    root.mkdir(mode=0o700)
    repo = root / "public"
    repo.mkdir()
    files = inputs()

    def git(*args, data=None):
        return subprocess.check_output(["git", "-C", str(repo), *args], text=True, input=data,
                                       env={**os.environ, "GIT_TERMINAL_PROMPT": "0"})

    git("init", "--quiet")
    git("remote", "add", "origin", SOURCE)
    git("config", "remote.origin.promisor", "true")
    git("config", "remote.origin.partialclonefilter", "blob:none")
    git("fetch", "--quiet", "--no-tags", "--no-recurse-submodules", "--depth=1",
        "--filter=blob:none", "origin", *files)
    objects = {}
    for sha, path in files.items():
        listing = git("ls-tree", "-r", sha, "--", path).splitlines()
        pattern = re.escape(path) + ("/(?:manifest|[a-f0-9]{64})[.]json" if path == STATE else "")
        if not (1 <= len(listing) <= 10002 and all(
                re.fullmatch("100644 blob [a-f0-9]{40}\\t" + pattern, line) for line in listing)):
            raise ValueError("Unexpected archive tree")
        for line in listing:
            mode, kind, oid, name = line.split()
            objects.setdefault(oid, []).append(root / sha / name)
    # Fetch each unique, verified blob only once. Never check out a historical
    # script, filter, .gitattributes file or symlink. No network during review.
    ids = list(objects)
    for start in range(0, len(ids), 128):
        batch = ids[start:start + 128]
        git("fetch", "--quiet", "--no-tags", "--no-write-fetch-head", "--no-recurse-submodules",
            "--stdin", "origin", data="".join(sha + "\n" for sha in batch))
        for oid in batch:
            target, *copies = objects[oid]
            target.parent.mkdir(parents=True, exist_ok=True)
            size = int(git("cat-file", "-s", oid))
            if not 0 < size <= 8 * 1024**2:
                raise ValueError("Unexpected data size")
            with target.open("xb") as out:
                subprocess.run(["git", "-C", str(repo), "cat-file", "blob", oid], stdout=out, check=True)
            if target.stat().st_size != size:
                raise ValueError("Incomplete checkout")
            for copy in copies:
                copy.parent.mkdir(parents=True, exist_ok=True)
                os.link(target, copy)
    print("Prepared", len(files), "fixed revisions without running archived code.")


if __name__ == "__main__":
    stage(Path(sys.argv[1]).resolve())
