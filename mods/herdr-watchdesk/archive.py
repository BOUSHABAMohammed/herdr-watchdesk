"""Private snapshots of tab conversations. Only explicit save requests create archives."""

import hashlib
import json
import os
import re
import sys
import tempfile
import uuid
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from transcripts import transcript


def private_folder(app):
    folder = app / "data/herdr-watchdesk-history"
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    if folder.is_symlink() or folder.stat().st_mode & 0o077:
        raise PermissionError("History folder must be private")
    return folder


def fingerprint(tab):
    return hashlib.sha256(json.dumps(tab, sort_keys=True).encode()).hexdigest()


def save(folder, tab):
    stamp = datetime.now(timezone.utc).isoformat(timespec="milliseconds")
    # A retry after the file was published (e.g. a lost UI reply) is idempotent.
    # New messages or a different terminal incarnation produce a new immutable file.
    key = "snapshot-" + fingerprint(tab)
    path = folder / (key + ".json")
    snapshot = dict(tab, version=1, saved=stamp, archive=key)
    with tempfile.NamedTemporaryFile(dir=folder, delete=False) as tmp:
        try:
            tmp.write(json.dumps(snapshot, ensure_ascii=False).encode())
            tmp.flush()
            os.fsync(tmp.fileno())
            try:
                os.link(tmp.name, path)
            except FileExistsError:
                existing = load(path)
                body = {k: v for k, v in existing.items() if k not in ("version", "archive", "saved")}
                if body != tab:
                    raise ValueError("Conflicting snapshot")
                return existing
        finally:
            os.unlink(tmp.name)
    return snapshot


def load(path):
    if path.is_symlink():
        raise ValueError()
    data = json.loads(path.read_bytes())
    if data["version"] != 1 or data["archive"] != path.stem:
        raise ValueError()
    for agent in data["agents"]:
        if not isinstance(agent["messages"], list):
            raise ValueError()
        for msg in agent["messages"]:
            if not isinstance(msg["text"], str) or msg["role"] not in ("user", "assistant", "terminal"):
                raise ValueError()
    return data


def live_tab(home, tab):
    agents = []
    for agent in tab["agents"]:
        public = {k: agent[k] for k in ("id", "name", "title", "provider", "cwd", "parent", "ended") if k in agent}
        agents.append(dict(public, **transcript(home, agent)))
    return dict(tab, agents=agents)


def modified(path):
    try:
        return path.lstat().st_mtime_ns
    except OSError:
        return 0


def sources(folder, home, request, result):
    only = request.get("archive")
    if request.get("scope") != "Archived" and not only:
        for tab in request["tabs"]:
            yield live_tab(home, tab)
    if request.get("scope") == "Active":
        return
    for path in sorted(folder.glob("*.json"), key=modified, reverse=True):
        if only and path.stem != only:
            continue
        try:
            yield load(path)
        except (OSError, ValueError, KeyError, AttributeError, TypeError):
            result["broken"] += 1


def context(tab, agent):
    base = {key: value for key, value in tab.items() if key != "agents"}
    if "archive" in tab and "anchors" not in tab:
        base["agentIds"] = [a["id"] for a in tab["agents"] if a.get("id") and not a.get("ended")]
    info = {key: value for key, value in agent.items() if key != "messages"}
    return dict(base, agent=info, count=len(agent["messages"]))


def summary(tab, agent, query):
    entry = context(tab, agent)
    matches = []
    for i, message in enumerate(agent["messages"]):
        if query and query in message["text"].casefold():
            matches.append(i)
    if query and not matches:
        values = [*entry.values(), *entry["agent"].values()]
        if not any(query in value.casefold() for value in values if isinstance(value, str)):
            return
    if agent["messages"]:
        msg = agent["messages"][matches[0] if matches else -1]
        pos = max(0, msg["text"].casefold().find(query) - 48)
        entry["snippet"] = " ".join(msg["text"][pos:pos + 170].split())
        entry["time"] = msg.get("time")
    return dict(entry, hits=len(matches))


def archive_tab(folder, home, request):
    if len(request["tabs"]) != 1:
        return {"error": "Task no longer available."}
    tab = live_tab(home, request["tabs"][0])
    digest = fingerprint(tab)
    if request["op"] == "save":
        if not any(a["messages"] for a in tab["agents"]) or digest != request.get("digest"):
            return {"error": "Task or messages changed. Refresh before saving."}
        tab = save(folder, tab)
    return {"digest": digest, "saved": tab.get("archive"),
            "entries": [summary(tab, a, "") for a in tab["agents"]]}


def search(folder, home, request):
    result = {"entries": [], "broken": 0, "total": 0, "missing": 0}
    start = request.get("offset", 0)
    for tab in sources(folder, home, request, result):
        for agent in tab["agents"]:
            if agent.get("warning"):
                result["missing"] += 1
            entry = summary(tab, agent, request.get("query", "").casefold())
            if entry is None:
                continue
            if start <= result["total"] < start + 30:
                result["entries"].append(entry)
            result["total"] += 1
    return result


def pages(agent, query):
    # Split even a single very long message. No transcript is clipped to exec's output limit.
    chunks, hits = [], []
    for message in agent["messages"]:
        body = message["text"]
        pos = body.casefold().find(query) if query else -1
        for start in range(0, len(body), 8000):
            if start <= pos < start + 8000:
                hits.append(len(chunks))
            chunks.append(dict(message, text=body[start:start + 8000], continued=bool(start)))
    return chunks, hits


def read_page(tab, agent, request):
    chunks, hits = pages(agent, request.get("query", "").casefold())
    start = request.get("start", hits[0] if hits else 0)
    if not 0 <= start < len(chunks):
        return {"error": "This conversation changed. Refresh the list."}
    return {"entry": context(tab, agent), "messages": chunks[start:start + 12],
            "start": start, "length": len(chunks),
            "nextHit": next((i for i in hits if i > start), None),
            "prevHit": next((i for i in reversed(hits) if i < start), None)}


def delete_snapshot(folder, request):
    key = request.get("archive", "")
    if not re.fullmatch(r"snapshot-[0-9a-f]{64}", key):
        raise ValueError("Invalid snapshot")
    path = folder / (key + ".json")
    tab = load(path)
    body = {k: v for k, v in tab.items() if k not in ("version", "archive", "saved")}
    if (key != "snapshot-" + fingerprint(body) or request.get("saved") != tab["saved"]
            or request.get("tab") != tab["id"] or request.get("space") != tab["space"]):
        return {"error": "Snapshot changed. Refresh before deleting."}
    path.unlink()
    return {"deleted": key}


def respond(folder, home, request):
    if request["op"] == "delete":
        return delete_snapshot(folder, request)
    if request["op"] in ("preview", "save"):
        return archive_tab(folder, home, request)
    if request["op"] == "search":
        return search(folder, home, request)
    for tab in sources(folder, home, request, {"broken": 0}):
        if tab["id"] != request["tab"] or tab["space"] != request["space"]:
            continue
        for agent in tab["agents"]:
            if (agent["id"] == request["agent"] and agent.get("session") == request.get("session")
                    and agent.get("source") == request["source"]):
                return read_page(tab, agent, request)
    return {"error": "Conversation unavailable. Refresh the list."}


def main():
    folder = private_folder(Path(sys.argv[1]))
    if len(sys.argv) == 2:
        return {"token": str(uuid.uuid4())}
    # Keep queries, titles and optional screen text out of the process arguments.
    path = folder / (str(uuid.UUID(sys.argv[2])) + ".request")
    with path.open("rb") as stream:
        request = json.load(stream)
    path.unlink()
    return respond(folder, Path.home(), request)


if __name__ == "__main__":
    try:
        print(json.dumps(main(), ensure_ascii=False))
    except (OSError, ValueError, TypeError, KeyError, AttributeError):
        print(json.dumps({"error": "Could not access local history. Check storage and permissions."}))
