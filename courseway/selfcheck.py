"""Self-check: for every bug, run its trigger in clean mode (rule holds) and with only that bug on (symptom shows).
Then crawl every page as every role with all bugs on (no 5xx). Uses a throwaway database.
Run: .venv/bin/python selfcheck.py"""
import json
import os
import re
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "app"))
os.environ["COURSEWAY_DB"] = os.path.join(tempfile.mkdtemp(), "selfcheck.db")
os.environ.pop("COURSEWAY_NOW", None)

import db  # noqa: E402
from app import app  # noqa: E402

PW = db.PASSWORD


def client(user):
    c = app.test_client()
    r = c.post("/login", data={"username": user, "password": PW})
    assert r.status_code == 302, "login failed for " + user
    return c


def truth():
    return app.test_client().get("/__truth/state?token=courseway-truth").get_json()


def row(table, **kw):
    for r in truth()[table]:
        if all(r[k] == v for k, v in kw.items()):
            return r
    return None


def text(resp):
    return re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", resp.get_data(as_text=True)))


# Each scenario returns an observation; CLEAN and BUG give the value expected in each mode.
def en01():
    r = client("tom").post("/courses/2/enroll")
    return row("enrollments", course_id=2, student_id=10)["status"]


def en02():
    client("sol").post("/courses/2/drop")
    return (row("enrollments", course_id=2, student_id=7)["status"], row("enrollments", course_id=2, student_id=8)["status"])


def en03():
    r = client("suki").post("/courses/2/enroll")
    e = row("enrollments", course_id=2, student_id=9)
    return (r.status_code, e["status"] if e else None)


def as01():
    client("sol").post("/assignments/5/submit", data={"body": "Labelled form fields."})
    s = row("submissions", assignment_id=5, student_id=6)
    return (s["days_late"], s["penalty_pct"])


def as02():
    r = client("sol").post("/assignments/6/submit", data={"body": "srcset demo"})
    return (r.status_code, row("submissions", assignment_id=6, student_id=6) is not None)


def as03():
    r = client("sam").post("/assignments/4/submit", data={"body": "Replaced text"})
    s = row("submissions", assignment_id=4, student_id=4)
    return (r.status_code, s["body"] == "Replaced text", s["status"])


def as04():
    c = client("iris")
    v = c.get("/submissions/5").status_code
    r = c.post("/submissions/5/grade", data={"score": "15", "feedback": "x"})
    return (v, r.status_code, row("submissions", id=5)["status"])


def as05():
    client("sol").post("/assignments/4/submit", data={"body": "Grid layout"})
    s = row("submissions", assignment_id=4, student_id=6)
    client("iris").post("/submissions/%d/grade" % s["id"], data={"score": "25", "feedback": ""})
    return row("submissions", id=s["id"])["final_score"]


def quiz_post(c, answers):
    return c.post("/quizzes/1", data={"q%d" % (i + 1): a for i, a in enumerate(answers)})


def qz01():
    r = quiz_post(client("sara"), "ABCDA")
    n = len([a for a in truth()["quiz_attempts"] if a["quiz_id"] == 1 and a["student_id"] == 5])
    return (r.status_code, n)


def qz02():
    quiz_post(client("sam"), "DDDDD")
    return row("quiz_results", quiz_id=1, student_id=4)["kept_score"]


def gb01():
    t = text(client("sam").get("/grades"))
    m = re.search(r"WEB110 Web Design Basics Course grade: ([\d.]+)%", t)
    return m.group(1)


def gb02():
    t = text(client("sara").get("/grades"))
    m = re.search(r"WEB110 Web Design Basics Course grade: ([\d.]+)% (\w)", t)
    return (m.group(1), m.group(2))


def gr01():
    t = text(client("sam").get("/assignments/4"))
    return "27 / 30" in t, "Grade pending release" in t


def ct01():
    r = client("ivan").post("/courses/2/certificates/5")
    return (r.status_code, row("enrollments", course_id=2, student_id=5)["status"], row("certificates", course_id=2, student_id=5) is not None)


def x01():
    r = client("sol").get("/submissions/6")
    return (r.status_code, "Missing lang attribute" in r.get_data(as_text=True))


CASES = {
    "EN01": (en01, "Waitlisted", "Enrolled"),
    "EN02": (en02, ("Enrolled", "Waitlisted"), ("Waitlisted", "Enrolled")),
    "EN03": (en03, (422, None), (302, "Waitlisted")),
    "AS01": (as01, (0, 0), (1, 10)),
    "AS02": (as02, (422, False), (302, True)),
    "AS03": (as03, (422, False, "Graded"), (302, True, "Graded")),
    "AS04": (as04, (403, 403, "Submitted"), (200, 302, "Graded")),
    "AS05": (as05, 20.0, 25.0),
    "QZ01": (qz01, (422, 2), (302, 3)),
    "QZ02": (qz02, 8, 2),
    "GB01": (gb01, "65", "86.7"),
    "GB02": (gb02, ("90", "A"), ("90", "B")),
    "GR01": (gr01, (False, True), (True, False)),
    "CT01": (ct01, (422, "Enrolled", False), (302, "Completed", True)),
    "X01": (x01, (403, False), (200, True)),
}


def run(bugs, fn):
    os.environ["COURSEWAY_BUGS"] = bugs
    db.reset()
    return fn()


def crawl():
    """Every reachable GET page, every role, all bugs on: nothing may 5xx."""
    os.environ["COURSEWAY_BUGS"] = "all"
    db.reset()
    pages = ["/", "/courses", "/grades", "/certificates", "/notifications", "/audit", "/courses/new"]
    pages += ["/courses/%d" % i for i in range(1, 5)] + ["/courses/%d/gradebook" % i for i in range(1, 5)]
    pages += ["/courses/%d/assignments/new" % i for i in range(1, 5)]
    pages += ["/assignments/%d" % i for i in range(1, 8)] + ["/submissions/%d" % i for i in range(1, 13)]
    pages += ["/quizzes/1", "/quizzes/2", "/submissions/999", "/courses/999"]
    bad = []
    for u in ("ada", "ivan", "iris", "sam", "sara", "sol", "sky", "sid", "suki", "tom"):
        c = client(u)
        for p in pages:
            code = c.get(p).status_code
            if code >= 500:
                bad.append((u, p, code))
    return bad


def main():
    ids = [b["id"] for b in json.load(open(os.path.join(HERE, "spec", "bugs.json")))]
    assert sorted(ids) == sorted(CASES), "bugs.json and selfcheck disagree"
    fails = 0
    print("%-5s %-34s %-34s %s" % ("bug", "clean", "bug on", "result"))
    for bid in ids:
        fn, clean_exp, bug_exp = CASES[bid]
        clean = run("", fn)
        buggy = run(bid, fn)
        others = run(",".join(i for i in ids if i != bid), fn)  # every OTHER bug on: this rule must still hold
        ok = clean == clean_exp and buggy == bug_exp and others == clean_exp
        fails += not ok
        print("%-5s %-34s %-34s %s" % (bid, clean, buggy, "PASS" if ok else "FAIL (others-on: %s)" % (others,)))
    bad = crawl()
    print("all-bugs crawl:", "PASS (no 5xx)" if not bad else "FAIL %s" % bad)
    fails += bool(bad)
    print("\n%s" % ("ALL PASS" if not fails else "%d FAILURE(S)" % fails))
    sys.exit(1 if fails else 0)


if __name__ == "__main__":
    main()
