use super::model::{Binding, Context, Plan, Result};
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::Path;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Receipt {
    pub schema: u8,
    pub request_id: String,
    pub commit_id: String,
    pub binding: Binding,
    pub request: Value,
    pub before: Context,
    pub after: Context,
    pub committed_at: u64,
    pub record: Value,
}
fn read_on(conn: &rusqlite::Connection, id: &str) -> Result<Option<Receipt>> {
    let raw: Option<String> = conn
        .query_row(
            "SELECT receipt FROM workflow_receipts WHERE request_id=?1",
            [id],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    raw.map(|r| serde_json::from_str(&r).map_err(|e| e.to_string()))
        .transpose()
}
pub fn read(path: &Path, id: &str) -> Result<Option<Receipt>> {
    let _lock = crate::swarm_history::WRITE_LOCK
        .lock()
        .map_err(|_| "history_unavailable")?;
    read_on(&crate::swarm_history::open(path)?, id)
}
pub fn list(path: &Path, binding: &Binding) -> Result<Vec<Receipt>> {
    let _lock = crate::swarm_history::WRITE_LOCK
        .lock()
        .map_err(|_| "history_unavailable")?;
    let conn = crate::swarm_history::open(path)?;
    let mut stmt=conn.prepare("SELECT receipt FROM workflow_receipts WHERE project=?1 AND workspace=?2 AND incarnation=?3 ORDER BY committed_at,request_id").map_err(|e|e.to_string())?;
    let rows = stmt
        .query_map(
            params![
                binding.project_id.as_deref().unwrap_or(""),
                binding.workspace_id,
                binding.swarm_created_at as i64
            ],
            |r| r.get::<_, String>(0),
        )
        .map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for row in rows {
        let r: Receipt =
            serde_json::from_str(&row.map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
        if r.binding == *binding {
            out.push(r)
        }
    }
    Ok(out)
}
fn bound_record(conn: &rusqlite::Connection, b: &Binding) -> Result<Value> {
    let project = b.project_id.as_deref().unwrap_or("");
    let hidden: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM hidden_swarms WHERE project=?1 AND workspace=?2)",
            params![project, b.workspace_id],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    if hidden {
        return Err("workspace_closed".into());
    }
    let raw: Option<String> = conn
        .query_row(
            "SELECT record FROM swarms WHERE project=?1 AND workspace=?2",
            params![project, b.workspace_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let record: Value =
        serde_json::from_str(&raw.ok_or("workspace_missing")?).map_err(|e| e.to_string())?;
    if record["workspaceId"].as_str() != Some(&b.workspace_id)
        || record["createdAt"].as_u64() != Some(b.swarm_created_at)
        || record["rootPath"].as_str() != Some(&b.root_path)
        || record["projectId"].as_str() != b.project_id.as_deref()
    {
        return Err("stale_binding".into());
    }
    Ok(record)
}
pub fn current_binding(path: &Path, b: &Binding) -> Result<()> {
    let _lock = crate::swarm_history::WRITE_LOCK
        .lock()
        .map_err(|_| "history_unavailable")?;
    let conn = crate::swarm_history::open(path)?;
    let r = bound_record(&conn, b)?;
    if Context::from_record(&r)?.scope_id != b.scope_id {
        return Err("stale_binding".into());
    }
    Ok(())
}
pub fn check(path: &Path, b: &Binding, c: &Context) -> Result<()> {
    let _lock = crate::swarm_history::WRITE_LOCK
        .lock()
        .map_err(|_| "history_unavailable")?;
    let conn = crate::swarm_history::open(path)?;
    if Context::from_record(&bound_record(&conn, b)?)? != *c {
        return Err("stale_context".into());
    }
    Ok(())
}
pub(super) fn commit(
    path: &Path,
    binding: &Binding,
    context: &Context,
    request: &Value,
    plan: &Plan,
    commit_id: &str,
    at: u64,
) -> Result<Receipt> {
    commit_inner(path, binding, context, request, plan, commit_id, at, false)
}
fn commit_inner(
    path: &Path,
    binding: &Binding,
    context: &Context,
    request: &Value,
    plan: &Plan,
    commit_id: &str,
    at: u64,
    fail_before_commit: bool,
) -> Result<Receipt> {
    let request_id = request["requestId"]
        .as_str()
        .filter(|s| super::model::valid_id(s))
        .ok_or("invalid_request")?;
    let _lock = crate::swarm_history::WRITE_LOCK
        .lock()
        .map_err(|_| "history_unavailable")?;
    let mut conn = crate::swarm_history::open(path)?;
    let tx = conn
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    if let Some(r) = read_on(&tx, request_id)? {
        if r.binding != *binding || r.request != *request {
            return Err("receipt_binding_mismatch".into());
        }
        bound_record(&tx, binding)?;
        return Ok(r);
    }
    let mut record = bound_record(&tx, binding)?;
    let actual = Context::from_record(&record)?;
    if actual != *context {
        return Err("stale_context".into());
    }
    let previous_at:Option<i64>=tx.query_row("SELECT MAX(committed_at) FROM workflow_receipts WHERE project=?1 AND workspace=?2 AND incarnation=?3",params![binding.project_id.as_deref().unwrap_or(""),binding.workspace_id,binding.swarm_created_at as i64],|r|r.get(0)).map_err(|e|e.to_string())?;
    let at = at.max(previous_at.map(|n| n as u64 + 1).unwrap_or(0));
    let at = at.max(
        actual
            .tasks
            .iter()
            .map(|t| t.updated_at)
            .max()
            .unwrap_or(0)
            .checked_add(1)
            .ok_or("invalid_timestamp")?,
    );
    if at > 9_007_199_254_740_991 {
        return Err("invalid_timestamp".into());
    }
    let after = actual.apply(&mut record, plan, commit_id, at)?;
    let projection = serde_json::json!({"workspaceId":binding.workspace_id,"createdAt":binding.swarm_created_at,"rootPath":binding.root_path,"projectId":binding.project_id,"workflowRevision":commit_id,
      "agents":record["agents"].as_array().unwrap().iter().filter(|a|plan.roles.iter().any(|r|a["id"]==r.agent_id)).map(|a|serde_json::json!({"id":a["id"],"createdAt":a["createdAt"],"role":a["role"]})).collect::<Vec<_>>(),
      "tasks":record["tasks"].as_array().unwrap().iter().filter(|t|plan.task_owners.iter().any(|c|t["id"]==c.task_id)).map(|t|serde_json::json!({"id":t["id"],"createdAt":t["createdAt"],"ownerAgentLabel":t["ownerAgentLabel"],"status":t["status"],"updatedAt":t["updatedAt"],"updatedBy":"Operator","authorAgentIds":t["authorAgentIds"],"authorHistoryComplete":t["authorHistoryComplete"],"fieldVersions":t["fieldVersions"]})).collect::<Vec<_>>()});
    let receipt = Receipt {
        schema: 1,
        request_id: request_id.into(),
        commit_id: commit_id.into(),
        binding: binding.clone(),
        request: request.clone(),
        before: actual,
        after,
        committed_at: at,
        record: projection,
    };
    tx.execute(
        "UPDATE swarms SET record=?3,metadata=?4 WHERE project=?1 AND workspace=?2",
        params![
            binding.project_id.as_deref().unwrap_or(""),
            binding.workspace_id,
            record.to_string(),
            crate::swarm_history::metadata(&record).to_string()
        ],
    )
    .map_err(|e| e.to_string())?;
    tx.execute("INSERT INTO workflow_receipts(request_id,project,workspace,incarnation,committed_at,receipt) VALUES(?1,?2,?3,?4,?5,?6)",params![request_id,binding.project_id.as_deref().unwrap_or(""),binding.workspace_id,binding.swarm_created_at as i64,at as i64,serde_json::to_string(&receipt).map_err(|e|e.to_string())?]).map_err(|e|e.to_string())?;
    if fail_before_commit {
        return Err("injected_failure_before_commit".into());
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(receipt)
}
#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use serde_json::json;
    pub(crate) fn setup() -> (
        std::path::PathBuf,
        std::path::PathBuf,
        Binding,
        Context,
        Plan,
        Value,
    ) {
        let temp =
            std::env::temp_dir().join(format!("spale-workflow-test-{}", crate::core::new_uuid()));
        let path = temp.join("history.sqlite");
        let (r, c, p) = super::super::model::tests::fixture();
        let b = Binding {
            workspace_id: c.workspace_id.clone(),
            scope_id: c.scope_id.clone(),
            swarm_created_at: c.swarm_created_at,
            root_path: r["rootPath"].as_str().unwrap().into(),
            project_id: Some("project".into()),
        };
        let conn = crate::swarm_history::open(&path).unwrap();
        conn.execute(
            "INSERT INTO swarms VALUES(?1,?2,?3,?4)",
            params![
                "project",
                b.workspace_id,
                r.to_string(),
                crate::swarm_history::metadata(&r).to_string()
            ],
        )
        .unwrap();
        (
            temp,
            path,
            b,
            c,
            p,
            json!({"requestId":"request-1","actor":{"kind":"operator"}}),
        )
    }
    #[test]
    fn atomic_receipt_and_snapshot_survive_reopen() {
        let (_tmp, path, b, c, p, r) = setup();
        let saved = commit(&path, &b, &c, &r, &p, "commit", 999).unwrap();
        let loaded = read(&path, "request-1").unwrap().unwrap();
        assert_eq!(loaded.commit_id, saved.commit_id);
        let conn = crate::swarm_history::open(&path).unwrap();
        assert_eq!(
            bound_record(&conn, &b).unwrap()["workflowRevision"],
            "commit"
        );
        assert_eq!(list(&path, &b).unwrap().len(), 1);
    }
    #[test]
    fn crash_before_commit_rolls_back_every_field_and_receipt() {
        let (_tmp, path, b, c, p, r) = setup();
        assert!(commit_inner(&path, &b, &c, &r, &p, "commit", 999, true).is_err());
        assert!(read(&path, "request-1").unwrap().is_none());
        check(&path, &b, &c).unwrap();
    }
    #[test]
    fn retry_after_lost_reply_returns_original_commit() {
        let (_tmp, path, b, c, p, r) = setup();
        commit(&path, &b, &c, &r, &p, "first", 999).unwrap();
        let retry = commit(&path, &b, &c, &r, &p, "second", 1000).unwrap();
        assert_eq!(retry.commit_id, "first");
        assert_eq!(list(&path, &b).unwrap().len(), 1);
    }
    #[test]
    fn same_request_cannot_cross_binding_or_actor() {
        let (_tmp, path, b, c, p, r) = setup();
        commit(&path, &b, &c, &r, &p, "first", 999).unwrap();
        let mut wrong = b.clone();
        wrong.swarm_created_at += 1;
        assert!(commit(&path, &wrong, &c, &r, &p, "second", 1000).is_err());
        let mut forged = r.clone();
        forged["actor"] = json!({"kind":"agent"});
        assert!(commit(&path, &b, &c, &forged, &p, "second", 1000).is_err());
    }
    #[test]
    fn changed_task_cannot_commit_against_published_revision() {
        let (_tmp, path, b, c, p, r) = setup();
        let conn = crate::swarm_history::open(&path).unwrap();
        let mut record = bound_record(&conn, &b).unwrap();
        record["tasks"][0]["updatedAt"] = json!(501);
        conn.execute("UPDATE swarms SET record=?1", [record.to_string()])
            .unwrap();
        assert_eq!(
            commit(&path, &b, &c, &r, &p, "first", 999).unwrap_err(),
            "stale_context"
        );
        assert!(read(&path, "request-1").unwrap().is_none());
    }
    #[test]
    fn forgotten_workspace_is_never_resurrected() {
        let (_tmp, path, b, c, p, r) = setup();
        let conn = crate::swarm_history::open(&path).unwrap();
        conn.execute(
            "INSERT INTO hidden_swarms VALUES('project',?1)",
            [&b.workspace_id],
        )
        .unwrap();
        assert_eq!(
            commit(&path, &b, &c, &r, &p, "first", 999).unwrap_err(),
            "workspace_closed"
        );
        assert!(read(&path, "request-1").unwrap().is_none());
    }
    #[test]
    fn native_renderer_fixture() {
        let (_, path, b, c, p, r) = setup();
        let mut request = r;
        request["schema"] = serde_json::json!(1);
        request["plan"] = serde_json::json!(p);
        request["state"] = serde_json::json!("applying");
        request["createdAt"] = serde_json::json!(100);
        request["expiresAt"] = serde_json::json!(900100);
        let receipt = commit(&path, &b, &c, &request, &p, &"a".repeat(48), 999).unwrap();
        println!(
            "WORKFLOW_FIXTURE={}",
            serde_json::to_string(&receipt).unwrap()
        );
    }
    #[test]
    fn same_clock_commits_have_a_durable_total_order() {
        let (_, path, b, c, mut p, mut r) = setup();
        p.task_owners.clear();
        let first = commit(&path, &b, &c, &r, &p, "first", 999).unwrap();
        let after = first.after;
        let mut next = p.clone();
        next.roster_revision = after.roster_revision.clone();
        next.task_revision = after.task_revision.clone();
        next.roles = vec![super::super::model::RoleChange {
            agent_id: "b".into(),
            expected_role: super::super::model::Role::Builder,
            new_role: super::super::model::Role::Scout,
        }];
        next.coordinator.expected_agent_id = Some("c".into());
        r["requestId"] = json!("request-2");
        let second = commit(&path, &b, &after, &r, &next, "second", 999).unwrap();
        assert_eq!(second.committed_at, 1000);
        let receipts = list(&path, &b).unwrap();
        assert_eq!(receipts[0].commit_id, "first");
        assert_eq!(receipts[1].commit_id, "second");
    }
}
