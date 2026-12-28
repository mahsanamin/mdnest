#!/usr/bin/env bash
#
# Access follows a rename or a move (T-201), in team mode
# ────────────────────────────────────────────────────────────────────────
# Access is a database row that names a path, so everything that changes a
# path can lock people out or let the wrong people in. This runs it for real:
# Postgres, the backend built from the working tree, real people and a group,
# and the CLI. Files are changed through "docker exec" where a test means a
# change on the disk: a change made on a Mac can reach the container late.
#
# Usage:  tests/e2e-access-follows-multi.sh
# Needs:  docker, curl, python3. Exit 0 if every check passes.

set -uo pipefail
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT" || exit 1

# shellcheck source=tests/lib/e2e-images.sh
. "$REPO_ROOT/tests/lib/e2e-images.sh"
BUILD_LOGS="$(mktemp -d "${TMPDIR:-/tmp}/mdnest-e2e-build.XXXXXX")"
SFX="$$"
NET="mdnest-e2e-follow-net-$SFX"
PG="mdnest-e2e-follow-pg-$SFX"
BE="mdnest-e2e-follow-be-$SFX"
# Under the repo, not /tmp: the Docker VM may not see the host's temp dir.
NOTES_DIR="$(e2e_notes_dir "$REPO_ROOT")"

fail() { printf '\033[31m✗ %s\033[0m\n' "$1"; }
pass() { printf '\033[32m✓ %s\033[0m\n' "$1"; }

cleanup() {
  rm -rf "$BUILD_LOGS"
  docker rm -f -v "$BE" "$PG" >/dev/null 2>&1 || true
  docker network rm "$NET" >/dev/null 2>&1 || true
  e2e_rm_dirs "$NOTES_DIR"
}
trap cleanup EXIT

command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1 || { fail "docker is required"; exit 2; }
command -v python3 >/dev/null 2>&1 || { fail "python3 is required"; exit 2; }

echo "▶ building the backend from the working tree"
IMAGE="$(e2e_backend_image "$REPO_ROOT" "$BUILD_LOGS")" || { fail "build failed"; exit 1; }

mkdir -p "$NOTES_DIR/alpha" "$NOTES_DIR/beta"
chmod -R a+rwX "$NOTES_DIR"

docker network create "$NET" >/dev/null
docker run -d --name "$PG" --network "$NET" -e POSTGRES_USER=mdnest -e POSTGRES_PASSWORD=pw -e POSTGRES_DB=mdnest postgres:16-alpine >/dev/null
for _ in $(seq 1 30); do docker exec "$PG" pg_isready -U mdnest >/dev/null 2>&1 && break; sleep 1; done

docker run -d --name "$BE" --network "$NET" \
  -e AUTH_MODE=multi -e POSTGRES_HOST="$PG" -e POSTGRES_PASSWORD=pw \
  -e MDNEST_USER=admin -e MDNEST_PASSWORD=adminpass123 -e MDNEST_JWT_SECRET=e2e-multi-secret \
  -e ENABLE_AGENTS=true -e ENABLE_NOTES_FIRST=true \
  -e NOTES_DIR=/notes -e FRONTEND_ORIGIN=http://localhost \
  -v "$NOTES_DIR:/notes" -p 127.0.0.1:0:8080 "$IMAGE" >/dev/null
PORT="$(docker port "$BE" 8080/tcp | head -1 | sed 's/.*://')"
BASE="http://127.0.0.1:$PORT"
for _ in $(seq 1 40); do curl -fsS "$BASE/api/config" >/dev/null 2>&1 && break; sleep 1; done
curl -fsS "$BASE/api/config" >/dev/null 2>&1 || { fail "backend never became healthy"; docker logs "$BE" | tail -30; exit 1; }
pass "multi-mode backend up at $BASE"

BASE="$BASE" BE="$BE" python3 - <<'PY'
import json, os, shutil, subprocess, sys, tempfile, urllib.error, urllib.parse, urllib.request

BASE, BE = os.environ["BASE"], os.environ["BE"]
passed = failed = 0

def check(name, cond, extra=""):
    global passed, failed
    if cond:
        passed += 1; print(f"  \033[32mPASS\033[0m {name}")
    else:
        failed += 1; print(f"  \033[31mFAIL\033[0m {name}  {extra}")

def call(method, path, token=None, body=None, raw=False):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(BASE + path, data=data, method=method)
    if data is not None:
        req.add_header("Content-Type", "application/json")
    if token:
        req.add_header("Authorization", "Bearer " + token)
    try:
        with urllib.request.urlopen(req) as r:
            b = r.read(); code = r.status
    except urllib.error.HTTPError as e:
        b = e.read(); code = e.code
    if raw:
        return code, b
    try:
        return code, json.loads(b or b"null")
    except ValueError:
        return code, b.decode(errors="replace")

def login(user, pw):
    code, r = call("POST", "/api/auth/login", body={"username": user, "password": pw})
    if isinstance(r, dict) and r.get("status") == "change_password_required":
        code, r = call("POST", "/api/auth/change-password-forced", body={"tempToken": r["tempToken"], "newPassword": pw + "X"})
    assert isinstance(r, dict) and r.get("token"), f"login {user}: {code} {r}"
    return r["token"]

def xfer(token, mode, fns, fp, tns, tp, dry=False):
    return call("POST", "/api/transfer" + ("?dryRun=1" if dry else ""), token,
                {"mode": mode, "from": {"ns": fns, "path": fp}, "to": {"ns": tns, "path": tp}})

admin = login("admin", "adminpass123")
users = {}
q = urllib.parse.quote

def box(script):
    x = subprocess.run(["docker", "exec", BE, "sh", "-c", script], capture_output=True, text=True, stdin=subprocess.DEVNULL)
    assert x.returncode == 0, x.stderr
    return x.stdout

def ok(answer):
    assert 200 <= answer[0] < 300, answer
    return answer[1]

for name, role in (("felix", "collaborator"), ("nora", "collaborator"), ("sami", "collaborator"), ("gita", "collaborator"), ("wes", "collaborator"), ("wendy", "admin")):
    body = {"email": f"{name}@e2e.local", "username": name, "password": name + "pass12345", "role": role}
    if role == "admin":
        body["namespace"] = "alpha"
    ok(call("POST", "/api/admin/invite", admin, body))
ids = {u["username"]: u["id"] for u in ok(call("GET", "/api/admin/users", admin))}
T = {n: login(n, n + "pass12345") for n in ("felix", "nora", "sami", "gita", "wes", "wendy")}
gid = ok(call("POST", "/api/admin/groups", admin, {"name": "gardeners", "description": ""}))["id"]
ok(call("POST", "/api/admin/groups/members", admin, {"group_id": gid, "user_id": ids["gita"]}))

def grant(n, ns, p, perm="write"):
    return ok(call("POST", "/api/admin/grants", admin, {"user_id": ids[n], "namespace": ns, "path": p, "permission": perm}))

def ggrant(ns, p, perm="read"):
    ok(call("POST", "/api/admin/groups/grants", admin, {"group_id": gid, "namespace": ns, "path": p, "permission": perm}))

grant("wes", "alpha", "/")
grant("wes", "beta", "/")

def make(ns, *files):
    for f in files:
        ok(call("POST", f"/api/note?ns={ns}&path={q(f)}", T["wes"]))

def fresh():
    for g in ok(call("GET", "/api/admin/grants", admin)):
        if g["path"] != "/":
            ok(call("DELETE", f"/api/admin/grants?id={g['id']}", admin))
    for g in ok(call("GET", f"/api/admin/groups/grants?group_id={gid}", admin)) or []:
        ok(call("DELETE", f"/api/admin/groups/grants?id={g['id']}", admin))
    box("rm -rf /notes/alpha/* /notes/beta/*; mkdir -p /notes/alpha/Team")
    make("alpha", "Garden/Herbs.md", "Garden/Beds/Roses.md")
    grant("felix", "alpha", "/Garden")
    grant("nora", "alpha", "/Garden/Herbs.md", "read")
    grant("sami", "alpha", "/Garden/Beds", "read")
    ggrant("alpha", "/Garden")

def read(n, ns, p):
    return call("GET", f"/api/note?ns={ns}&path={q(p)}", T[n], raw=True)[0]

def who(ns, base):
    """felix has the folder, nora one note, sami a folder in it, gita is in the group."""
    return [read("felix", ns, base + "/Herbs.md"), read("nora", ns, base + "/Herbs.md"), read("sami", ns, base + "/Beds/Roses.md"), read("gita", ns, base + "/Herbs.md")]

def move(n, a, b):
    return call("POST", f"/api/move?ns=alpha&from={q(a)}&to={q(b)}", T[n])

ALL, NONE = [200] * 4, [403] * 4

print("── rename and move inside a workspace")
fresh()
check("before: all four can read", who("alpha", "Garden") == ALL)
before = [g for g in ok(call("GET", "/api/admin/grants", admin)) if g["path"] == "/Garden"][0]
c, r = move("wendy", "Garden", "Garden 2026")
check("after a rename all four can read at the new name", c == 200 and who("alpha", "Garden 2026") == ALL, f"{c} {r} {who('alpha', 'Garden 2026')}")
after = [g for g in ok(call("GET", "/api/admin/grants", admin)) if g["path"] == "/Garden 2026"]
check("it is the same grant with a new path", after and {**after[0], "path": 0} == {**before, "path": 0}, f"{before} {after}")
make("alpha", "Garden/Herbs.md", "Garden/Beds/Roses.md")
check("a new folder with the old name is not open to them", who("alpha", "Garden") == NONE, who("alpha", "Garden"))

fresh()
c, r = xfer(T["wendy"], "move", "alpha", "Garden", "alpha", "Team/Garden")
check("move into another folder", c == 200 and who("alpha", "Team/Garden") == ALL, f"{c} {r}")
c, r = move("felix", "Team/Garden/Herbs.md", "Team/Garden/Spices.md")
check("nora's note is renamed by felix, and she can still read it", c == 200 and read("nora", "alpha", "Team/Garden/Spices.md") == 200, f"{c} {r}")
move("wendy", "Team/Garden/Beds", "Team/Garden/Plots")
check("a folder below is renamed, sami and felix can still read it", [read(n, "alpha", "Team/Garden/Plots/Roses.md") for n in ("sami", "felix")] == [200, 200])

fresh()
c, r = move("wendy", "Garden", "garden")
check("a rename that changes only letter case", c == 200 and who("alpha", "garden") == ALL, f"{c} {r} {who('alpha', 'garden')}")

print("── a name with access left over")
def payroll():
    fresh()
    ok(call("DELETE", "/api/note?ns=alpha&path=Garden", T["wendy"]))
    make("alpha", "Payroll/Herbs.md", "Payroll/Beds/Roses.md")

payroll()
check("nobody can read Payroll", who("alpha", "Payroll") == NONE)
c, r = move("wendy", "Payroll", "Garden")
check("renamed onto a name with access left over, it stays closed", c == 200 and who("alpha", "Garden") == NONE, f"{c} {r} {who('alpha', 'Garden')}")
logs = subprocess.run(["docker", "logs", BE], capture_output=True, text=True, stdin=subprocess.DEVNULL)
line = [l for l in (logs.stdout + logs.stderr).splitlines() if "access removed" in l and '"felix"' in l and '"/Garden"' in l]
check("the server log says whose access was removed, and by whom", line and '"wendy"' in line[-1], line)
payroll()
c, r = xfer(T["wendy"], "copy", "alpha", "Payroll", "alpha", "Garden")
check("a copy onto such a name stays closed", c == 200 and who("alpha", "Garden") == NONE, f"{c} {r}")

print("── copy, delete and restore")
fresh()
xfer(T["wendy"], "copy", "alpha", "Garden", "alpha", "Garden copy")
check("a copy takes no access with it, the original keeps it", who("alpha", "Garden copy") == NONE and who("alpha", "Garden") == ALL)
ok(call("DELETE", "/api/note?ns=alpha&path=Garden", T["wendy"]))
make("alpha", "Garden/Herbs.md", "Garden/Beds/Roses.md")
check("deleted and put back, access is back too", who("alpha", "Garden") == ALL)

print("── another workspace")
fresh()
grant("nora", "beta", "/", "read")
c, r = xfer(T["wes"], "move", "alpha", "Garden", "beta", "Garden", dry=True)
check("the dry run counts who loses access, without names", c == 200 and r["accessLost"] == {"people": 2, "groups": 1}, f"{c} {r}")
c, r = xfer(T["wes"], "move", "alpha", "Garden", "beta", "Garden")
check("access does not follow, nora has her own there", c == 200 and who("beta", "Garden") == [403, 200, 403, 403], f"{c} {r} {who('beta', 'Garden')}")
make("alpha", "Garden/Herbs.md", "Garden/Beds/Roses.md")
check("a new folder with the old name is not open to them", who("alpha", "Garden") == NONE, who("alpha", "Garden"))
for g in ok(call("GET", "/api/admin/grants", admin)):
    if g["namespace"] == "beta" and g["user_id"] == ids["nora"]:
        ok(call("DELETE", f"/api/admin/grants?id={g['id']}", admin))

print("── something made where people already have access")
fresh()
ok(call("DELETE", "/api/note?ns=alpha&path=Garden", T["wendy"]))
c, r = call("POST", "/api/folder?ns=alpha&path=Garden", T["wes"])
check("wes is told how many, not who", c == 201 and r.get("existingAccess") == {"people": 3, "groups": 1}, f"{c} {r}")
box("rm -rf /notes/alpha/Garden")
c, r = call("POST", "/api/note?ns=alpha&path=Garden/New.md", T["wendy"])
e = r.get("existingAccess") or {}
check("an admin sees who, for a note in a folder that is gone", c == 201 and e.get("names") == ["felix"] and e.get("groupNames") == ["gardeners"] and e.get("path") == "/Garden", f"{c} {r}")
c, r = call("POST", "/api/note?ns=alpha&path=Garden/Second.md", T["wendy"])
check("nothing is said for the next note in it", c == 201 and "existingAccess" not in r, f"{c} {r}")

print("── a private chat in the folder")
fresh()
ok(call("POST", "/api/chat/convert?ns=alpha&path=" + q("Garden/plan.md") + "&private=1", T["felix"]))
ok(call("POST", "/api/chat/members?ns=alpha&path=" + q("Garden/plan.md"), T["felix"], {"userId": ids["wendy"]}))
move("wendy", "Garden", "Garden 2026")
check("its members can still open it, the group still cannot", [read(n, "alpha", "Garden 2026/plan.md") for n in ("felix", "wendy", "gita")] == [200, 200, 403], [read(n, "alpha", "Garden 2026/plan.md") for n in ("felix", "wendy", "gita")])

print("── access given on a path that ends in a slash (T-183)")
def clean():
    fresh()
    for g in ok(call("GET", "/api/admin/grants", admin)):
        if g["path"] != "/":
            ok(call("DELETE", f"/api/admin/grants?id={g['id']}", admin))
    for g in ok(call("GET", f"/api/admin/groups/grants?group_id={gid}", admin)) or []:
        ok(call("DELETE", f"/api/admin/groups/grants?id={g['id']}", admin))
    make("alpha", "Attic/Box.md")
clean()
check("before: felix and gita can read nothing", [read(n, "alpha", "Garden/Herbs.md") for n in ("felix", "gita")] == [403, 403])
g = grant("felix", "alpha", "/Garden/")
ggrant("alpha", "Garden/")
check("it is stored without the slash", g["path"] == "/Garden" and [x["path"] for x in ok(call("GET", f"/api/admin/groups/grants?group_id={gid}", admin))] == ["/Garden"], g)
check("the person and the group can open the folder", [read(n, "alpha", "Garden/Herbs.md") for n in ("felix", "gita")] == [200, 200])
check("and nothing beside it", [read(n, "alpha", "Attic/Box.md") for n in ("felix", "gita")] == [403, 403])
clean()
for p in ("//", "/Garden/..", "/.git/"):
    a = call("POST", "/api/admin/grants", admin, {"user_id": ids["felix"], "namespace": "alpha", "path": p, "permission": "write"})
    b = call("POST", "/api/admin/groups/grants", admin, {"group_id": gid, "namespace": "alpha", "path": p, "permission": "write"})
    check(f"{p} is refused with a reason, for a person and a group", [a[0], b[0]] == [400, 400] and "folder or a note" in a[1]["error"] and "folder or a note" in b[1]["error"], f"{a} {b}")
check("and opened nothing", [read(n, "alpha", "Attic/Box.md") for n in ("felix", "gita")] == [403, 403])

print("── the CLI")
home = tempfile.mkdtemp()
def cli(*args, stdin=""):
    x = subprocess.run(["./mdnest", *args], env={**os.environ, "HOME": home}, capture_output=True, text=True, input=stdin)
    return x.returncode, x.stdout, x.stderr
try:
    tok = ok(call("POST", "/api/auth/tokens", T["wes"], {"name": "cli"}))["token"]
    login_out = cli("login", "@follow", BASE, tok)
    check("the CLI signs in", login_out[0] == 0, login_out)
    fresh()
    out = cli("move", "@follow/alpha/Garden", "Garden 2027")
    check("mdnest move keeps everyone's access", out[0] == 0 and who("alpha", "Garden 2027") == ALL, f"{out} {who('alpha', 'Garden 2027')}")
    ok(call("DELETE", "/api/note?ns=alpha&path=" + q("Garden 2027"), T["wendy"]))
    out = cli("create", "@follow/alpha/Garden 2027/Diary.md", "-", stdin="mine\n")
    check("mdnest create says who already has access, on stderr", out[0] == 0 and "Note: 1 person and 1 group already have access" in out[2] and "Note:" not in out[1], out)
finally:
    shutil.rmtree(home)

print(f"\n{passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
PY
