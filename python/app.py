import os, secrets
from urllib.parse import urlsplit
from flask import Flask, Response, redirect, render_template, request

import db as database
from bugs import ACTIVE, bug_on
from db import Db, SPEC
from logic import MSG, perform
from pages import nav, page

PORT = int(os.environ.get("PORT", "4103"))
TOKEN = os.environ.get("FLOWBED_TRUTH_TOKEN") or "flowbed-truth"
COOKIE = "fb_python"
CSS = (SPEC / "style.css").read_text()
app = Flask(__name__)

def current_user(db):
    u = db.one("SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=?", request.cookies.get(COOKIE, ""))
    return u if u and (u["active"] or bug_on("B03")) else None

def is_ui():
    h = request.headers
    return bool(h.get("HX-Request") or h.get("X-FlowBed-UI") or h.get("Sec-Fetch-Mode") == "navigate")

def view(u, model, message=None, error=False, status=200):
    partial = bool(request.headers.get("HX-Request"))
    return render_template("page.html", partial=partial, user=u, nav=nav(u) if u else [], model=model,
                           message=message, error=error, css=CSS), status

def login_view(message=None, status=200):
    model = {"title": "Log in", "blocks": [{"t": "form", "heading": "Your account", "url": "/login", "submit": "Log in", "fields": [
        {"name": "email", "label": "Email", "type": "email", "value": "", "options": []},
        {"name": "password", "label": "Password", "type": "password", "value": "", "options": []}]}]}
    return render_template("page.html", partial=False, user=None, nav=[], model=model, message=message, error=True, css=CSS), status

NOT_FOUND = {"title": "Not found", "blocks": [{"t": "text", "text": MSG["not_found"]}]}

@app.get("/__truth/<what>")
def truth_view(what):
    if request.args.get("token") != TOKEN:
        return Response("Forbidden", 403)
    if what == "bugs":
        return {"bugs": sorted(ACTIVE)}
    if what != "state":
        return Response("Not found", 404)
    db = Db()
    try:
        return Response(database.truth(db), mimetype="application/json")
    finally:
        db.close()

@app.post("/__reset")
def reset_view():
    database.reset()
    return {"ok": True}

@app.post("/login")
def login():
    db = Db()
    try:
        u = db.one("SELECT * FROM users WHERE lower(email)=lower(?) AND password=? ORDER BY id",
                   request.form.get("email", "").strip(), request.form.get("password", ""))
        if not u or not (u["active"] or bug_on("B03")):
            return login_view(MSG["login_failed"], 200 if is_ui() else 403)
        token = secrets.token_hex(24)
        db.insert("sessions", token=token, user_id=u["id"])
        response = redirect("/", 303)
        response.set_cookie(COOKIE, token, httponly=True, samesite="Lax")
        return response
    finally:
        db.close()

@app.post("/logout")
def logout():
    db = Db()
    db.run("DELETE FROM sessions WHERE token=?", request.cookies.get(COOKIE, ""))
    db.close()
    response = redirect("/login", 303)
    response.delete_cookie(COOKIE)
    return response

@app.route("/", defaults={"path": ""}, methods=["GET", "POST"])
@app.route("/<path:path>", methods=["GET", "POST"])
def any_page(path):
    path = "/" + path
    db = Db()
    try:
        u = current_user(db)
        if request.method == "GET":
            if path == "/login":
                return login_view()
            if not u:
                return redirect("/login", 303)
            model = page(db, u, path)
            return view(u, model) if model else view(u, NOT_FOUND, status=404)

        status, message, target = perform(db, u, path, request.form)
        u = current_user(db)
        if status == 404:
            return Response(message, 404)
        hx = request.headers.get("HX-Request")
        if not u:
            if hx:
                return Response("", 200, {"HX-Redirect": "/login"})
            return login_view(message, 200 if is_ui() else status)
        if status == 303 and not hx:
            return redirect(target, 303)
        here = urlsplit(request.headers.get("HX-Current-URL") or request.referrer or "").path or "/"
        if status == 303:
            # Row and detail actions stay where they were; create forms move to the list.
            where = target if here.endswith("/new") or here == "/login" else here
            body, code = view(u, page(db, u, where) or page(db, u, "/"), message)
            return body, code, {"HX-Push-Url": where} if where != here else {}
        model = page(db, u, here) or page(db, u, "/")
        return view(u, model, message, True, 200 if is_ui() else status)
    finally:
        db.close()

database.ensure()

if __name__ == "__main__":
    print(f"FlowBed (python) on http://localhost:{PORT}  bugs: {','.join(sorted(ACTIVE)) or 'none'}  truth token: {TOKEN}", flush=True)
    app.run(host="0.0.0.0", port=PORT, threaded=True)
