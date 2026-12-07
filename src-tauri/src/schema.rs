use crate::core;
use std::path::Path;

struct Migration {
    statements: &'static [&'static str],
    tolerant: bool,
}

const MIGRATIONS: &[Migration] = &[
    Migration {
        tolerant: false,
        statements: &[
            "CREATE TABLE users (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              email TEXT UNIQUE NOT NULL,
              display_name TEXT NOT NULL,
              password_hash TEXT NOT NULL,
              created_at TEXT DEFAULT (datetime('now')),
              updated_at TEXT DEFAULT (datetime('now'))
            )",
            "CREATE INDEX idx_users_email ON users(email)",
        ],
    },
    Migration {
        tolerant: false,
        statements: &[
            "CREATE TABLE sessions (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              user_id INTEGER NOT NULL,
              token TEXT UNIQUE NOT NULL,
              created_at TEXT DEFAULT (datetime('now')),
              expires_at TEXT NOT NULL,
              FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            )",
            "CREATE INDEX idx_sessions_token ON sessions(token)",
            "CREATE INDEX idx_sessions_user ON sessions(user_id)",
        ],
    },
    Migration {
        tolerant: false,
        statements: &[
            "CREATE TABLE command_history (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              user_id INTEGER NOT NULL,
              command TEXT NOT NULL,
              cwd TEXT NOT NULL,
              terminal_id TEXT NOT NULL,
              pinned INTEGER DEFAULT 0,
              timestamp INTEGER NOT NULL,
              FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            )",
            "CREATE INDEX idx_history_user ON command_history(user_id)",
            "CREATE INDEX idx_history_timestamp ON command_history(timestamp)",
        ],
    },
    Migration {
        tolerant: false,
        statements: &[
            "CREATE TABLE snippets (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              user_id INTEGER NOT NULL,
              name TEXT NOT NULL,
              command TEXT NOT NULL,
              tags TEXT DEFAULT '[]',
              folder TEXT DEFAULT 'General',
              created_at INTEGER NOT NULL,
              FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            )",
            "CREATE INDEX idx_snippets_user ON snippets(user_id)",
        ],
    },
    Migration {
        tolerant: false,
        statements: &[
            "CREATE TABLE IF NOT EXISTS user_projects (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              user_id INTEGER NOT NULL,
              project_id TEXT NOT NULL UNIQUE,
              name TEXT NOT NULL,
              description TEXT DEFAULT '',
              file_path TEXT,
              created_at TEXT DEFAULT (datetime('now')),
              updated_at TEXT DEFAULT (datetime('now')),
              FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            )",
            "CREATE INDEX IF NOT EXISTS idx_user_projects_user ON user_projects(user_id)",
            "CREATE TABLE IF NOT EXISTS user_recent_projects (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              user_id INTEGER NOT NULL,
              project_id TEXT NOT NULL,
              file_path TEXT NOT NULL,
              name TEXT NOT NULL,
              last_opened TEXT NOT NULL,
              pinned INTEGER DEFAULT 0,
              FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            )",
            "CREATE INDEX IF NOT EXISTS idx_recent_user ON user_recent_projects(user_id)",
        ],
    },
    Migration {
        tolerant: false,
        statements: &[
            "CREATE TABLE IF NOT EXISTS agents (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              user_id INTEGER NOT NULL,
              project_id TEXT,
              name TEXT NOT NULL,
              description TEXT DEFAULT '',
              system_prompt TEXT DEFAULT '',
              avatar TEXT DEFAULT '',
              pinned INTEGER DEFAULT 0,
              created_at TEXT DEFAULT (datetime('now')),
              updated_at TEXT DEFAULT (datetime('now')),
              FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            )",
            "CREATE INDEX IF NOT EXISTS idx_agents_user ON agents(user_id)",
            "CREATE INDEX IF NOT EXISTS idx_agents_project ON agents(project_id)",
        ],
    },
    Migration {
        tolerant: false,
        statements: &[
            "CREATE TABLE IF NOT EXISTS agent_conversations (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              agent_id INTEGER NOT NULL,
              project_id TEXT,
              user_id INTEGER NOT NULL,
              title TEXT DEFAULT 'New Conversation',
              created_at TEXT DEFAULT (datetime('now')),
              updated_at TEXT DEFAULT (datetime('now')),
              FOREIGN KEY (agent_id) REFERENCES agents(id) ON DELETE CASCADE,
              FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            )",
            "CREATE INDEX IF NOT EXISTS idx_conv_agent ON agent_conversations(agent_id)",
            "CREATE INDEX IF NOT EXISTS idx_conv_user ON agent_conversations(user_id)",
        ],
    },
    Migration {
        tolerant: false,
        statements: &[
            "CREATE TABLE IF NOT EXISTS agent_messages (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              conversation_id INTEGER NOT NULL,
              role TEXT NOT NULL CHECK(role IN ('user', 'assistant', 'system')),
              content TEXT NOT NULL,
              timestamp TEXT DEFAULT (datetime('now')),
              FOREIGN KEY (conversation_id) REFERENCES agent_conversations(id) ON DELETE CASCADE
            )",
            "CREATE INDEX IF NOT EXISTS idx_msg_conv ON agent_messages(conversation_id)",
        ],
    },
    Migration {
        tolerant: false,
        statements: &[
            "CREATE TABLE IF NOT EXISTS agent_memory (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              agent_id INTEGER NOT NULL,
              project_id TEXT,
              user_id INTEGER NOT NULL,
              memory_type TEXT NOT NULL CHECK(memory_type IN ('fact', 'preference', 'context', 'note')),
              key TEXT NOT NULL,
              content TEXT NOT NULL,
              created_at TEXT DEFAULT (datetime('now')),
              updated_at TEXT DEFAULT (datetime('now')),
              FOREIGN KEY (agent_id) REFERENCES agents(id) ON DELETE CASCADE,
              FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            )",
            "CREATE INDEX IF NOT EXISTS idx_memory_agent ON agent_memory(agent_id)",
            "CREATE INDEX IF NOT EXISTS idx_memory_project ON agent_memory(project_id)",
        ],
    },
    Migration {
        tolerant: false,
        statements: &[
            "CREATE TABLE notebooks (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              user_id INTEGER NOT NULL,
              name TEXT NOT NULL,
              icon TEXT DEFAULT '📓',
              color TEXT DEFAULT '#6366f1',
              sort_order INTEGER DEFAULT 0,
              created_at TEXT DEFAULT (datetime('now')),
              updated_at TEXT DEFAULT (datetime('now')),
              FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            )",
            "CREATE INDEX IF NOT EXISTS idx_notebooks_user ON notebooks(user_id)",
        ],
    },
    Migration {
        tolerant: false,
        statements: &[
            "CREATE TABLE notes (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              user_id INTEGER NOT NULL,
              notebook_id INTEGER,
              title TEXT NOT NULL DEFAULT 'Untitled',
              content TEXT DEFAULT '',
              tags TEXT DEFAULT '[]',
              category TEXT DEFAULT 'General',
              is_pinned INTEGER DEFAULT 0,
              is_journal INTEGER DEFAULT 0,
              journal_date TEXT,
              template TEXT,
              project_path TEXT,
              word_count INTEGER DEFAULT 0,
              created_at TEXT DEFAULT (datetime('now')),
              updated_at TEXT DEFAULT (datetime('now')),
              FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
              FOREIGN KEY (notebook_id) REFERENCES notebooks(id) ON DELETE SET NULL
            )",
            "CREATE INDEX IF NOT EXISTS idx_notes_user ON notes(user_id)",
            "CREATE INDEX IF NOT EXISTS idx_notes_notebook ON notes(notebook_id)",
            "CREATE INDEX IF NOT EXISTS idx_notes_journal ON notes(is_journal, journal_date)",
            "CREATE INDEX IF NOT EXISTS idx_notes_category ON notes(category)",
            "CREATE INDEX IF NOT EXISTS idx_notes_pinned ON notes(is_pinned)",
        ],
    },
    Migration {
        tolerant: false,
        statements: &[
            "CREATE TABLE study_sessions (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              user_id INTEGER NOT NULL,
              type TEXT NOT NULL DEFAULT 'focus',
              duration_ms INTEGER NOT NULL,
              actual_ms INTEGER NOT NULL,
              note_id INTEGER,
              category TEXT DEFAULT '',
              completed_at TEXT DEFAULT (datetime('now')),
              date TEXT DEFAULT (date('now')),
              FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
              FOREIGN KEY (note_id) REFERENCES notes(id) ON DELETE SET NULL
            )",
            "CREATE INDEX IF NOT EXISTS idx_study_user ON study_sessions(user_id)",
            "CREATE INDEX IF NOT EXISTS idx_study_date ON study_sessions(date)",
        ],
    },
    Migration {
        tolerant: false,
        statements: &[
            "CREATE TABLE IF NOT EXISTS workspaces (
              id TEXT PRIMARY KEY,
              user_id INTEGER NOT NULL,
              name TEXT NOT NULL DEFAULT 'Default Workspace',
              description TEXT DEFAULT '',
              state_json TEXT DEFAULT '{}',
              is_last INTEGER DEFAULT 0,
              created_at TEXT DEFAULT (datetime('now')),
              updated_at TEXT DEFAULT (datetime('now')),
              FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            )",
            "CREATE INDEX IF NOT EXISTS idx_workspaces_user ON workspaces(user_id)",
            "CREATE INDEX IF NOT EXISTS idx_workspaces_last ON workspaces(user_id, is_last)",
            "CREATE TABLE IF NOT EXISTS workspace_recent (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              user_id INTEGER NOT NULL,
              workspace_id TEXT NOT NULL,
              last_opened TEXT DEFAULT (datetime('now')),
              pinned INTEGER DEFAULT 0,
              FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
              FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE
            )",
            "CREATE INDEX IF NOT EXISTS idx_ws_recent_user ON workspace_recent(user_id)",
        ],
    },
    Migration {
        tolerant: false,
        statements: &[
            "CREATE TABLE IF NOT EXISTS trusted_devices (
              id TEXT PRIMARY KEY,
              user_id INTEGER NOT NULL,
              name TEXT NOT NULL DEFAULT 'Unknown Device',
              platform TEXT DEFAULT 'android',
              paired_at TEXT DEFAULT (datetime('now')),
              last_seen TEXT DEFAULT (datetime('now')),
              revoked INTEGER DEFAULT 0,
              FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            )",
            "CREATE INDEX IF NOT EXISTS idx_devices_user ON trusted_devices(user_id)",
        ],
    },
    // Made the old folder-trust table. SpaleStudio has no folder trust any more; the step stays, empty, so
    // every later migration keeps its number.
    Migration { tolerant: false, statements: &[] },
    Migration { tolerant: true, statements: &["ALTER TABLE agents ADD COLUMN last_cwd TEXT DEFAULT NULL"] },
    Migration {
        tolerant: true,
        statements: &["ALTER TABLE command_history ADD COLUMN source TEXT NOT NULL DEFAULT 'terminal'"],
    },
    Migration {
        tolerant: true,
        statements: &["ALTER TABLE trusted_devices ADD COLUMN remember_until TEXT DEFAULT NULL"],
    },
    Migration {
        tolerant: true,
        statements: &[
            "ALTER TABLE workspaces ADD COLUMN project_id TEXT DEFAULT NULL",
            "CREATE INDEX IF NOT EXISTS idx_workspaces_project ON workspaces(user_id, project_id)",
        ],
    },
    Migration {
        tolerant: true,
        statements: &["ALTER TABLE workspaces ADD COLUMN project_name TEXT DEFAULT NULL"],
    },
    Migration {
        tolerant: true,
        statements: &[
            "ALTER TABLE sessions ADD COLUMN user_agent TEXT DEFAULT NULL",
            "ALTER TABLE sessions ADD COLUMN ip TEXT DEFAULT NULL",
        ],
    },
    Migration {
        tolerant: true,
        statements: &[
            "ALTER TABLE sessions ADD COLUMN kind TEXT NOT NULL DEFAULT 'desktop'",
            "UPDATE sessions SET kind = 'web' WHERE user_agent IS NOT NULL",
        ],
    },
    Migration {
        tolerant: false,
        statements: &[
            "CREATE TABLE IF NOT EXISTS board_projects (
              id TEXT PRIMARY KEY,
              user_id INTEGER NOT NULL,
              name TEXT NOT NULL,
              created_at TEXT DEFAULT (datetime('now')),
              FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            )",
            "CREATE INDEX IF NOT EXISTS idx_board_projects_user ON board_projects(user_id)",
            "CREATE TABLE IF NOT EXISTS board_tasks (
              id TEXT PRIMARY KEY,
              user_id INTEGER NOT NULL,
              project_id TEXT NOT NULL,
              title TEXT NOT NULL,
              status TEXT NOT NULL DEFAULT 'todo',
              sort_order INTEGER NOT NULL DEFAULT 0,
              created_at TEXT DEFAULT (datetime('now')),
              updated_at TEXT DEFAULT (datetime('now')),
              FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
              FOREIGN KEY (project_id) REFERENCES board_projects(id) ON DELETE CASCADE
            )",
            "CREATE INDEX IF NOT EXISTS idx_board_tasks_project ON board_tasks(user_id, project_id, status, sort_order)",
        ],
    },
    Migration {
        tolerant: false,
        statements: &[
            "CREATE TABLE IF NOT EXISTS memory_notes (
              id TEXT PRIMARY KEY,
              user_id INTEGER NOT NULL,
              title TEXT NOT NULL,
              body TEXT NOT NULL DEFAULT '',
              created_at TEXT DEFAULT (datetime('now')),
              updated_at TEXT DEFAULT (datetime('now')),
              FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            )",
            "CREATE INDEX IF NOT EXISTS idx_memory_notes_user ON memory_notes(user_id, updated_at DESC)",
        ],
    },
    Migration {
        tolerant: true,
        statements: &["ALTER TABLE board_projects ADD COLUMN spv_project_id TEXT DEFAULT NULL"],
    },
    Migration {
        tolerant: true,
        statements: &["ALTER TABLE board_projects ADD COLUMN last_opened_at TEXT DEFAULT NULL"],
    },
    // Made the old "always trust" preference table; empty for the same reason.
    Migration { tolerant: false, statements: &[] },
    // Folder trust is gone: drop what older builds made. Their indexes go with them.
    Migration {
        tolerant: false,
        statements: &[
            "DROP TABLE IF EXISTS trusted_folders",
            "DROP TABLE IF EXISTS trust_preferences",
        ],
    },
];

#[cfg(test)]
pub const SCHEMA_VERSION: usize = MIGRATIONS.len();

pub fn ensure(path: &Path) -> Result<usize, String> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("could not create {}: {e}", dir.display()))?;
    }
    let conn = rusqlite::Connection::open_with_flags(
        path,
        rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE | rusqlite::OpenFlags::SQLITE_OPEN_CREATE,
    )
    .map_err(|e| format!("could not open {}: {e}", path.display()))?;
    let _ = conn.busy_timeout(std::time::Duration::from_millis(3000));
    let _ = conn.execute_batch("PRAGMA foreign_keys = OFF;");
    migrate(&conn)
}

fn migrate(conn: &rusqlite::Connection) -> Result<usize, String> {
    conn.execute_batch("CREATE TABLE IF NOT EXISTS schema_version (version INTEGER PRIMARY KEY);")
        .map_err(|e| format!("schema_version: {e}"))?;
    let current: i64 = conn
        .query_row("SELECT COALESCE(MAX(version), 0) FROM schema_version", [], |r| r.get(0))
        .map_err(|e| format!("schema_version read: {e}"))?;
    let current = current.max(0) as usize;

    let mut applied = 0;
    for (i, m) in MIGRATIONS.iter().enumerate().skip(current) {
        let number = i + 1;
        conn.execute_batch("BEGIN").map_err(|e| format!("migration {number}: {e}"))?;
        for sql in m.statements {
            match conn.execute_batch(sql) {
                Ok(()) => {}
                Err(_) if m.tolerant => {}
                Err(e) => {
                    let _ = conn.execute_batch("ROLLBACK");
                    return Err(format!("migration {number}: {e}"));
                }
            }
        }
        conn.execute("INSERT INTO schema_version (version) VALUES (?1)", [number as i64])
            .map_err(|e| format!("migration {number}: {e}"))?;
        conn.execute_batch("COMMIT").map_err(|e| format!("migration {number}: {e}"))?;
        applied += 1;
    }
    Ok(applied)
}

pub fn ensure_app_database() -> Result<usize, String> {
    ensure(&core::db_path())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tables(conn: &rusqlite::Connection) -> Vec<String> {
        let mut stmt = conn
            .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
            .unwrap();
        stmt.query_map([], |r| r.get::<_, String>(0)).unwrap().map(|r| r.unwrap()).collect()
    }

    fn columns(conn: &rusqlite::Connection, table: &str) -> Vec<String> {
        let mut stmt = conn.prepare(&format!("PRAGMA table_info({table})")).unwrap();
        stmt.query_map([], |r| r.get::<_, String>(1)).unwrap().map(|r| r.unwrap()).collect()
    }

    #[test]
    fn a_fresh_file_gets_every_table_the_electron_build_makes() {
        let dir = std::env::temp_dir().join(format!("spale-schema-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let path = dir.join("spalestudio.db");
        let applied = ensure(&path).unwrap();
        assert_eq!(applied, SCHEMA_VERSION);

        let conn = rusqlite::Connection::open(&path).unwrap();
        assert_eq!(
            tables(&conn),
            vec![
                "agent_conversations", "agent_memory", "agent_messages", "agents", "board_projects", "board_tasks", "command_history",
            "memory_notes",
                "notebooks", "notes", "schema_version", "sessions", "snippets", "study_sessions",
                "trusted_devices", "user_projects", "user_recent_projects",
                "users", "workspace_recent", "workspaces",
            ]
        );
        assert!(columns(&conn, "workspaces").contains(&"project_name".to_string()));
        assert!(columns(&conn, "sessions").contains(&"kind".to_string()));
        assert!(columns(&conn, "command_history").contains(&"source".to_string()));

        assert_eq!(ensure(&path).unwrap(), 0);
        let v: i64 = conn.query_row("SELECT MAX(version) FROM schema_version", [], |r| r.get(0)).unwrap();
        assert_eq!(v as usize, SCHEMA_VERSION);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_database_from_a_build_with_folder_trust_loses_its_trust_tables() {
        let dir = std::env::temp_dir().join(format!("spale-schema-trust-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("spalestudio.db");
        {
            let conn = rusqlite::Connection::open(&path).unwrap();
            conn.execute_batch("CREATE TABLE schema_version (version INTEGER PRIMARY KEY);").unwrap();
            for version in 1..SCHEMA_VERSION {
                conn.execute("INSERT INTO schema_version (version) VALUES (?1)", [version as i64]).unwrap();
            }
            conn.execute_batch(
                "CREATE TABLE trusted_folders (id INTEGER PRIMARY KEY, user_id INTEGER, folder_path TEXT);
                 CREATE UNIQUE INDEX idx_trusted_folders_path ON trusted_folders(user_id, folder_path);
                 INSERT INTO trusted_folders (user_id, folder_path) VALUES (0, 'D:/somewhere');
                 CREATE TABLE trust_preferences (id INTEGER PRIMARY KEY, always_trust INTEGER);",
            )
            .unwrap();
        }
        assert_eq!(ensure(&path).unwrap(), 1, "only the drop step runs");
        let conn = rusqlite::Connection::open(&path).unwrap();
        let names = tables(&conn);
        assert!(!names.iter().any(|t| t == "trusted_folders" || t == "trust_preferences"), "{names:?}");
        let indexes: i64 = conn
            .query_row("SELECT COUNT(*) FROM sqlite_master WHERE name = 'idx_trusted_folders_path'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(indexes, 0);
        drop(conn);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_file_the_electron_build_wrote_is_already_current() {
        let dir = std::env::temp_dir().join(format!("spale-schema-electron-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("spalestudio.db");
        {
            let conn = rusqlite::Connection::open(&path).unwrap();
            migrate(&conn).unwrap();
        }
        assert_eq!(ensure(&path).unwrap(), 0);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
