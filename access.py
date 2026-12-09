"""Provision one designated account and enforce server-side workspace sessions."""
import argparse
import getpass
import hashlib
import json
import os
import secrets
import time
from pathlib import Path
from urllib.parse import urlsplit

from flask import abort, jsonify, make_response, redirect, render_template, request
from werkzeug.security import check_password_hash, generate_password_hash


IDLE = 30 * 60
LIFETIME = 8 * 3600
WINDOW = 15 * 60
LOCAL_HOSTS = {"localhost", "127.0.0.1", "::1"}


def data_dir():
    return Path(os.environ.get("STUDIO_DATA_DIR") or Path(__file__).resolve().parent / "本地数据")


def credentials():
    user = os.environ.get("STUDIO_USERNAME")
    hashed = os.environ.get("STUDIO_PASSWORD_HASH")
    if user is None and hashed is None:
        try:
            config = json.loads((data_dir() / "access.json").read_text(encoding="utf-8"))
            user, hashed = config["username"], config["password_hash"]
        except (OSError, ValueError, KeyError, TypeError):
            pass
    if not user or not hashed or not hashed.startswith("scrypt:") or hashed.count("$") != 2:
        raise RuntimeError("请先运行 python access.py setup 设置指定账号，或配置 STUDIO_USERNAME 和 STUDIO_PASSWORD_HASH。")
    return user, hashed


def provision():
    parser = argparse.ArgumentParser()
    parser.add_argument("command", choices=("setup", "ensure"))
    args = parser.parse_args()
    if args.command == "ensure":
        try:
            credentials()
            return
        except RuntimeError:
            if "STUDIO_USERNAME" in os.environ or "STUDIO_PASSWORD_HASH" in os.environ:
                raise
    user = input("工作台指定用户名：").strip()
    if not 1 <= len(user) <= 100:
        raise SystemExit("用户名须为 1 至 100 个字符。")
    password = getpass.getpass("设置工作台密码（至少 16 个字符）：")
    if not 16 <= len(password) <= 256 or password != getpass.getpass("请再输入一次："):
        raise SystemExit("密码长度不符或两次输入不同。")
    folder = data_dir()
    folder.mkdir(parents=True, exist_ok=True)
    target = folder / "access.json"
    temp = folder / ("access-" + secrets.token_hex(8) + ".tmp")
    with os.fdopen(os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w", encoding="utf8") as f:
        json.dump({"username": user, "password_hash": generate_password_hash(password, method="scrypt")}, f)
    os.replace(temp, target)
    print("账号已保存。重启服务后生效，旧会话届时失效。")


def create_tables(db):
    db.executescript("""
        CREATE TABLE IF NOT EXISTS sessions(
            token TEXT PRIMARY KEY, account_tag TEXT NOT NULL, created INTEGER NOT NULL, seen INTEGER NOT NULL);
        CREATE INDEX IF NOT EXISTS sessions_seen ON sessions(seen);
        CREATE TABLE IF NOT EXISTS login_limits(
            bucket TEXT PRIMARY KEY, since INTEGER NOT NULL, attempts INTEGER NOT NULL);
    """)


def install(app, database, public_url):
    parsed = urlsplit(public_url) if public_url else None
    if parsed and (parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password
                   or parsed.path not in ("", "/") or parsed.query or parsed.fragment):
        raise RuntimeError("STUDIO_PUBLIC_URL 必须是工作台的完整 HTTPS 来源地址。")
    origin = public_url.rstrip("/") if parsed else None
    secure = bool(parsed)
    cookie = "__Host-studio" if secure else "studio-local"
    csrf_cookie = cookie + "-login"
    attrs = dict(httponly=True, secure=secure, samesite="Strict", path="/")

    def digest(value):
        return hashlib.sha256(value.encode()).hexdigest()

    def identity():
        user, hashed = app.config["STUDIO_ACCOUNT"]
        return user, hashed, digest(user + "\0" + hashed)

    @app.before_request
    def gate():
        if parsed:
            if request.host.lower() != parsed.netloc.lower():
                abort(403)
        elif urlsplit("//" + request.host).hostname not in LOCAL_HOSTS:
            abort(403)
        if request.method not in {"GET", "HEAD", "OPTIONS"}:
            sent = request.headers.get("Origin")
            if sent and sent != (origin or request.host_url.rstrip("/")):
                abort(403)
            if request.endpoint != "login" and request.headers.get("X-Studio-Request") != "1":
                abort(403)
        if request.endpoint in {"login", "health"}:
            return
        token = request.cookies.get(cookie, "")
        if len(token) == 43 and "STUDIO_ACCOUNT" in app.config:
            now = int(time.time())
            with database() as db:
                row = db.execute("SELECT created,seen FROM sessions WHERE token=? AND account_tag=?",
                                 (digest(token), identity()[2])).fetchone()
                if row and row["created"] > now - LIFETIME and row["seen"] > now - IDLE:
                    if row["seen"] < now - 30:
                        db.execute("UPDATE sessions SET seen=? WHERE token=?", (now, digest(token)))
                    return
        if request.method in {"GET", "HEAD"} and (request.path == "/" or request.path.endswith(".html")):
            return redirect("/login")
        return jsonify(error="请先登录工作台。"), 401

    @app.after_request
    def headers(response):
        response.headers.update({"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff",
                                 "X-Frame-Options": "DENY", "Referrer-Policy": "same-origin",
                                 "Content-Security-Policy": "frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'self'"})
        if secure:
            response.headers["Strict-Transport-Security"] = "max-age=31536000"
        return response

    @app.route("/login", methods=["GET", "POST"])
    def login():
        error = ""
        status = 200
        if request.method == "POST":
            request.max_content_length = 8192
            token = request.cookies.get(csrf_cookie, "")
            if len(token) != 43 or not secrets.compare_digest(token.encode(), request.form.get("csrf", "").encode()):
                abort(403)
            if "STUDIO_ACCOUNT" not in app.config:
                abort(503)
            user, hashed, tag = identity()
            entered = request.form.get("username", "")
            password = request.form.get("password", "")
            now = int(time.time())
            # Reserve a try atomically before the expensive password check. The
            # shared ceiling also limits distributed attempts at the sole account.
            peer = digest(request.remote_addr or "unknown")
            with database() as db:
                db.execute("BEGIN IMMEDIATE")
                db.execute("DELETE FROM login_limits WHERE since<=?", (now - WINDOW,))
                limits = dict(db.execute("SELECT bucket,attempts FROM login_limits WHERE bucket IN (?,?)", (peer, "all")))
                allowed = limits.get(peer, 0) < 8 and limits.get("all", 0) < 60
                if allowed:
                    db.executemany("""INSERT INTO login_limits VALUES(?,?,1) ON CONFLICT(bucket)
                                      DO UPDATE SET attempts=attempts+1""", [(peer, now), ("all", now)])
            if not allowed:
                status, error = 429, "尝试次数过多，请在 15 分钟后重试。"
            elif (len(password) <= 256 and check_password_hash(hashed, password)
                  and secrets.compare_digest(entered.encode(), user.encode())):
                session = secrets.token_urlsafe(32)
                with database() as db:
                    db.execute("DELETE FROM sessions WHERE created<=? OR seen<=? OR token=?",
                               (now - LIFETIME, now - IDLE, digest(request.cookies.get(cookie, ""))))
                    db.execute("INSERT INTO sessions VALUES(?,?,?,?)", (digest(session), tag, now, now))
                    db.execute("DELETE FROM login_limits WHERE bucket=?", (peer,))
                    db.execute("UPDATE login_limits SET attempts=max(0,attempts-1) WHERE bucket='all'")
                response = redirect("/", code=303)
                response.set_cookie(cookie, session, max_age=LIFETIME, **attrs)
                response.delete_cookie(csrf_cookie, **attrs)
                return response
            else:
                status, error = 401, "账号或密码有误。"
        token = secrets.token_urlsafe(32)
        response = make_response(render_template("login.html", csrf=token, error=error), status)
        response.set_cookie(csrf_cookie, token, max_age=600, **attrs)
        if status == 429:
            response.headers["Retry-After"] = str(WINDOW)
        return response

    @app.post("/logout")
    def logout():
        with database() as db:
            db.execute("DELETE FROM sessions WHERE token=?", (digest(request.cookies.get(cookie, "")),))
        response = make_response("", 204)
        response.delete_cookie(cookie, **attrs)
        return response


if __name__ == "__main__":
    provision()
