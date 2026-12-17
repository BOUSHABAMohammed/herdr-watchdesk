"""Read one local Codex final answer. Never attach to the running TUI."""

import json
import sqlite3
import sys
from contextlib import closing
from datetime import datetime
from pathlib import Path


def candidates(home, cwd, title, at):
    db = (home / "state_5.sqlite").as_uri() + "?mode=ro"
    query = """SELECT id, name, rollout_path FROM threads
               WHERE cwd = ? AND created_at <= ? AND archived = 0"""
    with closing(sqlite3.connect(db, uri=True, timeout=0.5)) as conn:
        for thread, name, path in conn.execute(query, (cwd, at // 1000)):
            if not name or name not in (title, title.rsplit(" | ", 1)[0]):
                continue
            log = Path(path).resolve()
            if (home / "sessions").resolve() not in log.parents or not log.name.endswith(f"-{thread}.jsonl"):
                raise ValueError("Unexpected session path")
            yield thread, log


def final_text(event, thread):
    item = event.get("item", {})
    if event.get("thread_id") != thread or item.get("type") != "AgentMessage":
        return None
    if item.get("phase") == "final_answer":
        return "".join(part["text"] for part in item["content"] if part["type"] == "Text")


def events(log):
    with log.open("rb") as stream:
        for line in stream:
            if b'"task_complete"' not in line and b'"item_completed"' not in line:
                continue
            row = json.loads(line)
            if row.get("type") == "event_msg":
                yield row["timestamp"], row["payload"]


def matches(thread, log, at):
    # Herdr's done time follows Codex's task_complete. Its counter is not a Codex ID.
    finals = {}
    for timestamp, event in events(log):
        turn = event.get("turn_id")
        if not turn:
            continue
        if event["type"] == "item_completed":
            text = final_text(event, thread)
            if text:
                finals[turn] = text
        elif event["type"] == "task_complete":
            text = finals.pop(turn, None)
            stamp = datetime.fromisoformat(timestamp.replace("Z", "+00:00"))
            if 0 <= at - round(stamp.timestamp() * 1000) <= 1000:
                yield text if text == event.get("last_agent_message") else None


def lookup(home, cwd, title, at):
    hits = [text for thread, log in candidates(home, cwd, title, at)
            for text in matches(thread, log, at)]
    if len(hits) > 1:
        return {"error": "ambiguous"}
    if not hits or not hits[0] or not hits[0].strip():
        return {"error": "missing"}
    return {"text": hits[0]}


if __name__ == "__main__":
    try:
        result = lookup(Path.home() / ".codex", sys.argv[1], sys.argv[2], int(sys.argv[3]))
    except (OSError, sqlite3.Error, ValueError, KeyError, TypeError, AttributeError):
        result = {"error": "unavailable"}
    print(json.dumps(result))
