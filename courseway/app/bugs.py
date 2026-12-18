"""The ONLY place planted bugs are switched. COURSEWAY_BUGS=EN01,QZ02 | all | unset (clean)."""
import json
import os

HERE = os.path.dirname(os.path.abspath(__file__))
with open(os.path.join(HERE, "..", "spec", "bugs.json")) as f:
    ALL_IDS = [b["id"] for b in json.load(f)]


def active():
    raw = os.environ.get("COURSEWAY_BUGS", "").strip()
    if not raw:
        return []
    if raw.lower() == "all":
        return list(ALL_IDS)
    return [b.strip().upper() for b in raw.split(",") if b.strip().upper() in ALL_IDS]


def on(bug_id):
    return bug_id in active()
