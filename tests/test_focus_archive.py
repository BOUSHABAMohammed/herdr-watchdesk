"""Only temporary projects and synthetic provider files. Never load the user's home."""

import json
import sqlite3
import sys
import unittest
from contextlib import closing
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "mods/herdr-supervisor"))
import archive

CWD = "/work/a/store"
SID = "00000000-1111-2222-3333-444444444444"
CLAUDE = "00000000-1111-2222-3333-555555555555"
COPILOT = "00000000-1111-2222-3333-666666666666"
SECRET = "synthetic-private-tool-result"


def write_log(path, events):
    path.parent.mkdir(exist_ok=True, parents=True)
    path.write_text("".join(json.dumps(event) + "\n" for event in events))


def codex_event(kind, text, sid=SID):
    content = [{"type": "text" if kind == "UserMessage" else "Text", "text": text}]
    return {"type": "event_msg", "timestamp": "2026-01-01T12:00:00Z",
            "payload": {"type": "item_completed", "thread_id": sid,
                        "item": {"type": kind, "content": content}}}


def claude_event(role, content, **extra):
    return dict({"type": role, "sessionId": CLAUDE, "cwd": CWD,
                 "message": {"role": role, "content": content}}, **extra)


class HistoryTest(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name)
        self.app = self.home / "app"
        self.folder = archive.private_folder(self.app)
        self.first = dict(id="t1", provider="codex", name="Dev", title="Cart | store", cwd=CWD)
        self.second = dict(id="t2", parent="t1", provider="claude", name="QA", pid=17, cwd=CWD)
        self.third = dict(id="t3", provider="copilot", name="Reviewer", session=COPILOT, cwd=CWD)
        self.tab = dict(id="tab-a", name="Checkout", space="space-a", project="Store",
                        path=CWD, machine="Local", agents=[self.first, self.second, self.third])
        self.codex()
        self.claude()
        self.copilot()

    def codex(self):
        self.log = self.home / ".codex/sessions" / f"rollout-{SID}.jsonl"
        write_log(self.log, [
            {"type": "session_meta", "payload": {"id": SID, "cwd": CWD}},
            codex_event("UserMessage", "Fix the basket"),
            codex_event("Reasoning", SECRET), codex_event("CommandExecution", SECRET),
            codex_event("AgentMessage", SECRET, CLAUDE), codex_event("AgentMessage", "BASKET réparé"),
        ])
        self.db = self.home / ".codex/state_5.sqlite"
        with closing(sqlite3.connect(self.db)) as db:
            db.execute("CREATE TABLE threads(id, name, rollout_path, cwd, archived)")
            db.execute("INSERT INTO threads VALUES(?, 'Cart', ?, ?, 0)", (SID, str(self.log), CWD))
            db.execute("INSERT INTO threads VALUES(?, 'Cart', ?, '/other/store', 0)", (CLAUDE, "missing"))
            db.commit()

    def claude(self):
        write_log(self.home / ".claude/sessions/17.json", [dict(pid=17, sessionId=CLAUDE, cwd=CWD)])
        write_log(self.home / f".claude/projects/project/{CLAUDE}.jsonl", [
            claude_event("user", "Test the basket"),
            claude_event("user", SECRET, isMeta=True), claude_event("assistant", SECRET, isSidechain=True),
            claude_event("user", [{"type": "tool_result", "text": SECRET}]),
            claude_event("assistant", [{"type": "thinking", "text": SECRET},
                                       {"type": "text", "text": "Tests passed"}]),
        ])

    def copilot(self):
        write_log(self.home / f".copilot/session-state/{COPILOT}/events.jsonl", [
            {"type": "session.start", "data": {"sessionId": COPILOT, "context": {"cwd": CWD}}},
            {"type": "user.message", "data": {"content": "Review", "transformedContent": SECRET}},
            {"type": "assistant.message", "data": {"content": SECRET, "parentAgentTaskId": "other"}},
            {"type": "assistant.message", "data": {"content": "Basket approved", "reasoningText": SECRET}},
        ])

    def request(self, op="search", **options):
        request = dict({"op": op, "tabs": [self.tab]}, **options)
        return archive.respond(self.folder, self.home, request)

    def save(self):
        return self.request("save", digest=self.request("preview")["digest"])

    def test_snapshot_survives_closed_tab_and_unavailable_providers(self):
        preview = self.request("preview")
        self.assertEqual([e["count"] for e in preview["entries"]], [2, 2, 2])
        self.assertFalse(list(self.folder.iterdir()))
        saved = self.request("save", digest=preview["digest"])["saved"]
        path = self.folder / (saved + ".json")
        self.assertEqual(path.stat().st_mode & 0o777, 0o600)
        self.assertEqual(self.folder.stat().st_mode & 0o777, 0o700)
        self.assertNotIn(SECRET, path.read_text())
        self.assertNotIn('"pid"', path.read_text())
        self.folder = archive.private_folder(self.app)
        self.home = self.home / "disconnected"
        result = self.request(tabs=[], query="basket", scope="Archived")
        self.assertEqual([e["hits"] for e in result["entries"]], [2, 1, 1])
        self.assertTrue(all(e["archive"] == saved for e in result["entries"]))
        page = self.request("read", archive=saved, tab="tab-a", space="space-a", tabs=[],
                            agent="t2", session=CLAUDE, source="Live process")
        self.assertEqual(page["entry"]["agent"]["parent"], "t1")
        self.assertEqual(page["entry"]["path"], CWD)
        self.assertEqual([m["text"] for m in page["messages"]], ["Test the basket", "Tests passed"])

    def test_active_archive_scope_metadata_and_search_hits(self):
        self.assertEqual(self.request(scope="Archived")["total"], 0)
        self.assertEqual(self.request(query="réPARÉ")["total"], 1)
        self.assertEqual(self.request(query=SECRET)["total"], 0)
        one = self.save()["saved"]
        self.assertEqual(self.save()["saved"], one)
        self.assertEqual(len(list(self.folder.glob("*.json"))), 1)
        with self.log.open("a") as stream:
            stream.write(json.dumps(codex_event("AgentMessage", "Another reply")) + "\n")
        two = self.save()["saved"]
        self.assertNotEqual(one, two)
        self.assertEqual(self.request(query="checkout")["total"], 9)
        self.assertEqual(self.request(query=CWD, scope="Active")["total"], 3)
        self.assertEqual(self.request(query="t2", archive=one)["total"], 1)
        self.assertEqual(self.request(query="basket", scope="Archived")["total"], 6)
        self.assertEqual(self.request(query="no such word")["total"], 0)

    def test_save_rejects_changes_and_no_text(self):
        digest = self.request("preview")["digest"]
        write_log(self.log, [codex_event("AgentMessage", "New reply")])
        self.assertIn("error", self.request("save", digest=digest))
        self.tab["agents"] = []
        self.assertIn("error", self.save())
        self.assertIn("error", self.request("preview", tabs=[]))
        self.assertFalse(list(self.folder.iterdir()))

    def test_unavailable_ambiguous_remote_and_partial_sources(self):
        with closing(sqlite3.connect(self.db)) as db:
            db.execute("INSERT INTO threads VALUES(?, 'Cart', 'bad', ?, 0)", (CLAUDE, CWD))
            db.commit()
        self.second["id"] = "other/t2"
        self.third.pop("session")
        self.assertEqual(self.request()["missing"], 3)
        self.assertIn("Ambiguous", self.request()["entries"][0]["agent"]["warning"])
        self.assertIn("error", self.save())
        self.first["session"] = SID
        self.third["excerpt"] = "Last visible line"
        saved = self.save()
        self.assertEqual([e["count"] for e in saved["entries"]], [2, 0, 1])
        self.assertEqual(self.request(scope="Archived", query="visible")["entries"][0]["agent"]["source"],
                         "Terminal excerpt")

    def test_wrong_folder_pid_and_malformed_source_fail_closed(self):
        self.second["pid"] = 81
        self.third["cwd"] = "/other/store"
        self.log.write_text("bad json")
        self.assertEqual(self.request()["missing"], 3)
        self.assertNotIn("saved", self.save())

    def test_corrupt_archive_does_not_hide_valid_results(self):
        self.save()
        (self.folder / "broken.json").write_text("{")
        result = self.request(query="passed", scope="Archived")
        self.assertEqual((result["broken"], result["total"]), (1, 1))

    def test_long_messages_and_hit_navigation(self):
        events = [codex_event("UserMessage", str(n)) for n in range(20)]
        text = "x" * 16000 + "find me"
        write_log(self.log, events + [codex_event("AgentMessage", text), codex_event("UserMessage", "Find me")])
        options = dict(tab="tab-a", space="space-a", agent="t1", session=SID, scope="Active",
                       source="Matched by title and folder", query="FIND ME")
        first = self.request("read", **options)
        self.assertEqual(first["messages"][0]["text"], "find me")
        self.assertEqual(first["nextHit"], 23)
        self.assertEqual(self.request("read", start=23, **options)["prevHit"], 22)
        self.assertIn("error", self.request("read", **dict(options, session=CLAUDE)))

    def test_private_request_cleanup_and_no_overwrite(self):
        with patch.object(sys, "argv", ["archive.py", str(self.app)]):
            key = archive.main()["token"]
            path = self.folder / (key + ".request")
            path.write_text(json.dumps({"op": "search", "scope": "Archived", "tabs": []}))
            sys.argv.append(key)
            self.assertEqual(archive.main()["total"], 0)
            self.assertFalse(path.exists())
        self.folder.chmod(0o755)
        with self.assertRaises(PermissionError):
            archive.private_folder(self.app)

    def test_claude_directory_changes_do_not_cut_a_session_or_link_an_unrelated_project(self):
        path = self.home / f".claude/projects/project/{CLAUDE}.jsonl"
        write_log(path, [claude_event("user", "Switch directory"),
                         claude_event("assistant", "Now in the subfolder", cwd=CWD + "/src")])
        self.assertEqual(self.request(query="subfolder")["total"], 1)
        self.second.update(cwd="/unrelated", session=CLAUDE)
        self.assertEqual(self.request(query="subfolder")["total"], 0)

    def test_excerpts_are_never_substituted_for_a_readable_transcript(self):
        self.first["excerpt"] = SECRET
        self.third.update(remote=True, excerpt=SECRET)
        saved = self.save()
        self.assertEqual(saved["entries"][0]["count"], 2)
        self.assertEqual(saved["entries"][2]["count"], 0)
        self.assertNotIn(SECRET, (self.folder / (saved["saved"] + ".json")).read_text())

    def test_paged_results_and_rejected_outside_source(self):
        self.tab["agents"] = [dict(id=str(i), provider="unknown", excerpt=f"Message {i}") for i in range(31)]
        self.assertEqual(len(self.request()["entries"]), 30)
        self.assertEqual(self.request(offset=30)["entries"][0]["snippet"], "Message 30")
        self.tab["agents"] = [self.first]
        outside = self.home / self.log.name
        outside.write_bytes(self.log.read_bytes())
        with closing(sqlite3.connect(self.db)) as db:
            db.execute("UPDATE threads SET rollout_path=?", (str(outside),))
            db.commit()
        self.assertIn("error", self.save())

    def test_disk_failure_does_not_publish_incomplete_archives(self):
        with patch.object(archive.os, "fsync", side_effect=OSError("full")):
            with self.assertRaises(OSError):
                self.save()
        self.assertFalse(list(self.folder.iterdir()))

    def test_ended_marker_must_match_a_completed_codex_turn(self):
        self.first.update(completed=1700000000456, ended=True)
        self.assertEqual(self.request()["entries"][0]["count"], 0)
        event = codex_event("AgentMessage", "Ready")
        event["payload"].update(turn_id="turn")
        event["payload"]["item"].update(phase="final_answer")
        done = dict(type="event_msg", timestamp="2023-11-14T22:13:20.100Z",
                    payload=dict(type="task_complete", turn_id="turn", last_agent_message="Ready"))
        write_log(self.log, [event, done])
        self.assertEqual(self.request()["entries"][0]["count"], 1)

    def test_conflicting_archive_file_is_kept_and_save_fails(self):
        digest = self.request("preview")["digest"]
        target = self.folder / ("snapshot-" + digest + ".json")
        target.write_text("damaged")
        with self.assertRaises(ValueError):
            self.request("save", digest=digest)
        self.assertEqual(target.read_text(), "damaged")
        self.assertEqual(list(self.folder.iterdir()), [target])


class DeleteHistoryTest(unittest.TestCase):
    def test_validate_snapshot_identity_before_removing_it(self):
        with TemporaryDirectory() as tmp:
            folder = Path(tmp)
            saved = archive.save(folder, dict(id="t", space="s", agents=[]))
            key = saved["archive"]
            path = folder / (key + ".json")
            request = dict(op="delete", archive=key, tab="t", space="s", saved="wrong")
            self.assertIn("error", archive.respond(folder, folder, request))
            self.assertTrue(path.exists())
            for name in ["../victim", "snapshot-../x", "a" * 64, "../" + key]:
                with self.assertRaises(ValueError):
                    archive.delete_snapshot(folder, dict(request, archive=name))
            request.update(saved=saved["saved"])
            self.assertEqual(archive.respond(folder, folder, request), {"deleted": key})
            self.assertFalse(path.exists())
