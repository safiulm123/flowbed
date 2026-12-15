"""The only place that knows which planted bugs are switched on."""
import json, os, pathlib, sys

ALL = [b["id"] for b in json.loads((pathlib.Path(__file__).parent.parent / "spec/bugs.json").read_text())]
_raw = os.environ.get("FLOWBED_BUGS", "").strip()
ACTIVE = set(ALL) if _raw.lower() == "all" else {x.strip().upper() for x in _raw.split(",") if x.strip()}
if ACTIVE - set(ALL):
    print("Unknown bug ids ignored:", ", ".join(sorted(ACTIVE - set(ALL))), file=sys.stderr)
    ACTIVE &= set(ALL)

def bug_on(bug_id):
    return bug_id in ACTIVE
