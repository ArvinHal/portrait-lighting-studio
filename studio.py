import argparse
import io
import os
import sqlite3
import threading
import uuid
import webbrowser
import zipfile
from contextlib import contextmanager
from datetime import datetime
from pathlib import Path
from urllib.request import urlopen

from flask import Flask, abort, jsonify, request, send_file
from PIL import Image, ImageOps, UnidentifiedImageError
from waitress import create_server
from werkzeug.exceptions import HTTPException

import engine
import access


ROOT = Path(__file__).resolve().parent
DATA = access.data_dir()
PUBLIC_URL = os.environ.get("STUDIO_PUBLIC_URL") or (
    "https://" + os.environ["RENDER_EXTERNAL_HOSTNAME"] if os.environ.get("RENDER_EXTERNAL_HOSTNAME") else "")
LIMIT = 20 * 1024 * 1024
app = Flask(__name__, static_folder=str(ROOT / "web"), static_url_path="/web")
app.config["MAX_CONTENT_LENGTH"] = 128 * 1024 * 1024
wakeup = threading.Event()


@contextmanager
def database():
    db = sqlite3.connect(DATA / "studio.db", timeout=25)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA foreign_keys=ON")
    try:
        with db:
            yield db
    finally:
        db.close()


def initialize():
    app.config["STUDIO_ACCOUNT"] = access.credentials()
    DATA.mkdir(parents=True, exist_ok=True)
    with database() as db:
        access.create_tables(db)
        db.executescript("""
        PRAGMA journal_mode=WAL;
        CREATE TABLE IF NOT EXISTS media(
            id INTEGER PRIMARY KEY, raw BLOB NOT NULL, mime TEXT NOT NULL, thumb BLOB NOT NULL);
        CREATE TABLE IF NOT EXISTS templates(
            id INTEGER PRIMARY KEY, title TEXT NOT NULL, family TEXT NOT NULL, kind TEXT NOT NULL,
            note TEXT NOT NULL, asset INTEGER NOT NULL REFERENCES media, active INTEGER NOT NULL DEFAULT 1);
        CREATE TABLE IF NOT EXISTS template_scenes(
            asset INTEGER PRIMARY KEY REFERENCES media, description TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS batches(
            id INTEGER PRIMARY KEY, title TEXT NOT NULL, created TEXT NOT NULL, face INTEGER REFERENCES media,
            nonce TEXT UNIQUE NOT NULL);
        CREATE TABLE IF NOT EXISTS items(
            id INTEGER PRIMARY KEY, batch INTEGER NOT NULL REFERENCES batches, template INTEGER REFERENCES templates,
            title TEXT NOT NULL, family TEXT NOT NULL, kind TEXT NOT NULL, asset INTEGER NOT NULL REFERENCES media,
            note TEXT NOT NULL, state TEXT NOT NULL, result INTEGER REFERENCES media, error TEXT NOT NULL DEFAULT '');
        CREATE INDEX IF NOT EXISTS queue ON items(state,id);
        """)
        db.execute("""UPDATE items SET state='failed', error='服务曾中断，可单独重试本张定版。'
                      WHERE state IN ('analyzing','running')""")


def checked_image(raw):
    if not raw or len(raw) > LIMIT:
        raise ValueError("每张图片须在 20 MB 以内，且文件内容不能为空。")
    try:
        with Image.open(io.BytesIO(raw)) as im:
            if im.format not in {"JPEG", "PNG", "WEBP"} or getattr(im, "is_animated", False):
                raise ValueError("请使用 JPG、PNG 或静态 WebP 图片。")
            if im.width * im.height > 36_000_000:
                raise ValueError("图片超过 3600 万像素，请缩小后上传。")
            mime = Image.MIME[im.format]
            thumb = ImageOps.exif_transpose(im).convert("RGB")
            thumb.thumbnail((560, 800))
            buf = io.BytesIO()
            thumb.save(buf, "WEBP", quality=86)
            return raw, mime, buf.getvalue()
    except (UnidentifiedImageError, OSError, Image.DecompressionBombError):
        raise ValueError("无法读取这张图片，请检查文件是否完整。") from None


def save_media(db, data):
    return db.execute("INSERT INTO media(raw,mime,thumb) VALUES (?,?,?)", data).lastrowid


def field(data, name, maximum=60, required=True):
    value = data.get(name, "")
    if not isinstance(value, str) or len(value.strip()) > maximum or (required and not value.strip()):
        raise ValueError(f"请填写有效内容，长度上限为 {maximum} 个字符。")
    return value.strip()


def metadata(data):
    return (field(data, "family"), field(data, "kind"), field(data, "note", 600, False))


def now():
    return datetime.now().isoformat(timespec="seconds")


access.install(app, database, PUBLIC_URL)


@app.errorhandler(ValueError)
def invalid(exc):
    return jsonify(error=str(exc)), 400


@app.errorhandler(HTTPException)
def http_error(exc):
    messages = {403: "请求来源无效，请重新打开工作台。", 404: "未找到记录。", 413: "上传内容过大。"}
    return jsonify(error=messages.get(exc.code, exc.description)), exc.code


@app.get("/")
def index():
    return app.send_static_file("index.html")


@app.get("/api/health")
def health():
    return jsonify(app="portrait-studio", version=2)


@app.get("/api/engine")
def status():
    ready, message = engine.login_status()
    return jsonify(ready=ready, message=message)


@app.get("/api/templates")
def templates():
    with database() as db:
        return jsonify([dict(r) for r in db.execute("""SELECT t.*,s.description AS scene
                          FROM templates t LEFT JOIN template_scenes s ON s.asset=t.asset ORDER BY t.id""")])


@app.post("/api/templates")
def import_templates():
    family, kind, note = metadata(request.form)
    files = request.files.getlist("images")
    if not 1 <= len(files) <= 30:
        raise ValueError("每批请选择 1 至 30 张定版。")
    title = field(request.form, "title", required=False)
    added = []
    with database() as db:
        for uploaded in files:
            name = title if title and len(files) == 1 else Path(uploaded.filename or "定版").stem[:60]
            asset = save_media(db, checked_image(uploaded.read(LIMIT + 1)))
            added.append(db.execute("""INSERT INTO templates(title,family,kind,note,asset)
                                    VALUES (?,?,?,?,?)""", (name or "定版", family, kind, note, asset)).lastrowid)
    return jsonify(ids=added), 201


@app.patch("/api/templates/<int:tid>")
def edit_template(tid):
    data = request.get_json()
    family, kind, note = metadata(data)
    title = field(data, "title")
    active = data.get("active")
    if not isinstance(active, bool):
        raise ValueError("请选择定版的上架状态。")
    with database() as db:
        changed = db.execute("UPDATE templates SET title=?,family=?,kind=?,note=?,active=? WHERE id=?",
                             (title, family, kind, note, active, tid)).rowcount
        if not changed:
            abort(404)
    return jsonify(ok=True)


@app.get("/api/media/<int:mid>")
def media(mid):
    preview = request.args.get("thumb") == "1"
    with database() as db:
        row = db.execute("SELECT thumb AS image,'image/webp' AS mime FROM media WHERE id=?" if preview else
                         "SELECT raw AS image,mime FROM media WHERE id=?", (mid,)).fetchone()
    if not row:
        abort(404)
    return send_file(io.BytesIO(row["image"]), mimetype=row["mime"], max_age=0)


@app.get("/api/batches")
def batches():
    with database() as db:
        db.execute("BEGIN")
        rows = [dict(r, items=[]) for r in db.execute("SELECT id,title,created FROM batches ORDER BY id DESC")]
        by_id = {r["id"]: r for r in rows}
        for r in db.execute("SELECT id,batch,title,family,kind,asset,state,result,error FROM items ORDER BY id"):
            by_id[r["batch"]]["items"].append(dict(r))
    return jsonify(rows)


@app.post("/api/batches")
def submit():
    try:
        nonce = str(uuid.UUID(request.form.get("nonce", "")))
        ids = list(dict.fromkeys(int(i) for i in request.form.getlist("templates")))
    except (ValueError, TypeError):
        raise ValueError("任务参数无效，请重新选择定版。") from None
    if not ids:
        raise ValueError("请至少选择一个定版。")
    with database() as db:
        existing = db.execute("SELECT id FROM batches WHERE nonce=?", (nonce,)).fetchone()
        if existing:
            return jsonify(id=existing["id"])
    face = request.files.get("face")
    if not face:
        raise ValueError("请上传一张人脸照片。")
    pixels = checked_image(face.read(LIMIT + 1))
    ready, message = engine.login_status()
    if not ready:
        return jsonify(error=message), 503
    with database() as db:
        db.execute("BEGIN IMMEDIATE")
        existing = db.execute("SELECT id FROM batches WHERE nonce=?", (nonce,)).fetchone()
        if existing:
            return jsonify(id=existing["id"])
        rows = [db.execute("SELECT * FROM templates WHERE id=? AND active=1", (i,)).fetchone() for i in ids]
        if not all(rows):
            raise ValueError("部分定版已下架，请刷新定版列表。")
        face_id = save_media(db, pixels)
        title = Path(face.filename or "人脸").stem[:60] or "人脸"
        bid = db.execute("INSERT INTO batches(title,created,face,nonce) VALUES (?,?,?,?)",
                         (title, now(), face_id, nonce)).lastrowid
        db.executemany("""INSERT INTO items(batch,template,title,family,kind,asset,note,state)
                       VALUES (?,?,?,?,?,?,?,'queued')""",
                       [(bid, r["id"], r["title"], r["family"], r["kind"], r["asset"], r["note"]) for r in rows])
    wakeup.set()
    return jsonify(id=bid), 201


@app.post("/api/items/<int:iid>/retry")
def retry(iid):
    with database() as db:
        changed = db.execute("UPDATE items SET state='queued',error='' WHERE id=? AND state='failed'", (iid,)).rowcount
        if not changed:
            return jsonify(error="仅可重试失败的定版。"), 409
    wakeup.set()
    return jsonify(ok=True)


def process_one(renderer=engine.render, describer=engine.describe_template):
    with database() as db:
        db.execute("BEGIN IMMEDIATE")
        item = db.execute("""SELECT i.id,i.note,i.asset,f.raw face,t.raw template,s.description AS scene
                          FROM items i
                          JOIN batches b ON b.id=i.batch JOIN media f ON f.id=b.face
                          JOIN media t ON t.id=i.asset LEFT JOIN template_scenes s ON s.asset=i.asset
                          WHERE i.state='queued' ORDER BY i.id LIMIT 1""").fetchone()
        if not item:
            return False
        scene = item["scene"]
        db.execute("UPDATE items SET state=? WHERE id=?", ("running" if scene else "analyzing", item["id"]))
    try:
        if not scene:
            description = describer(item["template"])
            with database() as db:
                db.execute("INSERT OR IGNORE INTO template_scenes(asset,description) VALUES (?,?)",
                           (item["asset"], description))
                scene = db.execute("SELECT description FROM template_scenes WHERE asset=?",
                                   (item["asset"],)).fetchone()["description"]
                db.execute("UPDATE items SET state='running' WHERE id=?", (item["id"],))
        image = checked_image(renderer(item["face"], item["template"], item["note"], scene))
        with database() as db:
            result = save_media(db, image)
            db.execute("UPDATE items SET state='done',result=? WHERE id=?", (result, item["id"]))
    except Exception as exc:
        msg = str(exc) if isinstance(exc, (RuntimeError, ValueError)) else "读取或保存图片失败，请检查磁盘后重试。"
        with database() as db:
            db.execute("UPDATE items SET state='failed',error=? WHERE id=?", (msg[:300], item["id"]))
    return True


def worker():
    while True:
        wakeup.clear()
        if not process_one():
            wakeup.wait(15)


def filename(title):
    return "".join(c for c in title if c.isalnum() or c in " -_").strip() or "上镜效果"


@app.get("/api/items/<int:iid>/download")
def download(iid):
    with database() as db:
        row = db.execute("SELECT i.title,m.raw,m.mime FROM items i JOIN media m ON m.id=i.result WHERE i.id=?",
                         (iid,)).fetchone()
    if not row:
        abort(404)
    ext = {"image/png":"png","image/jpeg":"jpg","image/webp":"webp"}[row["mime"]]
    return send_file(io.BytesIO(row["raw"]), mimetype=row["mime"], as_attachment=True,
                     download_name=f"{filename(row['title'])}-{iid}.{ext}")


@app.get("/api/batches/<int:bid>/download")
def download_batch(bid):
    buf = io.BytesIO()
    with database() as db, zipfile.ZipFile(buf, "w") as archive:
        rows = db.execute("SELECT i.id,i.title,m.raw,m.mime FROM items i JOIN media m ON m.id=i.result WHERE batch=? ORDER BY i.id", (bid,))
        for row in rows:
            ext = {"image/png":"png","image/jpeg":"jpg","image/webp":"webp"}[row["mime"]]
            archive.writestr(f"{row['id']:03d}-{filename(row['title'])}.{ext}", row["raw"])
        if not archive.namelist():
            abort(404)
    buf.seek(0)
    return send_file(buf, mimetype="application/zip", as_attachment=True, download_name=f"上镜效果-{bid}.zip")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=int(os.environ.get("PORT", 8765)))
    parser.add_argument("--open", action="store_true")
    args = parser.parse_args()
    url = f"http://127.0.0.1:{args.port}"
    if args.open:
        try:
            import json
            with urlopen(url + "/api/health", timeout=.7) as response:
                running = json.load(response)
                if running.get("app") == "portrait-studio" and running.get("version") == 2:
                    webbrowser.open(url)
                    return
        except (ValueError, OSError):
            pass
    host = os.environ.get("STUDIO_BIND", "127.0.0.1")
    if host not in access.LOCAL_HOSTS and not PUBLIC_URL:
        raise SystemExit("对外监听需要 STUDIO_PUBLIC_URL 和 HTTPS 反向代理。")
    access.credentials()
    server = create_server(app, host=host, port=args.port, threads=6, max_request_body_size=128*1024*1024)
    initialize()
    threading.Thread(target=worker, daemon=True).start()
    if args.open:
        webbrowser.open(url)
    server.run()


if __name__ == "__main__":
    main()
