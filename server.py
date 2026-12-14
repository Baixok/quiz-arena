#!/usr/bin/env python3
"""Quiz Arena — a live classroom quiz game server (Python standard library only).

Run:  python3 server.py        then open http://localhost:8000 on the teacher's computer.
Students join from phones on the same Wi-Fi using the address shown on the host screen.
Question categories live in the ./questions folder (one .json file per category).
"""
import json
import os
import random
import socket
import threading
import time
import uuid
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

BASE = os.path.dirname(os.path.abspath(__file__))
PUBLIC = os.path.join(BASE, "public")
QDIR = os.path.join(BASE, "questions")
PORT = int(os.environ.get("PORT", "8000"))
MAX_PLAYERS = 80
MAX_ROOMS = 200
ROOM_TTL = 6 * 3600

LOCK = threading.Lock()
ROOMS = {}


# ---------------------------------------------------------------- questions
def normalize_questions(raw):
    """Validate questions from a category file. Raises ValueError on bad data."""
    out = []
    if not isinstance(raw, list) or not raw:
        raise ValueError("'questions' must be a non-empty list")
    for i, q in enumerate(raw, 1):
        text = str(q.get("question", "")).strip()
        choices = [str(c) for c in q.get("choices", [])]
        if not text:
            raise ValueError(f"question {i}: missing 'question'")
        if not 2 <= len(choices) <= 4:
            raise ValueError(f"question {i}: needs 2-4 choices")
        ans = q.get("answer")
        if isinstance(ans, str):
            if ans not in choices:
                raise ValueError(f"question {i}: answer '{ans}' is not one of the choices")
            ans = choices.index(ans)
        if not isinstance(ans, int) or not 0 <= ans < len(choices):
            raise ValueError(f"question {i}: 'answer' must be a choice index (0 = first) or the choice text")
        out.append({
            "question": text,
            "choices": choices,
            "answer": ans,
            "time": max(5, min(120, int(q.get("time", 20)))),
            "image": q.get("image") or None,
            "picture": q.get("picture") or None,  # emoji shown big as the question picture
            "speak": q.get("speak") or None,
            "explain": q.get("explain") or None,
            "fixed": bool(q.get("fixed", False)),
        })
    return out


def category_files():
    if not os.path.isdir(QDIR):
        return []
    return sorted(f for f in os.listdir(QDIR) if f.endswith(".json") and not f.startswith("_"))


def load_category(cat_id):
    fn = cat_id + ".json"
    if fn not in category_files():
        raise ValueError("Category not found")
    with open(os.path.join(QDIR, fn), encoding="utf-8") as f:
        data = json.load(f)
    data["questions"] = normalize_questions(data.get("questions"))
    return data


def list_categories():
    cats = []
    for fn in category_files():
        cid = fn[:-5]
        try:
            data = load_category(cid)
            cats.append({
                "id": cid,
                "title": data.get("title", cid),
                "group": data.get("group", "General"),
                "level": data.get("level", ""),
                "description": data.get("description", ""),
                "count": len(data["questions"]),
            })
        except Exception as e:  # show broken files so the teacher can fix them
            cats.append({"id": cid, "title": fn, "group": "⚠️ Errors", "error": str(e), "count": 0})
    return cats


# ---------------------------------------------------------------- rooms
def new_pin():
    while True:
        pin = str(random.randint(100000, 999999))
        if pin not in ROOMS:
            return pin


def prepare_questions(qs, shuffle_q, shuffle_c, limit):
    qs = [dict(q) for q in qs]
    if shuffle_q:
        random.shuffle(qs)
    if limit:
        qs = qs[:limit]
    if shuffle_c:
        for q in qs:
            if q["fixed"] or len(q["choices"]) == 2:
                continue
            order = list(range(len(q["choices"])))
            random.shuffle(order)
            q["choices"] = [q["choices"][i] for i in order]
            q["answer"] = order.index(q["answer"])
    return qs


def tick(room):
    """Advance time-based state (called under LOCK)."""
    if room["phase"] == "question":
        q = room["questions"][room["qIndex"]]
        answered = sum(1 for p in room["players"].values() if room["qIndex"] in p["answers"])
        everyone = room["players"] and answered >= len(room["players"])
        if time.time() >= room["qStart"] + q["time"] or everyone:
            room["phase"] = "reveal"


def ranking(room):
    return sorted(room["players"].items(), key=lambda kv: (-kv[1]["score"], kv[1]["joined"]))


def rank_of(room, pid):
    for i, (k, _) in enumerate(ranking(room), 1):
        if k == pid:
            return i
    return None


def cleanup():
    now = time.time()
    for pin in [p for p, r in ROOMS.items() if now - r["touched"] > ROOM_TTL]:
        del ROOMS[pin]


def get_room(pin):
    room = ROOMS.get(str(pin))
    if not room:
        raise LookupError("Game not found. Check the PIN.")
    room["touched"] = time.time()
    tick(room)
    return room


def public_question(q, reveal=False):
    d = {"question": q["question"], "choices": q["choices"], "time": q["time"],
         "image": q["image"], "picture": q["picture"]}
    if reveal:
        d["answer"] = q["answer"]
        d["explain"] = q["explain"]
    return d


def host_state(room):
    st = {
        "pin": room["pin"], "title": room["title"], "phase": room["phase"],
        "autoSpeak": room["autoSpeak"],
        "qIndex": room["qIndex"], "total": len(room["questions"]),
        "players": [{"id": k, "name": p["name"]} for k, p in sorted(room["players"].items(), key=lambda kv: kv[1]["joined"])],
    }
    qi = room["qIndex"]
    if room["phase"] in ("question", "reveal"):
        q = room["questions"][qi]
        st["question"] = public_question(q, reveal=room["phase"] == "reveal")
        st["speak"] = q["speak"]
        st["answered"] = sum(1 for p in room["players"].values() if qi in p["answers"])
        if room["phase"] == "question":
            st["remaining"] = max(0, room["qStart"] + q["time"] - time.time())
        else:
            counts = [0] * len(q["choices"])
            for p in room["players"].values():
                a = p["answers"].get(qi)
                if a:
                    counts[a["choice"]] += 1
            st["counts"] = counts
    if room["phase"] in ("leaderboard", "final"):
        st["leaderboard"] = [{
            "name": p["name"], "score": p["score"],
            "gain": p["answers"].get(qi, {}).get("points", 0),
            "correct": sum(1 for a in p["answers"].values() if a["correct"]),
        } for _, p in ranking(room)]
    return st


def player_state(room, pid):
    p = room["players"].get(pid)
    if not p:
        return {"phase": "kicked"}
    qi = room["qIndex"]
    st = {"phase": room["phase"], "title": room["title"], "name": p["name"], "score": p["score"],
          "qIndex": qi, "total": len(room["questions"])}
    if room["phase"] == "question":
        q = room["questions"][qi]
        st["question"] = {"question": q["question"], "choices": q["choices"],
                          "image": q["image"], "picture": q["picture"]}
        st["answered"] = qi in p["answers"]
        st["remaining"] = max(0, room["qStart"] + q["time"] - time.time())
    elif room["phase"] == "reveal":
        q = room["questions"][qi]
        a = p["answers"].get(qi)
        st["result"] = {"answered": bool(a), "correct": bool(a and a["correct"]),
                        "points": a["points"] if a else 0,
                        "answerText": q["choices"][q["answer"]], "streak": p["streak"]}
    if room["phase"] in ("reveal", "leaderboard", "final"):
        st["rank"] = rank_of(room, pid)
        st["playerCount"] = len(room["players"])
    return st


# ---------------------------------------------------------------- API
def api(method, path, data):
    with LOCK:
        cleanup()
        if path == "/api/categories":
            return {"categories": list_categories()}

        if path == "/api/info":
            return {"lanUrl": f"http://{lan_ip()}:{PORT}"}

        if path == "/api/host/create":
            cat = load_category(str(data.get("category", "")))
            qs = prepare_questions(cat["questions"], data.get("shuffleQuestions", True),
                                   data.get("shuffleChoices", True), int(data.get("limit") or 0))
            if len(ROOMS) >= MAX_ROOMS:
                raise ValueError("Too many games are running. Please try again later.")
            pin = new_pin()
            key = uuid.uuid4().hex
            ROOMS[pin] = {"pin": pin, "key": key, "title": cat.get("title", "Quiz"), "questions": qs,
                          "autoSpeak": bool(cat.get("autoSpeak", False)),
                          "phase": "lobby", "qIndex": 0, "qStart": 0, "players": {},
                          "touched": time.time()}
            return {"pin": pin, "key": key}

        if path.startswith("/api/host/"):
            room = get_room(data.get("pin"))
            if data.get("key") != room["key"]:
                raise PermissionError("Not the host of this game")
            if path == "/api/host/state":
                return host_state(room)
            if path == "/api/host/action":
                act = data.get("action")
                ph = room["phase"]
                if act == "kick":
                    room["players"].pop(data.get("playerId"), None)
                elif act == "start" and ph == "lobby":
                    start_question(room, 0)  # allowed even with no players (e.g. whole-class mode)
                elif act == "skip" and ph == "question":
                    room["phase"] = "reveal"
                elif act == "next" and ph == "reveal":
                    last = room["qIndex"] >= len(room["questions"]) - 1
                    room["phase"] = "final" if last else "leaderboard"
                elif act == "next" and ph == "leaderboard":
                    start_question(room, room["qIndex"] + 1)
                elif act == "end":
                    room["phase"] = "final"
                return host_state(room)

        if path == "/api/join":
            room = get_room(data.get("pin"))
            name = " ".join(str(data.get("name", "")).split())[:20]
            if not name:
                raise ValueError("Please enter a nickname")
            pid = data.get("playerId")
            if pid and pid in room["players"]:
                return {"playerId": pid}
            if room["phase"] != "lobby":
                raise ValueError("This game has already started")
            if len(room["players"]) >= MAX_PLAYERS:
                raise ValueError("The game is full")
            if name.lower() in (p["name"].lower() for p in room["players"].values()):
                raise ValueError("That nickname is taken — try another")
            pid = uuid.uuid4().hex
            room["players"][pid] = {"name": name, "score": 0, "streak": 0, "answers": {}, "joined": time.time()}
            return {"playerId": pid}

        if path == "/api/play/state":
            room = get_room(data.get("pin"))
            return player_state(room, data.get("playerId"))

        if path == "/api/answer":
            room = get_room(data.get("pin"))
            p = room["players"].get(data.get("playerId"))
            qi = room["qIndex"]
            if not p or room["phase"] != "question" or qi in p["answers"]:
                return {"ok": False}
            q = room["questions"][qi]
            choice = int(data.get("choice", -1))
            if not 0 <= choice < len(q["choices"]):
                return {"ok": False}
            elapsed = time.time() - room["qStart"]
            correct = choice == q["answer"]
            points = 0
            if correct:
                p["streak"] += 1
                points = round(1000 * (1 - 0.5 * min(1, elapsed / q["time"])))
                points += min(p["streak"] - 1, 5) * 50  # small streak bonus
            else:
                p["streak"] = 0
            p["score"] += points
            p["answers"][qi] = {"choice": choice, "correct": correct, "points": points}
            tick(room)
            return {"ok": True}

    raise LookupError("Unknown endpoint")


def start_question(room, i):
    room["qIndex"] = i
    room["qStart"] = time.time()
    room["phase"] = "question"
    for p in room["players"].values():
        if i - 1 in p["answers"] or i == 0:
            continue
        p["streak"] = 0  # missed the previous question


def lan_ip():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(("10.255.255.255", 1))  # no packet is actually sent
        return s.getsockname()[0]
    except OSError:
        return "127.0.0.1"
    finally:
        s.close()


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=PUBLIC, **kw)

    def log_message(self, *a):
        pass

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def send_json(self, obj, code=200):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def handle_api(self, method, path, data):
        try:
            self.send_json(api(method, path, data))
        except LookupError as e:
            self.send_json({"error": str(e).strip("'")}, 404)
        except PermissionError as e:
            self.send_json({"error": str(e)}, 403)
        except (ValueError, TypeError, json.JSONDecodeError) as e:
            self.send_json({"error": str(e)}, 400)

    def do_GET(self):
        u = urlparse(self.path)
        if u.path.startswith("/api/"):
            q = {k: v[0] for k, v in parse_qs(u.query).items()}
            return self.handle_api("GET", u.path, q)
        if u.path in ("/host", "/play"):
            self.path = u.path + ".html"
        return super().do_GET()

    def do_POST(self):
        u = urlparse(self.path)
        try:
            n = int(self.headers.get("Content-Length", 0))
            data = json.loads(self.rfile.read(n) or b"{}") if n else {}
        except (ValueError, json.JSONDecodeError):
            return self.send_json({"error": "Bad JSON"}, 400)
        self.handle_api("POST", u.path, data)


if __name__ == "__main__":
    try:
        srv = ThreadingHTTPServer(("0.0.0.0", PORT), Handler)
    except OSError as e:
        if e.errno in (48, 98):  # address already in use (macOS / Linux)
            print(f"Quiz Arena is already running on port {PORT}.")
            print(f"เกมเปิดอยู่แล้ว — เปิด http://localhost:{PORT}/host ได้เลย")
            raise SystemExit(0)
        raise
    print("=" * 52)
    print("  Quiz Arena is running!")
    print(f"  Teacher (this computer):  http://localhost:{PORT}")
    print(f"  Students join at:         http://{lan_ip()}:{PORT}/play")
    print("  Press Ctrl+C to stop.")
    print("=" * 52)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\nBye!")
