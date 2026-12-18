"""Courseway business rules. Every planted bug is a single `on("XX")` check in this file."""
import datetime
import json

from bugs import on
from db import today

LATE_WINDOW_DAYS = 3
PENALTY_PER_DAY = 10
PASS_MARK = 60
POINTS_PER_QUESTION = 2


class Refused(Exception):
    def __init__(self, code, msg):
        super().__init__(msg)
        self.code = code
        self.msg = msg


def d(s):
    return datetime.date.fromisoformat(s)


# ---------------------------------------------------------------- helpers
def audit(c, actor, action, entity, eid, before=None, after=None):
    c.execute("INSERT INTO audit (actor_id, action, entity, entity_id, before, after, created_on) VALUES (?,?,?,?,?,?,?)",
              (actor["id"], action, entity, eid, json.dumps(before) if before is not None else None,
               json.dumps(after) if after is not None else None, today().isoformat()))


def notify(c, user_id, message):
    c.execute("INSERT INTO notifications (user_id, message, created_on) VALUES (?,?,?)",
              (user_id, message, today().isoformat()))


def get_course(c, cid):
    row = c.execute("SELECT * FROM courses WHERE id=?", (cid,)).fetchone()
    if not row:
        raise Refused(404, "Course not found")
    return row


def get_assignment(c, aid):
    row = c.execute("SELECT * FROM assignments WHERE id=?", (aid,)).fetchone()
    if not row:
        raise Refused(404, "Assignment not found")
    return row


def get_submission(c, sid):
    row = c.execute("SELECT * FROM submissions WHERE id=?", (sid,)).fetchone()
    if not row:
        raise Refused(404, "Submission not found")
    return row


def get_quiz(c, qid):
    row = c.execute("SELECT * FROM quizzes WHERE id=?", (qid,)).fetchone()
    if not row:
        raise Refused(404, "Quiz not found")
    return row


def is_staff(user, course):
    return user["role"] == "admin" or (user["role"] == "instructor" and course["instructor_id"] == user["id"])


def require_staff(user, course):
    if not is_staff(user, course):
        raise Refused(403, "Only the course instructor or an admin can do this")


def enrollment(c, cid, sid):
    """The student's current (non-dropped) enrollment row in the course, if any."""
    return c.execute("SELECT * FROM enrollments WHERE course_id=? AND student_id=? AND status!='Dropped'"
                     " ORDER BY id DESC LIMIT 1", (cid, sid)).fetchone()


def enrolled_count(c, cid):
    return c.execute("SELECT COUNT(*) FROM enrollments WHERE course_id=? AND status='Enrolled'", (cid,)).fetchone()[0]


def waitlist(c, cid):
    return c.execute("SELECT e.*, u.name FROM enrollments e JOIN users u ON u.id=e.student_id"
                     " WHERE course_id=? AND status='Waitlisted' ORDER BY seq", (cid,)).fetchall()


def waitlist_position(c, e):
    for i, row in enumerate(waitlist(c, e["course_id"]), start=1):
        if row["id"] == e["id"]:
            return i
    return None


def can_access_coursework(c, user, course):
    if is_staff(user, course):
        return True
    if user["role"] == "student":
        e = enrollment(c, course["id"], user["id"])
        return bool(e and e["status"] in ("Enrolled", "Completed"))
    return False


def can_view_submission(c, user, sub, course):
    if is_staff(user, course) or sub["student_id"] == user["id"]:
        return True
    if user["role"] == "instructor" and on("AS04"):
        return True
    if user["role"] == "student" and on("X01"):
        return True
    return False


def can_grade(user, course):
    if is_staff(user, course):
        return True
    return user["role"] == "instructor" and on("AS04")


def grade_visible_to_student(assignment):
    return bool(assignment["released"]) or on("GR01")


# ---------------------------------------------------------------- enrollment
def enroll(c, user, cid):
    if user["role"] != "student":
        raise Refused(403, "Only students can enroll in courses")
    co = get_course(c, cid)
    e = enrollment(c, cid, user["id"])
    if e and e["status"] == "Completed":
        raise Refused(422, "You have already completed this course")
    if e:
        raise Refused(422, "You are already enrolled or on the waitlist for this course")
    if co["prereq_id"] and not on("EN03"):
        pre = get_course(c, co["prereq_id"])
        done = c.execute("SELECT 1 FROM enrollments WHERE course_id=? AND student_id=? AND status='Completed'",
                         (pre["id"], user["id"])).fetchone()
        if not done:
            raise Refused(422, "Prerequisite not met: complete %s first" % pre["code"])
    n = enrolled_count(c, cid)
    full = n > co["capacity"] if on("EN01") else n >= co["capacity"]
    status = "Waitlisted" if full else "Enrolled"
    seq = c.execute("SELECT COALESCE(MAX(seq), 0) + 1 FROM enrollments").fetchone()[0]
    cur = c.execute("INSERT INTO enrollments (course_id, student_id, status, seq, joined_on) VALUES (?,?,?,?,?)",
                    (cid, user["id"], status, seq, today().isoformat()))
    audit(c, user, "enroll", "enrollment", cur.lastrowid, None, {"status": status})
    if status == "Enrolled":
        return "Enrolled in %s" % co["code"]
    pos = waitlist_position(c, enrollment(c, cid, user["id"]))
    return "%s is full. You are on the waitlist at position %d" % (co["code"], pos)


def drop(c, user, cid):
    if user["role"] != "student":
        raise Refused(403, "Only students can drop a course")
    co = get_course(c, cid)
    e = enrollment(c, cid, user["id"])
    if not e or e["status"] not in ("Enrolled", "Waitlisted"):
        raise Refused(422, "You are not enrolled in this course")
    if e["status"] == "Waitlisted":
        c.execute("UPDATE enrollments SET status='Dropped' WHERE id=?", (e["id"],))
        audit(c, user, "leave waitlist", "enrollment", e["id"], {"status": "Waitlisted"}, {"status": "Dropped"})
        return "You left the waitlist for %s" % co["code"]
    if today() > d(co["drop_deadline"]):
        raise Refused(422, "The drop deadline for %s (%s) has passed" % (co["code"], co["drop_deadline"]))
    c.execute("UPDATE enrollments SET status='Dropped' WHERE id=?", (e["id"],))
    audit(c, user, "drop", "enrollment", e["id"], {"status": "Enrolled"}, {"status": "Dropped"})
    wl = waitlist(c, cid)
    if wl:
        nxt = wl[-1] if on("EN02") else wl[0]
        c.execute("UPDATE enrollments SET status='Enrolled' WHERE id=?", (nxt["id"],))
        audit(c, user, "promote from waitlist", "enrollment", nxt["id"], {"status": "Waitlisted"}, {"status": "Enrolled"})
        notify(c, nxt["student_id"], "A seat opened in %s: you are now enrolled" % co["code"])
    return "You dropped %s" % co["code"]


# ---------------------------------------------------------------- assignments
def create_assignment(c, user, cid, title, max_points, due_date):
    co = get_course(c, cid)
    require_staff(user, co)
    title = (title or "").strip()
    if not title:
        raise Refused(422, "Title is required")
    try:
        pts = int(max_points)
    except (TypeError, ValueError):
        pts = 0
    if not 1 <= pts <= 100:
        raise Refused(422, "Max points must be a whole number from 1 to 100")
    try:
        d(due_date)
    except (TypeError, ValueError):
        raise Refused(422, "Due date must be a valid date")
    cur = c.execute("INSERT INTO assignments (course_id, title, max_points, due_date, released) VALUES (?,?,?,?,0)",
                    (cid, title, pts, due_date))
    audit(c, user, "create assignment", "assignment", cur.lastrowid, None, {"title": title, "max_points": pts})
    return cur.lastrowid


def submit(c, user, aid, body):
    a = get_assignment(c, aid)
    co = get_course(c, a["course_id"])
    e = enrollment(c, co["id"], user["id"]) if user["role"] == "student" else None
    if not e or e["status"] != "Enrolled":
        raise Refused(403, "Only students enrolled in %s can submit work" % co["code"])
    body = (body or "").strip()
    if not body:
        raise Refused(422, "Submission text is required")
    late = (today() - d(a["due_date"])).days
    if late == 0 and on("AS01"):
        late = 1
    late = max(0, late)
    if late > LATE_WINDOW_DAYS and not on("AS02"):
        closes = d(a["due_date"]) + datetime.timedelta(days=LATE_WINDOW_DAYS)
        raise Refused(422, "The late window for this assignment closed on %s" % closes.isoformat())
    penalty = min(100, late * PENALTY_PER_DAY)
    old = c.execute("SELECT * FROM submissions WHERE assignment_id=? AND student_id=?", (aid, user["id"])).fetchone()
    if old:
        if old["status"] == "Graded" and not on("AS03"):
            raise Refused(422, "This submission has already been graded and can no longer be changed")
        c.execute("UPDATE submissions SET body=?, submitted_on=?, days_late=?, penalty_pct=? WHERE id=?",
                  (body, today().isoformat(), late, penalty, old["id"]))
        sid = old["id"]
        audit(c, user, "resubmit", "submission", sid, {"days_late": old["days_late"]}, {"days_late": late})
    else:
        cur = c.execute("INSERT INTO submissions (assignment_id, student_id, body, submitted_on, days_late, penalty_pct,"
                        " status) VALUES (?,?,?,?,?,?,'Submitted')", (aid, user["id"], body, today().isoformat(), late, penalty))
        sid = cur.lastrowid
        audit(c, user, "submit", "submission", sid, None, {"days_late": late, "penalty_pct": penalty})
    if late:
        return "Submitted %d day%s late: a %d%% penalty will apply" % (late, "" if late == 1 else "s", penalty)
    return "Submitted on time"


def grade(c, user, sid, score, feedback):
    s = get_submission(c, sid)
    a = get_assignment(c, s["assignment_id"])
    co = get_course(c, a["course_id"])
    if not can_grade(user, co):
        raise Refused(403, "Only the instructor of %s or an admin can grade this work" % co["code"])
    try:
        raw = int(str(score).strip())
    except (TypeError, ValueError):
        raw = -1
    if not 0 <= raw <= a["max_points"]:
        raise Refused(422, "Score must be a whole number from 0 to %d" % a["max_points"])
    penalty = 0 if on("AS05") else s["penalty_pct"]
    final = round(raw * (100 - penalty) / 100.0, 1)
    c.execute("UPDATE submissions SET status='Graded', raw_score=?, final_score=?, feedback=?, graded_by=? WHERE id=?",
              (raw, final, (feedback or "").strip(), user["id"], sid))
    audit(c, user, "grade", "submission", sid, {"status": s["status"], "final_score": s["final_score"]},
          {"status": "Graded", "final_score": final})
    if a["released"]:
        notify(c, s["student_id"], "Your grade for %s (%s) is %s/%d" % (a["title"], co["code"], fmt(final), a["max_points"]))
    return "Graded: %s/%d" % (fmt(final), a["max_points"])


def release(c, user, aid):
    a = get_assignment(c, aid)
    co = get_course(c, a["course_id"])
    require_staff(user, co)
    if a["released"]:
        raise Refused(422, "Grades for this assignment are already released")
    c.execute("UPDATE assignments SET released=1 WHERE id=?", (aid,))
    audit(c, user, "release grades", "assignment", aid, {"released": 0}, {"released": 1})
    for s in c.execute("SELECT * FROM submissions WHERE assignment_id=? AND status='Graded'", (aid,)).fetchall():
        notify(c, s["student_id"], "Your grade for %s (%s) is %s/%d" % (a["title"], co["code"], fmt(s["final_score"]), a["max_points"]))
    return "Grades released for %s" % a["title"]


# ---------------------------------------------------------------- quizzes
def quiz_questions(q):
    return json.loads(q["questions"])


def quiz_total(q):
    return POINTS_PER_QUESTION * len(quiz_questions(q))


def take_quiz(c, user, qid, form):
    q = get_quiz(c, qid)
    co = get_course(c, q["course_id"])
    e = enrollment(c, co["id"], user["id"]) if user["role"] == "student" else None
    if not e or e["status"] != "Enrolled":
        raise Refused(403, "Only students enrolled in %s can take this quiz" % co["code"])
    n = c.execute("SELECT COUNT(*) FROM quiz_attempts WHERE quiz_id=? AND student_id=?", (qid, user["id"])).fetchone()[0]
    if n >= q["max_attempts"] and not on("QZ01"):
        raise Refused(422, "You have used all %d attempts for this quiz" % q["max_attempts"])
    qs = quiz_questions(q)
    answers = []
    for i in range(len(qs)):
        v = form.get("q%d" % (i + 1), "")
        if v not in ("A", "B", "C", "D"):
            raise Refused(422, "Answer every question before submitting")
        answers.append(v)
    score = sum(POINTS_PER_QUESTION for qq, a in zip(qs, answers) if "ABCD".index(a) == qq["answer"])
    cur = c.execute("INSERT INTO quiz_attempts (quiz_id, student_id, attempt_no, answers, score, taken_on) VALUES (?,?,?,?,?,?)",
                    (qid, user["id"], n + 1, json.dumps(answers), score, today().isoformat()))
    res = c.execute("SELECT * FROM quiz_results WHERE quiz_id=? AND student_id=?", (qid, user["id"])).fetchone()
    if res:
        kept = score if on("QZ02") else max(res["kept_score"], score)
        c.execute("UPDATE quiz_results SET kept_score=? WHERE id=?", (kept, res["id"]))
    else:
        kept = score
        c.execute("INSERT INTO quiz_results (quiz_id, student_id, kept_score) VALUES (?,?,?)", (qid, user["id"], kept))
    audit(c, user, "quiz attempt", "quiz_attempt", cur.lastrowid, None, {"score": score, "kept_score": kept})
    total = quiz_total(q)
    return "Attempt %d scored %d/%d. Your kept score is %d/%d" % (n + 1, score, total, kept, total)


# ---------------------------------------------------------------- grades
def letter(pct):
    if pct is None:
        return "-"
    for cut, l in ((90, "A"), (80, "B"), (70, "C"), (60, "D")):
        if (pct > cut) if on("GB02") else (pct >= cut):
            return l
    return "F"


def fmt(x):
    if x is None:
        return "-"
    return ("%.1f" % x).rstrip("0").rstrip(".")


def course_grade(c, cid, sid):
    """Released assignments + all quizzes. Missing or ungraded work counts as 0."""
    items = []
    for a in c.execute("SELECT * FROM assignments WHERE course_id=? AND released=1 ORDER BY due_date, id", (cid,)).fetchall():
        s = c.execute("SELECT * FROM submissions WHERE assignment_id=? AND student_id=?", (a["id"], sid)).fetchone()
        earned = s["final_score"] if s and s["status"] == "Graded" else None
        items.append({"kind": "Assignment", "title": a["title"], "earned": earned, "possible": a["max_points"]})
    for q in c.execute("SELECT * FROM quizzes WHERE course_id=? ORDER BY id", (cid,)).fetchall():
        r = c.execute("SELECT kept_score FROM quiz_results WHERE quiz_id=? AND student_id=?", (q["id"], sid)).fetchone()
        items.append({"kind": "Quiz", "title": q["title"], "earned": r["kept_score"] if r else None, "possible": quiz_total(q)})
    earned = sum(i["earned"] or 0 for i in items)
    if on("GB01"):
        possible = sum(i["possible"] for i in items if i["earned"] is not None)
    else:
        possible = sum(i["possible"] for i in items)
    pct = round(100.0 * earned / possible, 1) if possible else None
    return {"items": items, "earned": round(earned, 1), "possible": possible, "pct": pct, "letter": letter(pct)}


def missing_work(c, cid, sid):
    return [a["title"] for a in c.execute(
        "SELECT a.* FROM assignments a WHERE a.course_id=? AND NOT EXISTS (SELECT 1 FROM submissions s WHERE"
        " s.assignment_id=a.id AND s.student_id=? AND s.status='Graded') ORDER BY a.id", (cid, sid)).fetchall()]


def issue_certificate(c, user, cid, sid):
    co = get_course(c, cid)
    require_staff(user, co)
    e = enrollment(c, cid, sid)
    if not e or e["status"] != "Enrolled":
        raise Refused(422, "This student is not currently enrolled in %s" % co["code"])
    g = course_grade(c, cid, sid)
    if g["pct"] is None or g["pct"] < PASS_MARK:
        raise Refused(422, "Course grade %s%% is below the %d%% pass mark" % (fmt(g["pct"]), PASS_MARK))
    if not on("CT01"):
        missing = missing_work(c, cid, sid)
        if missing:
            raise Refused(422, "Not eligible: no graded work for %s" % ", ".join(missing))
    c.execute("UPDATE enrollments SET status='Completed' WHERE id=?", (e["id"],))
    number = "CW-%s-%04d" % (co["code"], sid)
    c.execute("INSERT INTO certificates (course_id, student_id, number, grade_pct, issued_on) VALUES (?,?,?,?,?)",
              (cid, sid, number, g["pct"], today().isoformat()))
    audit(c, user, "issue certificate", "enrollment", e["id"], {"status": "Enrolled"}, {"status": "Completed", "certificate": number})
    notify(c, sid, "Congratulations! You completed %s. Certificate %s" % (co["code"], number))
    return "Certificate %s issued" % number


# ---------------------------------------------------------------- admin
def create_course(c, user, f):
    if user["role"] != "admin":
        raise Refused(403, "Only an admin can create courses")
    code = (f.get("code") or "").strip().upper()
    title = (f.get("title") or "").strip()
    if not code or not title:
        raise Refused(422, "Code and title are required")
    if c.execute("SELECT 1 FROM courses WHERE code=?", (code,)).fetchone():
        raise Refused(422, "Course code %s already exists" % code)
    inst = c.execute("SELECT * FROM users WHERE id=? AND role='instructor'", (f.get("instructor_id") or 0,)).fetchone()
    if not inst:
        raise Refused(422, "Choose an instructor")
    try:
        cap = int(f.get("capacity"))
    except (TypeError, ValueError):
        cap = 0
    if not 1 <= cap <= 500:
        raise Refused(422, "Capacity must be a whole number from 1 to 500")
    prereq = f.get("prereq_id") or None
    if prereq:
        get_course(c, prereq)
    try:
        d(f.get("drop_deadline"))
    except (TypeError, ValueError):
        raise Refused(422, "Drop deadline must be a valid date")
    cur = c.execute("INSERT INTO courses (code, title, description, instructor_id, capacity, prereq_id, drop_deadline)"
                    " VALUES (?,?,?,?,?,?,?)", (code, title, (f.get("description") or "").strip(), inst["id"], cap,
                                                 prereq, f.get("drop_deadline")))
    audit(c, user, "create course", "course", cur.lastrowid, None, {"code": code, "capacity": cap})
    return cur.lastrowid
