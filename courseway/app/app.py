"""Courseway: an online learning portal used as a QA test bed. Bugs are switched in bugs.py only."""
import functools
import json
import os

from flask import Flask, abort, flash, g, jsonify, redirect, render_template, request, session, url_for
from werkzeug.security import check_password_hash

import bugs
import db
import logic
from logic import Refused, fmt

app = Flask(__name__)
app.secret_key = os.environ.get("COURSEWAY_SECRET", "courseway-dev-secret")
TRUTH_TOKEN = os.environ.get("COURSEWAY_TRUTH_TOKEN", "courseway-truth")
app.jinja_env.globals.update(fmt=fmt, letter=logic.letter)


def conn():
    if "db" not in g:
        g.db = db.connect()
    return g.db


@app.teardown_appcontext
def close(_exc):
    c = g.pop("db", None)
    if c is not None:
        c.close()


@app.before_request
def load_user():
    g.user = None
    uid = session.get("uid")
    if uid:
        g.user = conn().execute("SELECT id, username, name, role FROM users WHERE id=?", (uid,)).fetchone()


@app.context_processor
def inject():
    unread = 0
    if g.get("user"):
        unread = conn().execute("SELECT COUNT(*) FROM notifications WHERE user_id=?", (g.user["id"],)).fetchone()[0]
    return {"me": g.get("user"), "today": db.today().isoformat(), "notif_count": unread}


def login_required(fn):
    @functools.wraps(fn)
    def wrapper(*a, **kw):
        if not g.user:
            return redirect(url_for("login", next=request.path))
        return fn(*a, **kw)
    return wrapper


@app.errorhandler(Refused)
def refused(e):
    c = g.pop("db", None)
    if c is not None:
        c.rollback()
        c.close()
    titles = {403: "Not allowed", 404: "Not found", 422: "Action refused"}
    return render_template("error.html", title=titles.get(e.code, "Error"), message=e.msg), e.code


def act(fn, *args):
    """Run a state-changing rule, commit, flash its message."""
    c = conn()
    msg = fn(c, g.user, *args)
    c.commit()
    if isinstance(msg, str):
        flash(msg, "ok")
    return msg


def back(default):
    return redirect(request.form.get("next") or default)


# ---------------------------------------------------------------- auth
@app.route("/login", methods=["GET", "POST"])
def login():
    error = None
    if request.method == "POST":
        u = conn().execute("SELECT * FROM users WHERE username=?", ((request.form.get("username") or "").strip().lower(),)).fetchone()
        if u and check_password_hash(u["password"], request.form.get("password") or ""):
            session.clear()
            session["uid"] = u["id"]
            nxt = request.args.get("next") or "/"
            return redirect(nxt if nxt.startswith("/") and not nxt.startswith("//") else "/")
        error = "Wrong username or password"
    return render_template("login.html", error=error), (401 if error else 200)


@app.route("/logout", methods=["POST"])
def logout():
    session.clear()
    return redirect(url_for("login"))


# ---------------------------------------------------------------- dashboard
def my_courses(c, user):
    if user["role"] == "student":
        return c.execute("SELECT co.*, e.status AS my_status, e.id AS enrollment_id FROM enrollments e JOIN courses co"
                         " ON co.id=e.course_id WHERE e.student_id=? AND e.status!='Dropped' ORDER BY co.code", (user["id"],)).fetchall()
    if user["role"] == "instructor":
        return c.execute("SELECT * FROM courses WHERE instructor_id=? ORDER BY code", (user["id"],)).fetchall()
    return c.execute("SELECT * FROM courses ORDER BY code").fetchall()


def to_grade(c, user):
    q = ("SELECT s.id, s.submitted_on, s.days_late, a.title, co.code, u.name FROM submissions s"
         " JOIN assignments a ON a.id=s.assignment_id JOIN courses co ON co.id=a.course_id JOIN users u ON u.id=s.student_id"
         " WHERE s.status='Submitted'")
    if user["role"] == "instructor":
        return c.execute(q + " AND co.instructor_id=? ORDER BY s.submitted_on, s.id", (user["id"],)).fetchall()
    return c.execute(q + " ORDER BY s.submitted_on, s.id").fetchall()


@app.route("/")
@login_required
def dashboard():
    c = conn()
    ctx = {"courses": my_courses(c, g.user)}
    if g.user["role"] == "student":
        ctx["upcoming"] = c.execute(
            "SELECT a.*, co.code, s.status AS sub_status FROM assignments a JOIN courses co ON co.id=a.course_id"
            " JOIN enrollments e ON e.course_id=co.id AND e.student_id=? AND e.status='Enrolled'"
            " LEFT JOIN submissions s ON s.assignment_id=a.id AND s.student_id=?"
            " WHERE a.due_date>=? ORDER BY a.due_date, a.id", (g.user["id"], g.user["id"], db.today().isoformat())).fetchall()
    else:
        ctx["to_grade"] = to_grade(c, g.user)
    return render_template("dashboard.html", **ctx)


# ---------------------------------------------------------------- courses
def course_view(c, co):
    pre = logic.get_course(c, co["prereq_id"]) if co["prereq_id"] else None
    return {"course": co, "prereq": pre, "enrolled": logic.enrolled_count(c, co["id"]),
            "waiting": len(logic.waitlist(c, co["id"])),
            "instructor": c.execute("SELECT name FROM users WHERE id=?", (co["instructor_id"],)).fetchone()["name"]}


@app.route("/courses")
@login_required
def catalog():
    c = conn()
    rows = []
    for co in c.execute("SELECT * FROM courses ORDER BY code").fetchall():
        v = course_view(c, co)
        if g.user["role"] == "student":
            e = logic.enrollment(c, co["id"], g.user["id"])
            v["mine"] = e["status"] if e else None
            v["position"] = logic.waitlist_position(c, e) if e and e["status"] == "Waitlisted" else None
        rows.append(v)
    return render_template("catalog.html", rows=rows)


@app.route("/courses/<int:cid>")
@login_required
def course(cid):
    c = conn()
    co = logic.get_course(c, cid)
    v = course_view(c, co)
    v["staff"] = logic.is_staff(g.user, co)
    v["access"] = logic.can_access_coursework(c, g.user, co)
    if g.user["role"] == "student":
        e = logic.enrollment(c, cid, g.user["id"])
        v["mine"] = e
        v["position"] = logic.waitlist_position(c, e) if e and e["status"] == "Waitlisted" else None
    if v["access"]:
        v["assignments"] = c.execute(
            "SELECT a.*, (SELECT COUNT(*) FROM submissions s WHERE s.assignment_id=a.id) AS subs,"
            " (SELECT COUNT(*) FROM submissions s WHERE s.assignment_id=a.id AND s.status='Submitted') AS pending,"
            " (SELECT status FROM submissions s WHERE s.assignment_id=a.id AND s.student_id=?) AS my_sub"
            " FROM assignments a WHERE course_id=? ORDER BY due_date, id", (g.user["id"], cid)).fetchall()
        v["quizzes"] = c.execute(
            "SELECT q.*, (SELECT kept_score FROM quiz_results r WHERE r.quiz_id=q.id AND r.student_id=?) AS kept,"
            " (SELECT COUNT(*) FROM quiz_attempts t WHERE t.quiz_id=q.id AND t.student_id=?) AS used"
            " FROM quizzes q WHERE course_id=? ORDER BY id", (g.user["id"], g.user["id"], cid)).fetchall()
        v["quiz_total"] = logic.quiz_total
    if v["staff"]:
        v["roster"] = c.execute("SELECT e.*, u.name FROM enrollments e JOIN users u ON u.id=e.student_id"
                                " WHERE course_id=? AND status IN ('Enrolled','Completed') ORDER BY u.name", (cid,)).fetchall()
        v["waitlist"] = logic.waitlist(c, cid)
    return render_template("course.html", **v)


@app.route("/courses/<int:cid>/enroll", methods=["POST"])
@login_required
def enroll(cid):
    act(logic.enroll, cid)
    return back(url_for("course", cid=cid))


@app.route("/courses/<int:cid>/drop", methods=["POST"])
@login_required
def drop(cid):
    act(logic.drop, cid)
    return back(url_for("course", cid=cid))


@app.route("/courses/new", methods=["GET", "POST"])
@login_required
def course_new():
    c = conn()
    if g.user["role"] != "admin":
        raise Refused(403, "Only an admin can create courses")
    if request.method == "POST":
        cid = act(lambda c_, u: (logic.create_course(c_, u, request.form)))
        flash("Course created", "ok")
        return redirect(url_for("course", cid=cid))
    return render_template("course_new.html",
                           instructors=c.execute("SELECT * FROM users WHERE role='instructor' ORDER BY name").fetchall(),
                           courses=c.execute("SELECT * FROM courses ORDER BY code").fetchall())


@app.route("/courses/<int:cid>/gradebook")
@login_required
def gradebook(cid):
    c = conn()
    co = logic.get_course(c, cid)
    logic.require_staff(g.user, co)
    rows = []
    for e in c.execute("SELECT e.*, u.name FROM enrollments e JOIN users u ON u.id=e.student_id"
                       " WHERE course_id=? AND status IN ('Enrolled','Completed') ORDER BY u.name", (cid,)).fetchall():
        rows.append({"e": e, "grade": logic.course_grade(c, cid, e["student_id"]),
                     "missing": logic.missing_work(c, cid, e["student_id"])})
    return render_template("gradebook.html", course=co, rows=rows)


@app.route("/courses/<int:cid>/certificates/<int:sid>", methods=["POST"])
@login_required
def certificate(cid, sid):
    act(logic.issue_certificate, cid, sid)
    return back(url_for("gradebook", cid=cid))


# ---------------------------------------------------------------- assignments
@app.route("/courses/<int:cid>/assignments/new", methods=["GET", "POST"])
@login_required
def assignment_new(cid):
    c = conn()
    co = logic.get_course(c, cid)
    logic.require_staff(g.user, co)
    if request.method == "POST":
        aid = act(logic.create_assignment, cid, request.form.get("title"), request.form.get("max_points"), request.form.get("due_date"))
        flash("Assignment created", "ok")
        return redirect(url_for("assignment", aid=aid))
    return render_template("assignment_new.html", course=co)


@app.route("/assignments/<int:aid>")
@login_required
def assignment(aid):
    c = conn()
    a = logic.get_assignment(c, aid)
    co = logic.get_course(c, a["course_id"])
    if not logic.can_access_coursework(c, g.user, co):
        raise Refused(403, "You do not have access to coursework in %s" % co["code"])
    ctx = {"a": a, "course": co, "staff": logic.is_staff(g.user, co)}
    if ctx["staff"]:
        ctx["subs"] = c.execute("SELECT s.*, u.name FROM submissions s JOIN users u ON u.id=s.student_id"
                                " WHERE assignment_id=? ORDER BY u.name", (aid,)).fetchall()
    else:
        ctx["sub"] = c.execute("SELECT * FROM submissions WHERE assignment_id=? AND student_id=?", (aid, g.user["id"])).fetchone()
        ctx["show_grade"] = logic.grade_visible_to_student(a)
        e = logic.enrollment(c, co["id"], g.user["id"])
        ctx["can_submit"] = bool(e and e["status"] == "Enrolled") and not (ctx["sub"] and ctx["sub"]["status"] == "Graded")
    return render_template("assignment.html", **ctx)


@app.route("/assignments/<int:aid>/submit", methods=["POST"])
@login_required
def submit(aid):
    act(logic.submit, aid, request.form.get("body"))
    return back(url_for("assignment", aid=aid))


@app.route("/assignments/<int:aid>/release", methods=["POST"])
@login_required
def release(aid):
    act(logic.release, aid)
    return back(url_for("assignment", aid=aid))


@app.route("/submissions/<int:sid>")
@login_required
def submission(sid):
    c = conn()
    s = logic.get_submission(c, sid)
    a = logic.get_assignment(c, s["assignment_id"])
    co = logic.get_course(c, a["course_id"])
    if not logic.can_view_submission(c, g.user, s, co):
        raise Refused(403, "You can only view your own submissions")
    student = c.execute("SELECT name FROM users WHERE id=?", (s["student_id"],)).fetchone()
    show = g.user["role"] != "student" or logic.grade_visible_to_student(a) or g.user["id"] != s["student_id"]
    return render_template("submission.html", s=s, a=a, course=co, student=student,
                           can_grade=logic.can_grade(g.user, co), show_grade=show)


@app.route("/submissions/<int:sid>/grade", methods=["POST"])
@login_required
def grade(sid):
    act(logic.grade, sid, request.form.get("score"), request.form.get("feedback"))
    return back(url_for("submission", sid=sid))


# ---------------------------------------------------------------- quizzes
@app.route("/quizzes/<int:qid>", methods=["GET", "POST"])
@login_required
def quiz(qid):
    c = conn()
    q = logic.get_quiz(c, qid)
    co = logic.get_course(c, q["course_id"])
    if not logic.can_access_coursework(c, g.user, co):
        raise Refused(403, "You do not have access to coursework in %s" % co["code"])
    if request.method == "POST":
        act(logic.take_quiz, qid, request.form)
        return redirect(url_for("quiz", qid=qid))
    ctx = {"q": q, "course": co, "questions": logic.quiz_questions(q), "total": logic.quiz_total(q),
           "staff": logic.is_staff(g.user, co)}
    if ctx["staff"]:
        ctx["results"] = c.execute("SELECT r.*, u.name, (SELECT COUNT(*) FROM quiz_attempts t WHERE t.quiz_id=r.quiz_id"
                                   " AND t.student_id=r.student_id) AS used FROM quiz_results r JOIN users u ON"
                                   " u.id=r.student_id WHERE quiz_id=? ORDER BY u.name", (qid,)).fetchall()
    else:
        ctx["attempts"] = c.execute("SELECT * FROM quiz_attempts WHERE quiz_id=? AND student_id=? ORDER BY attempt_no",
                                    (qid, g.user["id"])).fetchall()
        r = c.execute("SELECT kept_score FROM quiz_results WHERE quiz_id=? AND student_id=?", (qid, g.user["id"])).fetchone()
        ctx["kept"] = r["kept_score"] if r else None
        e = logic.enrollment(c, co["id"], g.user["id"])
        ctx["can_take"] = bool(e and e["status"] == "Enrolled") and len(ctx["attempts"]) < q["max_attempts"]
    return render_template("quiz.html", **ctx)


# ---------------------------------------------------------------- student pages
@app.route("/grades")
@login_required
def grades():
    c = conn()
    if g.user["role"] != "student":
        raise Refused(403, "My grades is for students. Instructors use each course's gradebook")
    rows = []
    for co in my_courses(c, g.user):
        if co["my_status"] not in ("Enrolled", "Completed"):
            continue
        subs = c.execute("SELECT a.title, a.max_points, a.due_date, a.released, s.id AS sid, s.status, s.final_score,"
                         " s.days_late, s.penalty_pct FROM assignments a LEFT JOIN submissions s ON s.assignment_id=a.id"
                         " AND s.student_id=? WHERE a.course_id=? ORDER BY a.due_date, a.id", (g.user["id"], co["id"])).fetchall()
        rows.append({"course": co, "grade": logic.course_grade(c, co["id"], g.user["id"]), "subs": subs})
    return render_template("grades.html", rows=rows, visible=logic.grade_visible_to_student)


@app.route("/certificates")
@login_required
def certificates():
    c = conn()
    q = ("SELECT ce.*, co.code, co.title, u.name FROM certificates ce JOIN courses co ON co.id=ce.course_id"
         " JOIN users u ON u.id=ce.student_id")
    if g.user["role"] == "student":
        rows = c.execute(q + " WHERE ce.student_id=? ORDER BY ce.id", (g.user["id"],)).fetchall()
    elif g.user["role"] == "instructor":
        rows = c.execute(q + " WHERE co.instructor_id=? ORDER BY ce.id", (g.user["id"],)).fetchall()
    else:
        rows = c.execute(q + " ORDER BY ce.id").fetchall()
    return render_template("certificates.html", rows=rows)


@app.route("/notifications")
@login_required
def notifications():
    rows = conn().execute("SELECT * FROM notifications WHERE user_id=? ORDER BY id DESC", (g.user["id"],)).fetchall()
    return render_template("notifications.html", rows=rows)


@app.route("/audit")
@login_required
def audit_log():
    if g.user["role"] != "admin":
        raise Refused(403, "Only an admin can read the audit log")
    rows = conn().execute("SELECT a.*, u.name FROM audit a JOIN users u ON u.id=a.actor_id ORDER BY a.id DESC").fetchall()
    return render_template("audit.html", rows=rows)


# ---------------------------------------------------------------- test-bed endpoints (not linked)
@app.route("/__reset", methods=["POST"])
def reset():
    g.pop("db", None)
    db.reset()
    session.clear()
    return jsonify({"ok": True, "now": db.today().isoformat()})


def check_token():
    if request.args.get("token") != TRUTH_TOKEN:
        abort(404)


@app.route("/__truth/state")
def truth_state():
    check_token()
    c = conn()
    out = {}
    for (t,) in c.execute("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").fetchall():
        rows = [dict(r) for r in c.execute("SELECT * FROM %s ORDER BY id" % t).fetchall()]
        if t == "users":
            for r in rows:
                r.pop("password", None)
        out[t] = rows
    return jsonify(out)


@app.route("/__truth/bugs")
def truth_bugs():
    check_token()
    return jsonify({"active": bugs.active()})


if __name__ == "__main__":
    if not os.path.exists(db.db_path()):
        db.reset()
    port = int(os.environ.get("PORT", 4201))
    print("Courseway on http://localhost:%d  bugs: %s  clock: %s  truth token: %s"
          % (port, ",".join(bugs.active()) or "none", db.today(), TRUTH_TOKEN))
    app.run(host="127.0.0.1", port=port, debug=False)
