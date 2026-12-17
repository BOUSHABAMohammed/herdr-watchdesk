"""Run with python3 -B -m unittest discover -s tests."""

import json
import sqlite3
import sys
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "mods" / "herdr-supervisor"))
from codex_answer import lookup

AT = 1700000000123
TITLE = "Same task | example"
CWD = "/path/with ' quotes"


class CodexReaderTest(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name)
        (self.home / "sessions").mkdir()
        self.db = sqlite3.connect(self.home / "state_5.sqlite")
        self.addCleanup(self.db.close)
        self.db.execute("CREATE TABLE threads (id, name, rollout_path, cwd, created_at, archived)")

    def session(self, thread="one", name="Same task", cwd=CWD):
        log = self.home / "sessions" / f"rollout-{thread}.jsonl"
        self.db.execute("INSERT INTO threads VALUES (?, ?, ?, ?, 1, 0)", (thread, name, str(log), cwd))
        self.db.commit()
        return log

    def write_turn(self, log, turn="t", phase="final_answer", final="réponse", text="réponse",
                   thread="one", timestamp="2023-11-14T22:13:20.109Z"):
        item = {"type": "AgentMessage", "phase": phase, "content": [{"type": "Text", "text": text}]}
        events = [
            {"type": "item_completed", "turn_id": turn, "thread_id": thread, "item": item},
            {"type": "task_complete", "turn_id": turn, "last_agent_message": final},
        ]
        with log.open("a") as output:
            for event in events:
                row = {"timestamp": timestamp, "type": "event_msg", "payload": event}
                print(json.dumps(row), file=output)

    def test_matches_only_the_recorded_completion(self):
        log = self.session()
        self.write_turn(log)
        self.assertEqual(lookup(self.home, CWD, TITLE, AT), {"text": "réponse"})
        for at in [AT - 500, AT + 5000]:
            self.assertEqual(lookup(self.home, CWD, TITLE, at), {"error": "missing"})

    def test_ambiguous_completions_are_not_guessed(self):
        self.write_turn(self.session())
        self.write_turn(self.session("two"), thread="two")
        self.assertEqual(lookup(self.home, CWD, TITLE, AT), {"error": "ambiguous"})

    def test_same_title_same_session_two_distinct_turns(self):
        log = self.session()
        self.write_turn(log, turn="old")
        self.write_turn(log, turn="new", text="suite", final="suite", timestamp="2023-11-14T22:33:20.110Z")
        self.assertEqual(lookup(self.home, CWD, TITLE, AT), {"text": "réponse"})
        self.assertEqual(lookup(self.home, CWD, TITLE, AT + 1200000), {"text": "suite"})

    def test_title_and_directory_must_both_match(self):
        self.write_turn(self.session(name="Same"))
        self.write_turn(self.session("two", cwd="/elsewhere"), thread="two")
        self.assertEqual(lookup(self.home, CWD, TITLE, AT), {"error": "missing"})

    def test_rejects_commentary_wrong_threads_and_inconsistent_text(self):
        log = self.session()
        for options in [{"phase": "commentary"}, {"thread": "other"}, {"final": "different"}]:
            log.write_text("")
            self.write_turn(log, **options)
            self.assertEqual(lookup(self.home, CWD, TITLE, AT), {"error": "missing"})

    def test_no_database_creation_when_history_is_missing(self):
        path = self.home / "other.sqlite"
        self.db.close()
        (self.home / "state_5.sqlite").rename(path)
        with self.assertRaises(sqlite3.OperationalError):
            lookup(self.home, CWD, TITLE, AT)
        self.assertFalse((self.home / "state_5.sqlite").exists())

    def test_refuses_a_log_outside_sessions(self):
        self.session().symlink_to(self.home / "rollout-one.jsonl")
        with self.assertRaises(ValueError):
            lookup(self.home, CWD, TITLE, AT)
