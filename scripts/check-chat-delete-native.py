#!/usr/bin/env python3
"""Production SQL regression on isolated SQLite; source contracts are labelled.
No Rust compilation, app/profile data, CLI models or native processes are used.
"""
from pathlib import Path
import re
import sqlite3

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "src-tauri" / "src"
store = (SRC / "chat_store.rs").read_text(encoding="utf-8")
files = (SRC / "chat_files.rs").read_text(encoding="utf-8")
runtime = (SRC / "chat_runtime.rs").read_text(encoding="utf-8")
count = 0

def body(source, name):
    start = source.index("fn " + name + "(")
    end = re.search(r"\n(?:pub )?fn ", source[start + 3:])
    return source[start:] if not end else source[start:start + 3 + end.start()]

def sql(source):
    return [m.group(1).replace(r'\"', '"').replace(r'\n', '\n')
            for m in re.finditer(r'"((?:[^"\\]|\\.)*)"', source, re.S)
            if m.group(1).lstrip().startswith(("PRAGMA", "CREATE TABLE", "ALTER TABLE", "DELETE FROM", "UPDATE threads", "INSERT INTO"))]

schema = sql(body(store, "open"))
purge = [statement for statement in sql(body(store, "delete_at")) if statement.startswith(("DELETE", "UPDATE"))]
# items, turns, provider_epochs (provider-local item namespaces since 4be58fa),
# chat_attachments, then the tombstone UPDATE.
assert len(purge) == 5
PAYLOADS = ["items", "turns", "provider_epochs", "chat_attachments"]

def fixture():
    db = sqlite3.connect(":memory:")
    for statement in schema:
        if statement.startswith(("PRAGMA journal_mode", "CREATE TABLE", "ALTER TABLE")):
            db.executescript(statement)
    for thread in ["remove", "keep"]:
        db.execute("INSERT INTO threads(id,provider,cwd,title,mode,created_at,updated_at,draft,native_id,last_error) VALUES(?,?,?,?,?,?,?,?,?,?)",
                   (thread, "fixture", "/fixture/" + thread, "private-title", "ask", 1, 2, b"opaque-draft", "private-native", "private-error"))
        db.execute("INSERT INTO items(thread,id,kind,text,created_at,attachments) VALUES(?,?,?,?,?,?)", (thread, "item", "user", "private-message", 1, "[fixture]"))
        db.execute("INSERT INTO turns(id,thread,request,status,started_at,error) VALUES(?,?,?,?,?,?)", ("turn-" + thread, thread, "request", "failed", 1, "private-turn-error"))
        db.execute("INSERT INTO chat_attachments(id,thread,metadata) VALUES(?,?,?)", ("attachment-" + thread, thread, "private-path"))
        db.execute("INSERT INTO provider_epochs(thread,namespace) VALUES(?,?)", (thread, "private-namespace"))
    db.commit()
    return db

def run_purge(db):
    with db:
        for statement in purge:
            db.execute(statement, ("remove", 99) if "?2" in statement else ("remove",))

def check(name, fn):
    global count
    fn()
    count += 1
    print("PASS", name)

def payloads():
    db = fixture()
    kept = db.execute("SELECT * FROM threads WHERE id='keep'").fetchone()
    run_purge(db)
    for table in PAYLOADS:
        assert db.execute(f"SELECT count(*) FROM {table} WHERE thread='remove'").fetchone()[0] == 0
        assert db.execute(f"SELECT count(*) FROM {table} WHERE thread='keep'").fetchone()[0] == 1
    row = db.execute("SELECT provider,cwd,title,native_id,draft,last_error,deleted FROM threads WHERE id='remove'").fetchone()
    assert row == ("", "", "", None, None, None, 1)
    assert db.execute("SELECT * FROM threads WHERE id='keep'").fetchone() == kept
    db.close()
check("production SQL removes every payload and preserves the other thread", payloads)

def rollback():
    db = fixture()
    db.executescript("CREATE TRIGGER block_purge BEFORE UPDATE ON threads WHEN NEW.deleted=1 BEGIN SELECT RAISE(ABORT,'fixture failure'); END;")
    try: run_purge(db)
    except sqlite3.IntegrityError: pass
    else: raise AssertionError("fixture must reject purge")
    for table in PAYLOADS:
        assert db.execute(f"SELECT count(*) FROM {table} WHERE thread='remove'").fetchone()[0] == 1
    assert db.execute("SELECT deleted FROM threads WHERE id='remove'").fetchone()[0] == 0
    db.close()
check("transaction failure retains visible thread and all database payloads", rollback)

def late_metadata():
    db = fixture(); run_purge(db)
    for name, args in [("set_native_id_at", ("remove", "late-private-id", 100)), ("set_status_at", ("remove", "failed", "late-private-error", 100)), ("set_usage_at", ("remove", 50, 60, 9.5, 100))]:
        statement = next(s for s in sql(body(store, name)) if s.startswith("UPDATE threads"))
        db.execute(statement, args)
    assert db.execute("SELECT native_id,last_error,usage_in,usage_out,updated_at FROM threads WHERE id='remove'").fetchone() == (None, None, 0, 0, 99)
    db.close()
check("production late-event SQL cannot repopulate a cleared tombstone", late_metadata)

def identity_fence():
    db = fixture(); run_purge(db)
    try: db.execute("INSERT INTO threads(id,provider,cwd,title,mode,created_at,updated_at) VALUES('remove','','','','ask',1,1)")
    except sqlite3.IntegrityError: pass
    else: raise AssertionError("tombstone identity was reusable")
    db.close()
check("minimal tombstone still prevents stale identity recreation", identity_fence)

def guards():
    for name, marker in [("upsert_item_at", '"INSERT INTO items'), ("begin_turn_at", '"INSERT INTO turns')]:
        source = body(store, name)
        assert source.index("lookup(&") < source.index(marker)
    assert "AND deleted=0" in body(store, "set_native_id_at")
check("source contract: item/turn writes revalidate nondeleted identity under writer lock", guards)

def file_gate():
    source = body(files, "snapshot")
    assert source.index("store::summary_at") < source.index("fs::create_dir")
    source = body(files, "delete_thread")
    assert source.index("FILES.lock") < source.index("store::summary_at") < source.index("collect_owned_files") < source.index("store::delete_at")
    assert "remove_dir_all" not in source
    assert 'for segment in [".spale", "chat-files", id]' in source
    assert "source_path" not in source
    assert "metadata.file_attributes() & 0x400" in files
check("source contract: upload/delete share lock and exact nonlinked snapshot path", file_gate)

def runtime_gate():
    source = body(runtime, "delete")
    assert source.index("self.live.lock") < source.index("stop_confirmed()?") < source.index("delete_thread") < source.index('"removed"')
    assert "store::summary_at(&self.path, id)?" in body(runtime, "live_for")
check("source contract: verified stop precedes purge/ack and stale send is revalidated", runtime_gate)

def provider_coverage():
    for provider in ["claude", "codex", "opencode", "kimi", "cline"]:
        source = (SRC / "chat_providers" / (provider + ".rs")).read_text(encoding="utf-8")
        start = source.index("fn stop_confirmed(&mut self)")
        end = source.index("fn stop(&mut self)", start)
        contract = source[start:end]
        assert "kill_confirmed()?" in contract
        assert contract.index("kill_confirmed()?") < contract.index(".take()")
    process = (SRC / "chat_process.rs").read_text(encoding="utf-8")
    contract = body(process, "kill_confirmed")
    assert "wait_empty" in contract and "child.try_wait()" in contract
    assert "Err(_) => return Err(" in contract
check("source contract: all five providers retain owned handle until exit verification", provider_coverage)
def trace_receipts():
    source = (SRC / "chat_traces.rs").read_text(encoding="utf-8")
    db = sqlite3.connect(":memory:")
    for statement in sql(body(source, "index")):
        if statement.startswith("CREATE TABLE"):
            db.executescript(statement)
    db.executemany("INSERT INTO traces(token,thread,root) VALUES(?,?,?)", [("one", "remove", "/safe/a"), ("two", "keep", "/safe/b")])
    delete = next(statement for statement in sql(body(source, "purge")) if statement.startswith("DELETE FROM traces"))
    db.execute(delete, ("remove",))
    assert db.execute("SELECT token,thread FROM traces").fetchall() == [("two", "keep")]
    db.close()
check("production trace SQL deletes only exact-thread ownership receipts", trace_receipts)

def bounded_and_owned_contract():
    process = (SRC / "chat_process.rs").read_text(encoding="utf-8")
    shutdown = process.split("pub fn kill_confirmed(&self)", 1)[1].split("fn write_trace_tail", 1)[0]
    assert "self.kill()" not in shutdown and "child.wait()" not in shutdown
    assert "try_lock()" in shutdown and "deadline" in shutdown and "JoinHandle::is_finished" in shutdown
    trace = (SRC / "chat_traces.rs").read_text(encoding="utf-8")
    creation = body(trace, "create")
    assert creation.index("tx.commit()") < creation.index('writeln!(file, "{header}")')
    assert "create_new(true)" in creation and "append(true)" not in trace
    assert 'value.get("spaleChatTrace") != Some(&self.witness())' in trace
    assert "purge_thread_traces(db, id)?" in body(files, "delete_thread")
check("source contract: bounded shutdown and durable trace receipt precede private writes", bounded_and_owned_contract)
print(f"\n{count} checks passed (5 executable production-SQL checks; 5 source contracts). Rust tests are authored, not executed.")
