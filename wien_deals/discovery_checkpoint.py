"""Private, synchronous bridge to the existing encrypted Node store."""
import json
import os
from pathlib import Path
import subprocess


class DiscoveryCheckpoint:
    def __init__(self, source):
        self.child = None
        if os.environ.get("DISCOVERY_STATE_KEY") or os.environ.get("DISCOVERY_STATE_REQUIRED") == "1":
            command = Path(__file__).resolve().parents[1] / "scraper" / "weekly-discovery-work.js"
            self.child = subprocess.Popen(
                ["node", str(command), source],
                stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                text=True, encoding="utf-8",
            )

    def save(self, action, scope, **fields):
        if self.child is None:
            return
        self.child.stdin.write(json.dumps({"action": action, "scope": scope, **fields}) + "\n")
        self.child.stdin.flush()
        if self.child.stdout.readline() != "saved\n":
            raise RuntimeError("Private discovery checkpoint failed")

    def close(self):
        if self.child is not None:
            self.child.stdin.close()
            if self.child.wait(timeout=30):
                raise RuntimeError("Private discovery checkpoint failed")
            self.child.stdout.close()
