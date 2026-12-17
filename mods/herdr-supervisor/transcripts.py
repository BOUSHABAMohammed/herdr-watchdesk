"""Resolve a Focus agent to a local conversation, never to the newest file in a folder."""

import json
import re
import sqlite3
from contextlib import closing
from pathlib import Path

from codex_answer import matches


class Missing(Exception):
    pass


def session_id(value):
    if isinstance(value, str) and re.fullmatch(r"[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}", value):
        return value
    raise Missing("No verified session ID")


def unique(matches):
    if len(matches) > 1:
        raise Missing("Ambiguous session")
    if not matches:
        raise Missing("No matching session")
    return matches[0]


def local_log(root, path):
    resolved = path.resolve(strict=True)
    if root.resolve() not in resolved.parents or not resolved.is_file():
        raise Missing("Unexpected transcript path")
    return resolved


def codex_source(home, agent):
    root = home / ".codex"
    title = agent.get("title", "")
    sid = agent.get("session")
    if not sid and not title:
        raise Missing("No Codex title or session ID")
    url = (root / "state_5.sqlite").as_uri() + "?mode=ro"
    query = "SELECT id, name, rollout_path FROM threads WHERE cwd = ? AND archived = 0"
    with closing(sqlite3.connect(url, uri=True, timeout=0.5)) as db:
        rows = db.execute(query, (agent["cwd"],))
        names = {title, title.rsplit(" | ", 1)[0]}
        hits = [(key, path) for key, name, path in rows
                if (key == sid if sid else name and name in names)]
    key, path = unique(hits)
    log = local_log(root / "sessions", Path(path))
    if not log.name.endswith("-" + session_id(key) + ".jsonl"):
        raise Missing("Codex session mismatch")
    if agent.get("completed"):
        # A stored Focus marker can outlive a tab's original foreground program.
        # Require the exact turn match used by the existing reply reader.
        finals = list(matches(key, log, agent["completed"]))
        if len(finals) != 1 or not finals[0]:
            raise Missing("Could not verify the completed turn")
        return key, log, "Matched by title, folder and completion"
    return key, log, "Session ID" if sid else "Matched by title and folder"


def claude_source(home, agent):
    root = home / ".claude"
    sid = agent.get("session")
    if not sid:
        pid = agent.get("pid")
        if not isinstance(pid, int) or agent.get("ended"):
            raise Missing("No Claude session ID or live process")
        info = local_log(root / "sessions", root / "sessions" / f"{pid}.json")
        session = json.loads(info.read_bytes())
        if session["pid"] != pid or session["cwd"] != agent["cwd"]:
            raise Missing("Claude process mismatch")
        sid = session["sessionId"]
    paths = list((root / "projects").glob("*/" + session_id(sid) + ".jsonl"))
    return sid, local_log(root / "projects", unique(paths)), "Session ID" if agent.get("session") else "Live process"


def copilot_source(home, agent):
    root = home / ".copilot/session-state"
    sid = session_id(agent.get("session"))
    return sid, local_log(root, root / sid / "events.jsonl"), "Session ID"


def text_parts(content):
    if isinstance(content, str):
        return content
    return "\n".join(part["text"] for part in content if part.get("type") in ("Text", "text"))


def codex(row, sid, cwd):
    event = row.get("payload") or {}
    if row.get("type") == "session_meta":
        if event.get("id") != sid or event.get("cwd") != cwd:
            raise Missing("Codex session mismatch")
    if row.get("type") != "event_msg" or event.get("type") != "item_completed":
        return
    item = event["item"]
    role = {"UserMessage": "user", "AgentMessage": "assistant"}.get(item.get("type"))
    if role and event.get("thread_id") == sid:
        return role, text_parts(item["content"])


def claude(row, sid, cwd):
    role = row.get("type")
    if role not in ("user", "assistant") or row.get("isMeta") or row.get("isSidechain"):
        return
    if row.get("isCompactSummary") or row.get("isVisibleInTranscriptOnly"):
        return
    message = row["message"]
    if row.get("sessionId") == sid and message.get("role") == role:
        return role, text_parts(message["content"])


def copilot(row, sid, cwd):
    data = row.get("data") or {}
    if row.get("type") == "session.start":
        if data["sessionId"] != sid or data["context"]["cwd"] != cwd:
            raise Missing("Copilot session mismatch")
    role = {"user.message": "user", "assistant.message": "assistant"}.get(row.get("type"))
    if role and not data.get("parentAgentTaskId") and not data.get("agentId"):
        return role, data.get("content")


SOURCES = {"codex": (codex_source, codex), "claude": (claude_source, claude),
           "copilot": (copilot_source, copilot)}


def messages(path, provider, sid, cwd):
    result = []
    # Claude can change directories within the same session. Validate the project
    # once, then keep the full exchange matching this session ID.
    linked = provider != "claude"
    parse = SOURCES[provider][1]
    with path.open("rb") as stream:
        for index, line in enumerate(stream):
            row = json.loads(line)
            if not index and provider == "copilot" and row.get("type") != "session.start":
                raise Missing("Missing session header")
            pair = parse(row, sid, cwd)
            if pair and isinstance(pair[1], str) and pair[1].strip():
                linked = linked or row.get("cwd") == cwd
                result.append({"role": pair[0], "text": pair[1], "time": row.get("timestamp")})
    if not linked:
        raise Missing("Claude project mismatch")
    if not result:
        raise Missing("No supported text messages")
    return result


def resolve(home, agent):
    if agent.get("conflict"):
        raise Missing("Several agents share this title and folder")
    if agent.get("remote") or "/" in agent["id"]:
        raise Missing("Remote history unavailable")
    provider = agent.get("provider")
    if provider not in SOURCES:
        raise Missing("No transcript reader for this agent")
    if not agent.get("cwd"):
        raise Missing("No project folder")
    sid, path, source = SOURCES[provider][0](home, agent)
    return {"session": sid, "source": source, "messages": messages(path, provider, sid, agent["cwd"])}


def transcript(home, agent):
    try:
        return resolve(home, agent)
    except Missing as error:
        reason = str(error)
    except (OSError, sqlite3.Error, ValueError, TypeError, KeyError, AttributeError):
        reason = "Transcript unavailable or unreadable"
    if agent.get("excerpt") and not agent.get("remote") and "/" not in agent["id"]:
        return {"source": "Terminal excerpt", "warning": reason,
                "messages": [{"role": "terminal", "text": agent["excerpt"]}]}
    return {"warning": reason, "messages": []}
