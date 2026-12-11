import os, sqlite3, secrets, time
from functools import wraps
from flask import Flask, render_template, request, jsonify, session, g
from werkzeug.security import generate_password_hash, check_password_hash
from werkzeug.middleware.proxy_fix import ProxyFix

BASE = os.path.dirname(os.path.abspath(__file__))
DB_PATH = os.environ.get("DATABASE_PATH", os.path.join(BASE, "farm.db"))
app = Flask(__name__)
app.secret_key = os.environ.get("FLASK_SECRET_KEY") or secrets.token_urlsafe(48)
app.config.update(
    SESSION_COOKIE_HTTPONLY=True,
    SESSION_COOKIE_SAMESITE="Lax",
    SESSION_COOKIE_SECURE=os.environ.get("COOKIE_SECURE", "0") == "1",
    PERMANENT_SESSION_LIFETIME=60 * 60 * 8,
    MAX_CONTENT_LENGTH=32 * 1024,
)
if os.environ.get("TRUST_PROXY") == "1":
    app.wsgi_app = ProxyFix(app.wsgi_app, x_for=1, x_proto=1, x_host=1)

def db():
    if "db" not in g:
        g.db = sqlite3.connect(DB_PATH)
        g.db.row_factory = sqlite3.Row
        g.db.execute("PRAGMA foreign_keys=ON")
    return g.db

@app.teardown_appcontext
def close_db(_):
    conn = g.pop("db", None)
    if conn is not None:
        conn.close()

def init_db():
    conn = sqlite3.connect(DB_PATH)
    conn.execute("PRAGMA foreign_keys=ON")
    conn.executescript("""
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'user',
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS credentials (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      platform TEXT NOT NULL CHECK(platform IN ('qq','wechat')),
      label TEXT NOT NULL DEFAULT '',
      ciphertext TEXT NOT NULL,
      salt TEXT NOT NULL,
      nonce TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      expires_at INTEGER,
      UNIQUE(user_id, platform)
    );
    CREATE TABLE IF NOT EXISTS auth_status (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      platform TEXT NOT NULL CHECK(platform IN ('qq','wechat')),
      status TEXT NOT NULL DEFAULT 'not_connected',
      account_label TEXT NOT NULL DEFAULT '',
      updated_at INTEGER NOT NULL,
      PRIMARY KEY(user_id, platform)
    );
    """)
    conn.commit()
    conn.close()

@app.after_request
def headers(resp):
    resp.headers["X-Content-Type-Options"] = "nosniff"
    resp.headers["X-Frame-Options"] = "DENY"
    resp.headers["Referrer-Policy"] = "same-origin"
    resp.headers["Cache-Control"] = "no-store"
    resp.headers["Content-Security-Policy"] = (
        "default-src 'self'; style-src 'self'; script-src 'self'; "
        "connect-src 'self'; img-src 'self' data:; base-uri 'self'; "
        "form-action 'self'; frame-ancestors 'none'"
    )
    return resp

def login_required(fn):
    @wraps(fn)
    def wrapped(*args, **kwargs):
        if not session.get("user_id"):
            return jsonify(ok=False, message="请先登录"), 401
        return fn(*args, **kwargs)
    return wrapped

def admin_required(fn):
    @wraps(fn)
    def wrapped(*args, **kwargs):
        if not session.get("user_id"):
            return jsonify(ok=False, message="请先登录"), 401
        row = db().execute("SELECT role FROM users WHERE id=?", (session["user_id"],)).fetchone()
        if not row or row["role"] != "admin":
            return jsonify(ok=False, message="需要管理员权限"), 403
        return fn(*args, **kwargs)
    return wrapped

@app.get("/")
def index():
    return render_template("index.html")

@app.get("/api/me")
def me():
    if not session.get("user_id"):
        return jsonify(logged_in=False)
    row = db().execute("SELECT id,username,role FROM users WHERE id=?", (session["user_id"],)).fetchone()
    if not row:
        session.clear()
        return jsonify(logged_in=False)
    return jsonify(logged_in=True, user=dict(row))

@app.post("/api/register")
def register():
    data = request.get_json(silent=True) or {}
    username = (data.get("username") or "").strip()
    password = data.get("password") or ""
    if len(username) < 3 or len(username) > 32:
        return jsonify(ok=False, message="用户名长度须为 3–32 位"), 400
    if len(password) < 12:
        return jsonify(ok=False, message="密码至少 12 位"), 400
    conn = db()
    count = conn.execute("SELECT COUNT(*) n FROM users").fetchone()["n"]
    role = "admin" if count == 0 else "user"
    try:
        cur = conn.execute(
            "INSERT INTO users(username,password_hash,role,created_at) VALUES(?,?,?,?)",
            (username, generate_password_hash(password), role, int(time.time()))
        )
        uid = cur.lastrowid
        for platform in ("qq", "wechat"):
            conn.execute(
                "INSERT INTO auth_status(user_id,platform,status,updated_at) VALUES(?,?,?,?)",
                (uid, platform, "not_connected", int(time.time()))
            )
        conn.commit()
    except sqlite3.IntegrityError:
        return jsonify(ok=False, message="用户名已存在"), 409
    session.clear()
    session["user_id"] = uid
    session.permanent = True
    return jsonify(ok=True, role=role, message="注册成功")

@app.post("/api/login")
def login():
    data = request.get_json(silent=True) or {}
    username = (data.get("username") or "").strip()
    password = data.get("password") or ""
    row = db().execute("SELECT id,password_hash FROM users WHERE username=?", (username,)).fetchone()
    if not row or not check_password_hash(row["password_hash"], password):
        return jsonify(ok=False, message="用户名或密码错误"), 401
    session.clear()
    session["user_id"] = row["id"]
    session.permanent = True
    return jsonify(ok=True, message="登录成功")

@app.post("/api/logout")
def logout():
    session.clear()
    return jsonify(ok=True)

@app.get("/api/credentials")
@login_required
def list_credentials():
    rows = db().execute(
        "SELECT platform,label,created_at,updated_at,expires_at FROM credentials WHERE user_id=?",
        (session["user_id"],)
    ).fetchall()
    return jsonify(items=[dict(r) for r in rows])

@app.put("/api/credentials/<platform>")
@login_required
def save_credential(platform):
    if platform not in ("qq", "wechat"):
        return jsonify(ok=False, message="平台无效"), 400
    data = request.get_json(silent=True) or {}
    ciphertext = (data.get("ciphertext") or "").strip()
    salt = (data.get("salt") or "").strip()
    nonce = (data.get("nonce") or "").strip()
    label = (data.get("label") or "").strip()[:80]
    expires_at = data.get("expires_at")
    if not all((ciphertext, salt, nonce)):
        return jsonify(ok=False, message="缺少加密数据"), 400
    if len(ciphertext) > 12000 or len(salt) > 128 or len(nonce) > 128:
        return jsonify(ok=False, message="加密数据格式或长度无效"), 400
    now = int(time.time())
    conn = db()
    conn.execute("""
      INSERT INTO credentials(user_id,platform,label,ciphertext,salt,nonce,created_at,updated_at,expires_at)
      VALUES(?,?,?,?,?,?,?,?,?)
      ON CONFLICT(user_id,platform) DO UPDATE SET
        label=excluded.label,ciphertext=excluded.ciphertext,salt=excluded.salt,
        nonce=excluded.nonce,updated_at=excluded.updated_at,expires_at=excluded.expires_at
    """, (session["user_id"], platform, label, ciphertext, salt, nonce, now, now, expires_at))
    conn.execute("""
      UPDATE auth_status SET status='credential_saved', account_label=?, updated_at=?
      WHERE user_id=? AND platform=?
    """, (label, now, session["user_id"], platform))
    conn.commit()
    return jsonify(ok=True, message="加密凭证已保存。服务器仅保存密文，无法直接查看 Code。")

@app.get("/api/credentials/raw/<platform>")
@login_required
def get_own_credential_ciphertext(platform):
    if platform not in ("qq", "wechat"):
        return jsonify(ok=False, message="平台无效"), 400
    row = db().execute(
        "SELECT ciphertext,salt,nonce FROM credentials WHERE user_id=? AND platform=?",
        (session["user_id"], platform)
    ).fetchone()
    if not row:
        return jsonify(ok=False, message="没有保存该平台凭证"), 404
    return jsonify(dict(row))

@app.get("/api/admin/users")
@admin_required
def admin_users():
    rows = db().execute("""
      SELECT u.id,u.username,u.role,u.created_at,
        (SELECT COUNT(*) FROM credentials c WHERE c.user_id=u.id) AS saved_credentials
      FROM users u ORDER BY u.created_at DESC
    """).fetchall()
    return jsonify(users=[dict(r) for r in rows])

@app.get("/api/admin/status")
@admin_required
def admin_status():
    rows = db().execute("""
      SELECT u.username,s.platform,s.status,s.account_label,s.updated_at
      FROM auth_status s JOIN users u ON u.id=s.user_id
      ORDER BY s.updated_at DESC
    """).fetchall()
    return jsonify(items=[dict(r) for r in rows])

@app.get("/api/auth-config/<platform>")
@login_required
def auth_config(platform):
    if platform not in ("qq", "wechat"):
        return jsonify(ok=False, message="平台无效"), 404
    return jsonify(
        ok=True, configured=False,
        message="真实扫码授权接口尚未配置。请接入平台/农场服务方认可的 OAuth 或 SDK；当前不会伪造二维码。"
    )

@app.errorhandler(413)
def too_large(_):
    return jsonify(ok=False, message="请求内容过大"), 413

init_db()
if __name__ == "__main__":
    app.run(host=os.environ.get("HOST", "127.0.0.1"),
            port=int(os.environ.get("PORT", "5000")), debug=False)
