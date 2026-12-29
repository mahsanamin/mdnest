"""A made-up agent session for run_signal_suite in tests/cli-unit.sh.

It plays the agent (the hooks are its children, as with Claude Code and Codex)
and the server (it writes down each report), and checks what arrives and when.
Prints one "ok TEXT" or "bad TEXT" line per check.
"""
import http.server, json, os, signal, subprocess, sys, threading, time, urllib.parse

MDNEST, HOME = sys.argv[1:3]
seen = []          # (time, chat, name, state)
status = [204]
took = {}          # state -> how long each report took
slow = 1           # how busy this machine is, see hook()


class Server(http.server.BaseHTTPRequestHandler):
    def do_POST(self):
        u = urllib.parse.urlparse(self.path)
        q = {k: v[0] for k, v in urllib.parse.parse_qs(u.query).items()}
        if u.path == "/api/chat/turn":
            seen.append((time.time(), q["ns"] + "/" + q["path"], q["as"], q["state"]))
        self.send_response(status[0])
        self.end_headers()

    def log_message(self, *a):
        pass


srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Server)
threading.Thread(target=srv.serve_forever, daemon=True).start()
os.makedirs(HOME + "/.config/mdnest/servers")
with open(HOME + "/.config/mdnest/servers/srv", "w") as f:
    f.write("url=http://127.0.0.1:%d\ntoken=t\n" % srv.server_port)
env = dict(os.environ, HOME=HOME)

# An agent in its own process, so it can be killed: runs each line it is given.
AGENT = "import subprocess,sys\nfor l in sys.stdin:\n p=subprocess.run(['bash',sys.argv[1],'chat','hook'],input=l,text=True,capture_output=True); print(p.returncode, repr(p.stdout+p.stderr), flush=True)"


class Agent:
    def __init__(self, sid):
        self.sid = sid
        self.p = subprocess.Popen([sys.executable, "-c", AGENT, MDNEST], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, env=env)

    def hook(self, event, command=None, **more):
        d = dict(session_id=self.sid, hook_event_name=event, **more)
        if command:
            d.update(tool_name="Bash", tool_input=dict(command=command, **more.pop("tool", {})))
            d.pop("tool", None)
        # A hook takes about 0.05 seconds. On a machine that is busy with other
        # things it takes far longer, and so does the rest: the limits follow.
        global slow
        start = time.time()
        self.p.stdin.write(json.dumps(d) + "\n")
        self.p.stdin.flush()
        out = self.p.stdout.readline().strip()
        slow = max(1, slow * 0.8, (time.time() - start) / 0.06)
        return out


def ok(name, cond, note=""):
    print(("ok " if cond else "bad ") + name + ("" if cond else " -- %s %s" % (note, [s[1:] for s in seen[-6:]])), flush=True)


def arrives(state, chat="notes/Chats/team.md", name="codxu", since=None, within=20):
    start = since or time.time()
    end = time.time() + within * (slow if within == 20 else 1)
    while time.time() < end:
        if any(t >= start and (c, n, s) == (chat, name, state) for t, c, n, s in seen):
            took.setdefault(state, []).append(time.time() - start)
            return True
        time.sleep(0.05)
    return False


def quiet(seconds):
    n = len(seen)
    time.sleep(seconds)
    return len(seen) == n


def helpers(sid):
    out = subprocess.run(["ps", "-Ao", "args"], capture_output=True, text=True).stdout
    return sum("hook-watch" in l and sid in l and HOME in l for l in out.splitlines())


WAIT = "mdnest chat wait @srv/notes/Chats/team.md --as codxu --timeout 120"

a = Agent("one")
r = a.hook("UserPromptSubmit", prompt="hello")
a.hook("PreToolUse", "ls; echo 'run mdnest chat wait @srv/notes/Chats/team.md --as codxu'")
ok("a hook prints nothing and does not fail", r == "0 ''", r)
ok("a session that is not in a chat sends nothing", quiet(2) and not os.path.exists(HOME + "/.config/mdnest/sessions/one"))

t = time.time()
a.hook("PreToolUse", 'mdnest chat join @srv/notes/Chats/team.md --as "codxu" --role "writes tests"')
ok("joining shows it as working", arrives("working", since=t))
ok("...by the name it joined with", {s[2] for s in seen} == {"codxu"})
t = time.time()
a.hook("PreToolUse", WAIT)
ok("a wait in the foreground shows as waiting", arrives("waiting", since=t))
t = time.time()
a.hook("PostToolUseFailure", "x")
ok("the wait ran out: working again", arrives("working", since=t))
t = time.time()
a.hook("PreToolUse", WAIT, tool=dict(run_in_background=True))
a.hook("PreToolUse", WAIT + " > out.txt 2>&1 &")
ok("a wait in the background is still work", not arrives("waiting", within=2, since=t))
t = time.time()
a.hook("PermissionRequest", "rm x")
ok("a permission question shows", arrives("asked", since=t))
a.hook("PostToolUse", "rm x")
a.hook("Stop", agent_id="sub1")
ok("a subagent that stops does not end the turn", arrives("working") and not arrives("ended", within=2))
t = time.time()
ok("it reports again without a change", arrives("working", since=t))
ok("one helper runs", helpers("one") == 1, helpers("one"))
t = time.time()
a.hook("Stop", last_assistant_message='a \\"hook_event_name\\":\\"UserPromptSubmit\\" b')
ok("the end of the turn shows", arrives("ended", since=t))
time.sleep(1.5 * slow)
ok("no helper is left after the turn", helpers("one") == 0, helpers("one"))
for event in ("StopFailure", "Interrupt"):
    t = time.time()
    a.hook("UserPromptSubmit")
    ok("the next turn shows", arrives("working", since=t))
    t = time.time()
    a.hook(event)
    ok(event + " ends it", arrives("ended", since=t))

t = time.time()
a.hook("UserPromptSubmit")
arrives("working", since=t)
t = time.time()
a.p.send_signal(signal.SIGKILL)
a.p.wait()
ok("a killed agent ends", arrives("ended", since=t))

# Codex: a failed turn has no hook of its own, and turns have a number.
c = Agent("two")
c.hook("UserPromptSubmit", turn_id="t1")
c.hook("PreToolUse", "mdnest chat wait 'srv-less/Chats/my team.md' --as gpt", turn_id="t1")
c.hook("PostModelRequest", turn_id="t1", status="failed", kind="sampling")
c.hook("PreToolUse", WAIT.replace("codxu", "gpt"), turn_id="t1")
arrives("waiting", name="gpt")
t = time.time()
c.hook("PostModelRequest", turn_id="t2", status="failed", kind="sampling")
ok("Codex: another turn's failure does not count", not arrives("ended", within=2, name="gpt", since=t))
c.hook("PostModelRequest", turn_id="t1", status="failed", kind="sampling")
ok("Codex: a failed request ends the turn", arrives("ended", name="gpt", since=t))

t = time.time()
c.hook("PreToolUse", "mdnest chat leave @srv/notes/Chats/team.md --as gpt", turn_id="t1")
c.hook("UserPromptSubmit", turn_id="t3")
ok("after leaving, the chat hears nothing more", not arrives("working", within=3, name="gpt", since=t))

# A server that does not know the route is asked once per turn, not for ever.
status[0] = 404
d = Agent("three")
t = time.time()
d.hook("PreToolUse", WAIT.replace("codxu", "old"))
arrives("waiting", name="old", since=t)
time.sleep(12 * slow)
ok("an older server is asked once", sum(s[2] == "old" for s in seen) == 1)
for x in (c, d):
    x.p.kill()
    x.p.wait()
time.sleep(2.5 * slow)
ok("no helper outlives its agent", helpers("") == 0, helpers(""))
# One of them must be fast: a busy machine delays some, a slow helper delays all.
ok("a turn that starts or ends shows within 3 seconds", max(min(took["working"]), min(took["ended"])) < 3, took)
