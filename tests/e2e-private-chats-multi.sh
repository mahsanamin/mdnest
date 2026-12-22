#!/usr/bin/env bash
#
# Private chats against a real Postgres (issue #127)
# ───────────────────────────────────────────────────
# routes_chat_members_test.go pins every route against an in-memory member
# store. This runs the real one: the chat_members migration, the folder-prefix
# SQL a move and a copy use, the row lock that keeps a chat from losing its
# last member, and what happens to a chat when its only member's account is
# deleted. Postgres, the backend built from the working tree, real users.
#
# Usage:  tests/e2e-private-chats-multi.sh
# Needs:  docker, curl, python3. Exit 0 if every check passes.

set -uo pipefail
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT" || exit 1

# shellcheck source=tests/lib/e2e-images.sh
. "$REPO_ROOT/tests/lib/e2e-images.sh"
BUILD_LOGS="$(mktemp -d "${TMPDIR:-/tmp}/mdnest-e2e-build.XXXXXX")"
SFX="$$"
NET="mdnest-e2e-chat-net-$SFX"
PG="mdnest-e2e-chat-pg-$SFX"
BE="mdnest-e2e-chat-be-$SFX"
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

# Seed: one namespace with a chat folder, one empty one to copy into.
mkdir -p "$NOTES_DIR"/alpha/Chats/Deep "$NOTES_DIR"/beta
printf -- '---\nmdnest-chat: true\ntitle: Room\n---\n' > "$NOTES_DIR/alpha/Chats/room.md"
printf -- '---\nmdnest-chat: true\ntitle: Deep\n---\n' > "$NOTES_DIR/alpha/Chats/Deep/inner.md"
printf -- '---\nmdnest-chat: true\ntitle: Other\n---\n' > "$NOTES_DIR/alpha/Chats_x.md"
mkdir -p "$NOTES_DIR/alpha/Legacy"
printf -- '---\nmdnest-chat: true\ntitle: Legacy\n---\nLEGACY-SECRET\n' > "$NOTES_DIR/alpha/Legacy/Room.md"
chmod -R a+rwX "$NOTES_DIR"

docker network create "$NET" >/dev/null
docker run -d --name "$PG" --network "$NET" -e POSTGRES_USER=mdnest -e POSTGRES_PASSWORD=pw -e POSTGRES_DB=mdnest postgres:16-alpine >/dev/null
for _ in $(seq 1 30); do docker exec "$PG" pg_isready -U mdnest >/dev/null 2>&1 && break; sleep 1; done

docker run -d --name "$BE" --network "$NET" \
  -e AUTH_MODE=multi -e POSTGRES_HOST="$PG" -e POSTGRES_PASSWORD=pw \
  -e MDNEST_USER=admin -e MDNEST_PASSWORD=adminpass123 -e MDNEST_JWT_SECRET=e2e-multi-secret \
  -e NOTES_DIR=/notes -e ENABLE_AGENTS=true -e ENABLE_NOTES_FIRST=true -e FRONTEND_ORIGIN=http://localhost -e OIDC_GROUPS_CLAIM=groups -e API_TOKEN_GROUPS_MAX_AGE=1080h \
  -v "$NOTES_DIR:/notes" -p 127.0.0.1:0:8080 "$IMAGE" >/dev/null
PORT="$(docker port "$BE" 8080/tcp | head -1 | sed 's/.*://')"
BASE="http://127.0.0.1:$PORT"
for _ in $(seq 1 40); do curl -fsS "$BASE/api/config" >/dev/null 2>&1 && break; sleep 1; done
curl -fsS "$BASE/api/config" >/dev/null 2>&1 || { fail "backend never became healthy"; docker logs "$BE" | tail -30; exit 1; }
pass "multi-mode backend up at $BASE"

# Migration 018: the first develop build of this feature stored keys as
# spelled. Seed such a row, run 018 again, and check it was lowered (the
# Python checks below then confirm that chat is still closed).
docker exec "$PG" psql -q -U mdnest -d mdnest -c \
  "INSERT INTO chat_members (namespace, path, user_id) VALUES ('alpha', '/Legacy/Room.md', 999999), ('alpha', '/Équipe/Salle.md', 999999); DELETE FROM schema_migrations WHERE name = '018_chat_members_lowercase_paths';" >/dev/null
docker restart "$BE" >/dev/null
# A restart publishes the port anew, on a new random host port.
PORT="$(docker port "$BE" 8080/tcp | head -1 | sed 's/.*://')"
BASE="http://127.0.0.1:$PORT"
for _ in $(seq 1 40); do curl -fsS "$BASE/api/config" >/dev/null 2>&1 && break; sleep 1; done
LEGACY_KEYS="$(docker exec "$PG" psql -tA -U mdnest -d mdnest -c "SELECT path FROM chat_members WHERE namespace = 'alpha' ORDER BY path" | tr '\n' ' ')"
# The non-ASCII key is lowered by Go (strings.ToLower), the way the
# checker looks it up, not by Postgres lower().
if [ "$LEGACY_KEYS" = "/legacy/room.md /équipe/salle.md " ]; then
  pass "migration 018 + the Go pass lowered existing mixed-case keys"
else
  fail "migration 018: keys are [$LEGACY_KEYS]"; exit 1
fi

BASE="$BASE" NOTES="$NOTES_DIR" PG="$PG" python3 - <<'PY'
import json, os, subprocess, sys, threading, urllib.request, urllib.error

BASE, NOTES = os.environ["BASE"], os.environ["NOTES"]
passed = failed = 0

def check(name, cond, extra=""):
    global passed, failed
    if cond:
        passed += 1; print(f"  \033[32mPASS\033[0m {name}")
    else:
        failed += 1; print(f"  \033[31mFAIL\033[0m {name}  {extra}")

def call(method, path, token=None, body=None, text=None):
    data, ctype = None, None
    if body is not None:
        data, ctype = json.dumps(body).encode(), "application/json"
    elif text is not None:
        data, ctype = text.encode(), "text/plain"
    req = urllib.request.Request(BASE + path, data=data, method=method)
    if ctype:
        req.add_header("Content-Type", ctype)
    if token:
        req.add_header("Authorization", "Bearer " + token)
    try:
        with urllib.request.urlopen(req) as r:
            b = r.read(); code = r.status
    except urllib.error.HTTPError as e:
        b = e.read(); code = e.code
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

admin = login("admin", "adminpass123")
for name in ("owen", "mia", "nate"):
    code, r = call("POST", "/api/admin/invite", admin, {"email": f"{name}@e2e.local", "username": name, "password": name + "pass123", "role": "collaborator"})
    assert code in (200, 201), f"invite {name}: {code} {r}"
code, all_users = call("GET", "/api/admin/users", admin)
ids = {u["username"]: u["id"] for u in (all_users if isinstance(all_users, list) else all_users.get("users", []))}
for name in ("owen", "mia", "nate"):
    for ns in ("alpha", "beta"):
        code, r = call("POST", "/api/admin/grants", admin, {"user_id": ids[name], "namespace": ns, "path": "/", "permission": "write"})
        assert code in (200, 201), f"grant: {code} {r}"
owen, mia, nate = login("owen", "owenpass123"), login("mia", "miapass123"), login("nate", "natepass123")
# Making an existing open chat private is for a namespace admin. The role is
# read from the token, so owen signs in again after the promotion.
code, r = call("POST", "/api/admin/namespace-admins", admin, {"user_id": ids["owen"], "namespace": "alpha"})
assert code in (200, 201), f"promote owen: {code} {r}"
owen = login("owen", "owenpass123X")


def members(tok, ns, path):
    return call("GET", f"/api/chat/members?ns={ns}&path={path}", tok)

def can_read(tok, ns, path):
    return call("GET", f"/api/note?ns={ns}&path={path}", tok)[0] == 200

print("── a chat stored before keys were lowercased stays private")
check("Legacy/Room.md (key migrated by 018) is closed to nate", not can_read(nate, "alpha", "Legacy/Room.md"))

print("── making an existing chat private needs a namespace admin")
code, r = call("POST", "/api/chat/members?ns=alpha&path=Chats_x.md", nate, {"userId": ids["mia"]})
check("nate (collaborator) cannot make an open chat private", code == 403 and can_read(owen, "alpha", "Chats_x.md"), f"{code} {r}")
code, r = call("POST", "/api/chat/members?ns=alpha&path=Chats/room.md", nate, {"userId": 999999})
check("inviting an account outside the workspace is a uniform 404", code in (403, 404), f"{code} {r}")

print("── making chats private, inviting, removing")
code, r = call("POST", "/api/chat/members?ns=alpha&path=Chats/room.md", owen, {"userId": ids["mia"]})
check("owen makes room.md private with mia", code == 200 and {m["username"] for m in r["members"]} == {"owen", "mia"}, f"{code} {r}")
check("nate (write on the whole namespace) is refused", not can_read(nate, "alpha", "Chats/room.md"))
code, r = call("GET", "/api/chats", nate)
check("nate's chat list leaves it out", code == 200 and all(c["path"] != "Chats/room.md" for c in r["chats"]), str(r))
call("POST", "/api/chat/members?ns=alpha&path=Chats/Deep/inner.md", owen)
check("a chat in a subfolder is private too", not can_read(nate, "alpha", "Chats/Deep/inner.md"))
check("a sibling whose name shares the prefix stays open", can_read(nate, "alpha", "Chats_x.md"))

code, r = call("POST", "/api/chat/members?ns=alpha&path=Chats/room.md", mia, {"userId": ids["nate"]})
check("mia invites nate and he reads the history at once", code == 200 and can_read(nate, "alpha", "Chats/room.md"), f"{code} {r}")
code, r = call("DELETE", f"/api/chat/members?ns=alpha&path=Chats/room.md&userId={ids['nate']}", owen)
check("owen removes nate and he is refused at once", code == 200 and not can_read(nate, "alpha", "Chats/room.md"), f"{code} {r}")

print("── the last member cannot be removed, even by two racing requests")
# owen and mia remove each other at the same moment: without the row lock
# both deletes see two members and both succeed, leaving nobody.
results = {}
def rm(who, tok, target):
    results[who] = call("DELETE", f"/api/chat/members?ns=alpha&path=Chats/room.md&userId={ids[target]}", tok)[0]
if True:
    t1 = threading.Thread(target=rm, args=("owen", owen, "mia"))
    t2 = threading.Thread(target=rm, args=("mia", mia, "owen"))
    t1.start(); t2.start(); t1.join(); t2.join()
code, r = members(owen, "alpha", "Chats/room.md")
if code != 200:
    code, r = members(mia, "alpha", "Chats/room.md")
left = [m["username"] for m in r.get("members", [])] if isinstance(r, dict) else []
check("exactly one member is left", len(left) == 1, f"results={results} left={left}")
check("one removal won, the other got 409 or 403", sorted(results.values()) in ([200, 403], [200, 409]), str(results))
survivor = owen if left == ["owen"] else mia
if left != ["owen"]:
    call("POST", "/api/chat/members?ns=alpha&path=Chats/room.md", mia, {"userId": ids["owen"]})
call("POST", "/api/chat/members?ns=alpha&path=Chats/room.md", owen, {"userId": ids["mia"]})

print("── membership follows moves and copies (the prefix SQL)")
code, r = call("POST", "/api/move?ns=alpha&from=Chats&to=Rooms", owen)
check("owen moves the folder", code == 200, f"{code} {r}")
check("room.md is still private after the folder move", not can_read(nate, "alpha", "Rooms/room.md") and can_read(mia, "alpha", "Rooms/room.md"))
check("Deep/inner.md is still private after the folder move", not can_read(nate, "alpha", "Rooms/Deep/inner.md"))
check("Chats_x.md was not caught by the prefix", can_read(nate, "alpha", "Chats_x.md"))
code, r = call("POST", "/api/transfer", owen, {"mode": "copy", "from": {"ns": "alpha", "path": "Rooms"}, "to": {"ns": "beta", "path": "Copied"}})
check("owen copies the folder to beta", code == 200, f"{code} {r}")
check("the copy is private to the same people", not can_read(nate, "beta", "Copied/room.md") and can_read(mia, "beta", "Copied/room.md"))
code, r = members(owen, "beta", "Copied/room.md")
check("the copy lists the same members", code == 200 and {m["username"] for m in r["members"]} == {"owen", "mia"}, str(r))
code, r = call("POST", "/api/transfer", nate, {"mode": "copy", "from": {"ns": "alpha", "path": "Rooms"}, "to": {"ns": "beta", "path": "Stolen"}})
check("nate cannot copy a folder holding a chat he is not in", code == 403 and not os.path.exists(os.path.join(NOTES, "beta/Stolen")), f"{code} {r}")
code, r = call("DELETE", "/api/note?ns=alpha&path=Rooms", nate)
check("nate cannot delete that folder", code == 403 and os.path.exists(os.path.join(NOTES, "alpha/Rooms/room.md")), f"{code} {r}")
check("the old path stays closed after the move (its git history is served there)", call("GET", "/api/note/history?ns=alpha&path=Chats/room.md", nate)[0] == 403)

print("── a failed move restores exactly what it replaced")
call("POST", "/api/note?ns=alpha&path=Notes/n.md", nate, text="nate's note")
code, r = call("POST", "/api/move?ns=alpha&from=Notes/n.md&to=Rooms", nate)
check("nate's move onto the existing folder fails", code >= 400, f"{code} {r}")
check("and the private chat in that folder is still closed to him", not can_read(nate, "alpha", "Rooms/room.md"))
check("and still open to its members", can_read(mia, "alpha", "Rooms/room.md"))
code, r = call("POST", "/api/chat/convert?ns=alpha&path=Notes/n.md&private=1", owen)
check("private=1 cannot take over an existing note", code == 409 and can_read(nate, "alpha", "Notes/n.md"), f"{code} {r}")

print("── moving a chat onto an old path replaces the list left there")
code, r = call("POST", "/api/chat/convert?ns=alpha&path=Rooms/fresh.md&private=1", owen)
check("owen creates a private chat", code == 201, f"{code} {r}")
code, r = call("POST", "/api/move?ns=alpha&from=Rooms/fresh.md&to=Chats/room.md", owen)
check("owen moves it onto room.md's old path", code == 200, f"{code} {r}")
code, r = members(owen, "alpha", "Chats/room.md")
check("only the moved chat's members are there now", code == 200 and [m["username"] for m in r["members"]] == ["owen"], str(r))

print("── letter case, and a removed member racing to add themselves back")
check("another spelling of the path is refused too", call("GET", "/api/note?ns=alpha&path=ROOMS/ROOM.md", nate)[0] == 403)
code, r = call("POST", "/api/chat/members?ns=alpha&path=Rooms/room.md", owen, {"userId": ids["nate"]})
lost = 0
for _ in range(15):
    call("POST", "/api/chat/members?ns=alpha&path=Rooms/room.md", owen, {"userId": ids["nate"]})
    stop = threading.Event()
    def spam():
        while not stop.is_set():
            call("POST", "/api/chat/members?ns=alpha&path=Rooms/room.md", nate, {})
    th = [threading.Thread(target=spam) for _ in range(3)]
    for t in th: t.start()
    call("DELETE", f"/api/chat/members?ns=alpha&path=Rooms/room.md&userId={ids['nate']}", owen)
    stop.set()
    for t in th: t.join()
    _, r = members(owen, "alpha", "Rooms/room.md")
    if any(m["username"] == "nate" for m in r["members"]):
        lost += 1
check("a removed member never stays on the list (15 rounds)", lost == 0, f"re-added in {lost} rounds")

print("── people with access through an access group can be added to a chat")
# gina reaches alpha only as a user member of a group; ivan only through an IdP
# group, known from his recorded IdP groups (user_oidc_groups). zed has no
# access to alpha at all. None of them holds a direct grant.
for name in ("gina", "ivan", "zed"):
    code, r = call("POST", "/api/admin/invite", admin, {"email": f"{name}@e2e.local", "username": name, "password": name + "pass123", "role": "collaborator"})
    assert code in (200, 201), f"invite {name}: {code} {r}"
code, all_users = call("GET", "/api/admin/users", admin)
ids = {u["username"]: u["id"] for u in (all_users if isinstance(all_users, list) else all_users.get("users", []))}
code, grp = call("POST", "/api/admin/groups", admin, {"name": "alpha-team", "description": ""})
assert code in (200, 201), f"group: {code} {grp}"
for body in ({"group_id": grp["id"], "user_id": ids["gina"]}, {"group_id": grp["id"], "oidc_group": "idp-alpha", "oidc_label": "Alpha"}):
    code, r = call("POST", "/api/admin/groups/members", admin, body)
    assert code in (200, 201, 204), f"group member: {code} {r}"
code, r = call("POST", "/api/admin/groups/grants", admin, {"group_id": grp["id"], "namespace": "alpha", "path": "/", "permission": "write"})
assert code in (200, 201, 204), f"group grant: {code} {r}"
subprocess.run(["docker", "exec", os.environ["PG"], "psql", "-q", "-U", "mdnest", "-d", "mdnest", "-c",
                f"INSERT INTO user_oidc_groups (user_id, groups) VALUES ({ids['ivan']}, ARRAY['idp-alpha'])"], check=True, stdout=subprocess.DEVNULL)
code, r = call("GET", "/api/namespace/users?ns=alpha", owen)
names = {u["username"] for u in (r if isinstance(r, list) else r.get("users", []))} if code == 200 else set()
check("the member picker lists gina (group user member)", "gina" in names, f"{code} {r}")
check("the member picker lists ivan (IdP group member)", "ivan" in names, f"{code} {r}")
# His last sign-in no longer had the IdP group: he is no longer counted.
subprocess.run(["docker", "exec", os.environ["PG"], "psql", "-q", "-U", "mdnest", "-d", "mdnest", "-c",
                f"UPDATE user_oidc_groups SET groups = ARRAY[]::text[] WHERE user_id = {ids['ivan']}"], check=True, stdout=subprocess.DEVNULL)
code, r = call("GET", "/api/namespace/users?ns=alpha", owen)
left = {u["username"] for u in r} if code == 200 else set()
check("after a sign-in without the IdP group, ivan is no longer listed", "ivan" not in left and "gina" in left, f"{code} {r}")
# The recorded groups count for a while after that sign-in, then not: someone
# removed from the IdP group, or gone from the company, never signs in again.
# The window is 30 days, or API_TOKEN_GROUPS_MAX_AGE when longer (45 days
# here), since the person's API tokens reach the workspace for that long.
subprocess.run(["docker", "exec", os.environ["PG"], "psql", "-q", "-U", "mdnest", "-d", "mdnest", "-c",
                f"UPDATE user_oidc_groups SET groups = ARRAY['idp-alpha'], captured_at = now() - interval '44 days' WHERE user_id = {ids['ivan']}"], check=True, stdout=subprocess.DEVNULL)
code, r = call("GET", "/api/namespace/users?ns=alpha", owen)
check("a sign-in 44 days ago in the IdP group still counts (token age 45 days)", code == 200 and "ivan" in {u["username"] for u in r}, f"{code} {r}")
subprocess.run(["docker", "exec", os.environ["PG"], "psql", "-q", "-U", "mdnest", "-d", "mdnest", "-c",
                f"UPDATE user_oidc_groups SET captured_at = now() - interval '46 days' WHERE user_id = {ids['ivan']}"], check=True, stdout=subprocess.DEVNULL)
code, r = call("GET", "/api/namespace/users?ns=alpha", owen)
check("a sign-in 46 days ago no longer counts", code == 200 and "ivan" not in {u["username"] for u in r} and "gina" in {u["username"] for u in r}, f"{code} {r}")
code, r = call("POST", "/api/chat/members?ns=alpha&path=Rooms/room.md", owen, {"userId": ids["ivan"]})
check("so he cannot be added to the private chat", code in (403, 404), f"{code} {r}")
# A blocked account cannot sign in, so it is not offered either.
subprocess.run(["docker", "exec", os.environ["PG"], "psql", "-q", "-U", "mdnest", "-d", "mdnest", "-c",
                f"UPDATE users SET blocked = true WHERE id = {ids['gina']}"], check=True, stdout=subprocess.DEVNULL)
code, r = call("GET", "/api/namespace/users?ns=alpha", owen)
check("a blocked account is not listed", code == 200 and "gina" not in {u["username"] for u in r}, f"{code} {r}")
subprocess.run(["docker", "exec", os.environ["PG"], "psql", "-q", "-U", "mdnest", "-d", "mdnest", "-c",
                f"UPDATE users SET blocked = false WHERE id = {ids['gina']}"], check=True, stdout=subprocess.DEVNULL)
check("the member picker leaves out zed (no access)", "zed" not in names, f"{code} {r}")
code, r = call("POST", "/api/chat/members?ns=alpha&path=Rooms/room.md", owen, {"userId": ids["gina"]})
check("owen adds gina to the private chat", code == 200 and any(m["username"] == "gina" for m in r["members"]), f"{code} {r}")
code, r = call("POST", "/api/chat/members?ns=alpha&path=Rooms/room.md", owen, {"userId": ids["zed"]})
check("adding zed is still refused", code in (403, 404), f"{code} {r}")

print("── agent selections create labelled, revocable exact-file grants")
code, r = call("POST", "/api/admin/invite", admin, {"email": "asker@e2e.local", "username": "asker", "password": "askerpass123", "role": "collaborator"})
assert code in (200, 201), f"invite asker: {code} {r}"
_, all_users = call("GET", "/api/admin/users", admin)
asker_id = next(u["id"] for u in all_users if u["username"] == "asker")
os.makedirs(os.path.join(NOTES, "alpha", "Shared"), exist_ok=True)
with open(os.path.join(NOTES, "alpha", "Shared", "Selection.md"), "w") as f:
    f.write("# Review\n\nSelected example words.\n")
code, r = call("POST", "/api/admin/grants", admin, {"user_id": asker_id, "namespace": "alpha", "path": "/Shared", "permission": "read"})
assert code == 201, f"source grant: {code} {r}"
asker = login("asker", "askerpass123")
definition = "---\nmdnest-agent: true\nhandle: Expert\nmode: manual\nknowledge: Shared\ncan-write: false\n---\n\n## Prompt\nExplain sample notes.\n\n## Memory\n"
code, r = call("POST", "/api/agents?ns=alpha&path=Agents/Expert.md", admin, text=definition)
assert code == 201, f"definition: {code} {r}"
# A grant written by another replica must be cleaned without a local cache flag.
os.makedirs(os.path.join(NOTES, "alpha", "Chats"), exist_ok=True)
with open(os.path.join(NOTES, "alpha", "Chats", "ask-Cold.md"), "w") as f:
    f.write("Only sample data.\n")
subprocess.run(["docker", "exec", os.environ["PG"], "psql", "-q", "-U", "mdnest", "-d", "mdnest", "-c",
                f"INSERT INTO access_grants(user_id,namespace,path,permission,label) VALUES({asker_id},'alpha','/Chats/ask-Cold.md','write','ask-chat for Cold')"], check=True, stdout=subprocess.DEVNULL)
cold_path = "Chats/ask-Cold.md"
if os.path.exists(os.path.join(NOTES, "alpha", "cHats", "ASK-cOLD.MD")):
    # The root writer can delete the same plain file through another spelling.
    cold_path = "cHats/ASK-cOLD.MD"
code, r = call("DELETE", "/api/note?ns=alpha&path=" + cold_path, owen if cold_path != "Chats/ask-Cold.md" else asker)
_, cold_rows = call("GET", f"/api/admin/grants?user_id={asker_id}", admin)
check("deletion cleans a service grant inserted by another replica", code == 200 and not any(g.get("label") for g in cold_rows), f"{code} {r} {cold_rows}")
selection_url = "/api/agents/selection?ns=alpha&path=Shared/Selection.md&handle=Expert"
selection_body = {"selection": "Selected example words.", "question": "Explain the selection"}
code, r = call("POST", selection_url, asker, selection_body)
ask_path = f"Chats/ask-Expert-{asker_id}.md"
check("a scoped reader gets the server-built ask-chat path", code == 200 and r.get("chat", {}).get("path") == ask_path, f"{code} {r}")
check("the ask-chat is private even against a namespace admin", can_read(asker, "alpha", ask_path) and not can_read(owen, "alpha", ask_path))
_, all_grants = call("GET", "/api/admin/grants", admin)
labelled = [g for g in all_grants if g.get("label") == "ask-chat for Expert"]
check("Admin grants show one labelled exact-file write grant", len(labelled) == 1 and labelled[0]["path"] == "/" + ask_path and labelled[0]["permission"] == "write", str(labelled))
assert labelled, "missing ask grant"
grant_id = labelled[0]["id"]
# Linux storage permits a distinct lowercase sibling. Its deletion must not
# revoke grants on the real capitalized Chats folder.
if not os.path.exists(os.path.join(NOTES, "alpha", "chats")):
    os.makedirs(os.path.join(NOTES, "alpha", "chats"))
    with open(os.path.join(NOTES, "alpha", "chats", "lower.md"), "w") as f:
        f.write("A distinct lowercase folder.\n")
    code, r = call("DELETE", "/api/note?ns=alpha&path=chats", owen)
    _, preserved = call("GET", f"/api/admin/grants?user_id={asker_id}", admin)
    check("deleting a distinct chats/ folder preserves Chats/ grants", code == 200 and any(g.get("id") == grant_id for g in preserved), f"{code} {r} {preserved}")
else:
    print("  INFO case-insensitive mount: alternate-spelling cleanup checked by the cold-grant deletion")
for query in (f"user_id={asker_id}", "namespace=alpha", f"namespace=alpha&path=/{ask_path}"):
    code, rows = call("GET", "/api/admin/grants?" + query, admin)
    check("grant query preserves label: " + query, code == 200 and any(g.get("id") == grant_id and g.get("label") == "ask-chat for Expert" for g in rows), f"{code} {rows}")
code, r = call("POST", selection_url, asker, selection_body)
_, rows = call("GET", f"/api/admin/grants?user_id={asker_id}", admin)
check("a second ask reuses chat and grant", code == 200 and len([g for g in rows if g.get("label")]) == 1, f"{code} {r}")
code, r = call("PUT", f"/api/admin/grants?id={grant_id}", admin, {"permission": "read"})
check("Admin can change a labelled grant without a Scan error", code == 200, f"{code} {r}")
call("PUT", f"/api/admin/grants?id={grant_id}", admin, {"permission": "write"})
code, r = call("DELETE", f"/api/note?ns=alpha&path={ask_path}", asker)
_, rows = call("GET", f"/api/admin/grants?user_id={asker_id}", admin)
check("deleting the ask-chat removes only its service grant", code == 200 and len(rows) == 1 and rows[0]["path"] == "/Shared", f"{code} {r} {rows}")
code, r = call("POST", selection_url, asker, selection_body)
_, rows = call("GET", f"/api/admin/grants?user_id={asker_id}", admin)
grant_id = next(g["id"] for g in rows if g.get("label"))
code, r = call("DELETE", f"/api/admin/grants?id={grant_id}", admin)
check("Admin can revoke the labelled grant", code == 200, f"{code} {r}")
code, r = call("POST", selection_url, asker, selection_body)
check("asking again does not restore revoked access", code == 403 and not can_read(asker, "alpha", ask_path), f"{code} {r}")
code, r = call("POST", "/api/agents/selection?ns=alpha&path=Rooms/room.md&handle=Expert", asker, selection_body)
check("unreadable source cannot create an ask-chat grant", code == 403, f"{code} {r}")

print("── shared name colors (chat_colors table)")
def colors(tok, path):
    code, r = call("GET", f"/api/chat?ns=beta&path={path}", tok)
    return r.get("colors") if code == 200 and isinstance(r, dict) else None
def say(tok, path, text, as_=""):
    return call("POST", f"/api/chat?ns=beta&path={path}&as={as_}", tok, text=text)[0]
def recolor(tok, path, name, hue):
    return call("PUT", f"/api/chat/colors?ns=beta&path={path}", tok, {"name": name, "hue": hue})[0]
for path in ("Colors/a.md", "Colors/b.md", "Colors/both.md"):
    assert call("POST", f"/api/chat/convert?ns=beta&path={path}", nate)[0] == 201
# Aa and BB prefer the same hue. Nate posts them as agents he runs.
say(nate, "Colors/a.md", "from Aa", "Aa"); say(nate, "Colors/b.md", "from BB", "BB")
say(nate, "Colors/both.md", "BB first", "BB"); say(nate, "Colors/both.md", "then Aa", "Aa")
say(nate, "Colors/both.md", "nate here"); say(mia, "Colors/both.md", "mia here")
# Two people open the rooms in opposite orders.
mia_b, mia_a = colors(mia, "Colors/b.md"), colors(mia, "Colors/a.md")
nate_a, nate_b = colors(nate, "Colors/a.md"), colors(nate, "Colors/b.md")
check("both readers get the same colors whatever the order", mia_a == nate_a and mia_b == nate_b and mia_a and mia_b, f"{mia_a} {mia_b} {nate_a} {nate_b}")
both = colors(mia, "Colors/both.md") or {}
check("clashing names end up distinct", len(set(both.values())) == 4 and both.get("Aa") == mia_a["Aa"] and both.get("BB") == mia_b["BB"], str(both))
check("a second read changes nothing", colors(nate, "Colors/both.md") == both)
free = next(h for h in range(360) if h not in both.values())
check("mia cannot recolor nate", recolor(mia, "Colors/both.md", "nate", free) == 403)
check("mia cannot recolor an agent nate runs", recolor(mia, "Colors/both.md", "Aa", free) == 403)
check("a taken color is refused", recolor(mia, "Colors/both.md", "mia", both["nate"]) == 409)
results = {}
def race(who, tok):
    results[who] = recolor(tok, "Colors/both.md", who, free)
threads = [threading.Thread(target=race, args=a) for a in (("mia", mia), ("nate", nate))]
[t.start() for t in threads]; [t.join() for t in threads]
check("two simultaneous requests for one color: one wins, one is refused", sorted(results.values()) == [200, 409], str(results))
winner = "mia" if results.get("mia") == 200 else "nate"
check("everyone sees the winner's new color", (colors(nate, "Colors/both.md") or {}).get(winner) == free and (colors(mia, "Colors/both.md") or {}).get(winner) == free)
other_free = next(h for h in range(360) if h not in (colors(nate, "Colors/both.md") or {}).values())
check("a via label does not let nate recolor an agent", recolor(nate, "Colors/both.md", "Aa", other_free) == 403)
# A superadmin reads content only with a grant of their own.
code, r = call("POST", "/api/admin/grants", admin, {"user_id": ids["admin"], "namespace": "beta", "path": "/", "permission": "read"})
assert code in (200, 201), f"grant admin: {code} {r}"
check("an admin can recolor an agent", recolor(admin, "Colors/both.md", "Aa", other_free) == 200)
code, r = call("GET", "/api/chat?ns=beta&path=Colors/both.md", nate)
check("nate is offered only his own name", r.get("colorNames") == ["nate"], str(r.get("colorNames")))
code, r = call("POST", "/api/chat/convert?ns=beta&path=Colors/closed.md&private=1", nate)
say(nate, "Colors/closed.md", "quiet", "Hidden")
check("nate's private chat has a color for its name", "Hidden" in (colors(nate, "Colors/closed.md") or {}))
check("mia cannot read it", colors(mia, "Colors/closed.md") is None)
check("its name is not in the chats mia reads", all("Hidden" not in (colors(mia, p) or {}) for p in ("Colors/a.md", "Colors/b.md", "Colors/both.md")))
check("mia cannot probe or recolor a name from it", recolor(mia, "Colors/both.md", "Hidden", 5) == 404)
check("mia cannot recolor through the private chat itself", recolor(mia, "Colors/closed.md", "Hidden", 5) == 403)

print("── a deleted account does not open the chat")
code, r = call("POST", "/api/chat/convert?ns=alpha&path=Solo.md&private=1", mia)
check("mia creates a private chat", code == 201, f"{code} {r}")
code, r = call("DELETE", f"/api/admin/users?id={ids['mia']}", admin)
check("admin deletes mia's account", code in (200, 204), f"{code} {r}")
check("her chat is still closed to nate", not can_read(nate, "alpha", "Solo.md"))
check("and to owen", not can_read(owen, "alpha", "Solo.md"))
code, r = call("GET", "/api/chats", owen)
check("owen's list still shows room.md as private", any(c["path"] == "Rooms/room.md" and c.get("private") for c in r["chats"]), str(r))

print(f"\n{passed} passed, {failed} failed")
sys.exit(0 if failed == 0 else 1)
PY
rc=$?
[ $rc -eq 0 ] && pass "multi-mode private chats: all checks passed" || { fail "multi-mode private chat checks failed"; docker logs "$BE" 2>&1 | tail -20; }
exit $rc
