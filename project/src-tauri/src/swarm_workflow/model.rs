use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

pub type Result<T> = std::result::Result<T, String>;
const MAX_SAFE: u64 = 9_007_199_254_740_991;
pub fn valid_id(s: &str) -> bool {
    !s.trim().is_empty()
        && s.encode_utf16().count() <= 512
        && !s.chars().any(|c| c <= '\u{1f}' || c == '\u{7f}')
}
fn id(v: &Value) -> Result<String> {
    v.as_str()
        .filter(|s| valid_id(s))
        .map(str::to_owned)
        .ok_or_else(|| "invalid_identity".into())
}
fn time(v: &Value) -> Result<u64> {
    v.as_u64()
        .filter(|v| *v <= MAX_SAFE)
        .ok_or_else(|| "invalid_timestamp".into())
}
fn strings(v: Option<&Value>) -> Result<Vec<String>> {
    let mut a = match v {
        None => vec![],
        Some(v) => v
            .as_array()
            .ok_or("invalid_set")?
            .iter()
            .map(id)
            .collect::<Result<Vec<_>>>()?,
    };
    a.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
    a.dedup();
    Ok(a)
}
fn ordered_ids<'a>(ids: impl Iterator<Item = &'a str>) -> bool {
    let mut prev = None;
    for s in ids {
        if !valid_id(s)
            || prev.is_some_and(|p: &str| {
                p.encode_utf16().cmp(s.encode_utf16()) != std::cmp::Ordering::Less
            })
        {
            return false;
        }
        prev = Some(s)
    }
    true
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    Coordinator,
    Builder,
    Scout,
    Reviewer,
    Verifier,
    Custom,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Agent {
    pub id: String,
    pub workspace_id: String,
    pub created_at: u64,
    pub label: String,
    pub role: Role,
    pub session_id: Option<String>,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Task {
    pub id: String,
    pub workspace_id: String,
    pub created_at: u64,
    pub owner_agent_id: Option<String>,
    pub reviewer_agent_id: Option<String>,
    pub review_state: Option<String>,
    pub status: String,
    pub goal_id: String,
    pub depends_on: Vec<String>,
    pub updated_at: u64,
    pub author_agent_ids: Vec<String>,
    pub author_history_complete: bool,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Context {
    pub schema: u8,
    pub workspace_id: String,
    pub scope_id: String,
    pub swarm_created_at: u64,
    pub roster_revision: String,
    pub task_revision: String,
    pub coordinator_agent_id: Option<String>,
    pub agents: Vec<Agent>,
    pub tasks: Vec<Task>,
    pub removed_task_ids: Vec<String>,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RoleChange {
    pub agent_id: String,
    pub expected_role: Role,
    pub new_role: Role,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OwnerChange {
    pub task_id: String,
    pub expected_owner_agent_id: Option<String>,
    pub new_owner_agent_id: Option<String>,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Coordinator {
    pub expected_agent_id: Option<String>,
    pub new_agent_id: Option<String>,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Plan {
    pub schema: u8,
    pub workspace_id: String,
    pub scope_id: String,
    pub roster_revision: String,
    pub task_revision: String,
    pub roles: Vec<RoleChange>,
    pub task_owners: Vec<OwnerChange>,
    pub coordinator: Coordinator,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Actor {
    Operator,
    Agent {
        #[serde(rename = "agentId")]
        agent_id: String,
        #[serde(rename = "sessionId")]
        session_id: String,
        #[serde(rename = "archiveId")]
        archive_id: String,
        generation: String,
    },
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Binding {
    pub workspace_id: String,
    pub scope_id: String,
    pub swarm_created_at: u64,
    pub root_path: String,
    pub project_id: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RosterAgent<'a> {
    id: &'a str,
    workspace_id: &'a str,
    created_at: u64,
    label: &'a str,
    role: &'a Role,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RosterRevision<'a> {
    workspace_id: &'a str,
    scope_id: &'a str,
    swarm_created_at: u64,
    agents: Vec<RosterAgent<'a>>,
    coordinator_agent_id: &'a Option<String>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TaskRevision<'a> {
    workspace_id: &'a str,
    scope_id: &'a str,
    swarm_created_at: u64,
    tasks: &'a Vec<Task>,
    removed_task_ids: &'a Vec<String>,
}

pub fn scope_id(workspace: &str) -> String {
    let (mut a, mut b) = (0xdeadbeefu32, 0x41c6ce57u32);
    for c in workspace.encode_utf16() {
        a = (a ^ c as u32).wrapping_mul(2654435761);
        b = (b ^ c as u32).wrapping_mul(1597334677)
    }
    a = (a ^ (a >> 16)).wrapping_mul(2246822507) ^ (b ^ (b >> 13)).wrapping_mul(3266489909);
    b = (b ^ (b >> 16)).wrapping_mul(2246822507) ^ (a ^ (a >> 13)).wrapping_mul(3266489909);
    format!("{:06x}{:08x}", b & 2097151, a)
}
impl Context {
    pub fn refresh_revisions(&mut self) -> Result<()> {
        self.agents
            .sort_by(|a, b| a.id.encode_utf16().cmp(b.id.encode_utf16()));
        self.tasks
            .sort_by(|a, b| a.id.encode_utf16().cmp(b.id.encode_utf16()));
        let roster = RosterRevision {
            workspace_id: &self.workspace_id,
            scope_id: &self.scope_id,
            swarm_created_at: self.swarm_created_at,
            agents: self
                .agents
                .iter()
                .map(|a| RosterAgent {
                    id: &a.id,
                    workspace_id: &a.workspace_id,
                    created_at: a.created_at,
                    label: &a.label,
                    role: &a.role,
                })
                .collect(),
            coordinator_agent_id: &self.coordinator_agent_id,
        };
        self.roster_revision = "roster-v1:".to_owned()
            + &serde_json::to_string(&roster).map_err(|_| "invalid_context")?;
        self.task_revision = "tasks-v1:".to_owned()
            + &serde_json::to_string(&TaskRevision {
                workspace_id: &self.workspace_id,
                scope_id: &self.scope_id,
                swarm_created_at: self.swarm_created_at,
                tasks: &self.tasks,
                removed_task_ids: &self.removed_task_ids,
            })
            .map_err(|_| "invalid_context")?;
        if self.roster_revision.len() > 4 * 1024 * 1024
            || self.task_revision.len() > 4 * 1024 * 1024
        {
            return Err("context_too_large".into());
        }
        Ok(())
    }
    pub fn from_record(record: &Value) -> Result<Self> {
        if ["historyCold", "historyFallback", "historyError"]
            .iter()
            .any(|k| {
                record[*k].as_bool() == Some(true)
                    || record[*k].as_str().is_some_and(|s| !s.is_empty())
            })
        {
            return Err("incomplete_history".into());
        }
        let ws = id(&record["workspaceId"])?;
        let created = time(&record["createdAt"])?;
        let raw_agents = record["agents"]
            .as_array()
            .filter(|a| a.len() <= 128)
            .ok_or("invalid_agents")?;
        let raw_tasks = record["tasks"]
            .as_array()
            .filter(|a| a.len() <= 10000)
            .ok_or("invalid_tasks")?;
        if record["historyTaskCount"]
            .as_u64()
            .is_some_and(|n| n > raw_tasks.len() as u64)
        {
            return Err("incomplete_history".into());
        }
        let mut labels = HashMap::new();
        let mut ids = HashSet::new();
        let mut sessions = HashSet::new();
        let mut scopes = HashSet::new();
        let mut agents = vec![];
        for a in raw_agents {
            let agent_id = id(&a["id"])?;
            let label = id(&a["label"])?;
            if a["workspaceId"] != ws
                || !ids.insert(agent_id.clone())
                || labels.insert(label.clone(), agent_id.clone()).is_some()
            {
                return Err("ambiguous_agent".into());
            }
            if let Some(scope) = a.get("swarmScopeId") {
                let scope = id(scope)?;
                if scope.len() != 14
                    || !scope
                        .bytes()
                        .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
                {
                    return Err("invalid_scope".into());
                }
                scopes.insert(scope);
            }
            let session_id = if a["sessionId"].is_null() {
                None
            } else {
                Some(id(&a["sessionId"])?)
            };
            if session_id
                .as_ref()
                .is_some_and(|s| !sessions.insert(s.clone()))
            {
                return Err("ambiguous_session".into());
            }
            agents.push(Agent {
                id: agent_id,
                workspace_id: ws.clone(),
                created_at: time(&a["createdAt"])?,
                label,
                role: serde_json::from_value(a["role"].clone()).map_err(|_| "invalid_role")?,
                session_id,
            });
        }
        if scopes.len() > 1 {
            return Err("ambiguous_scope".into());
        }
        let coordinators: Vec<_> = agents
            .iter()
            .filter(|a| a.role == Role::Coordinator)
            .collect();
        if coordinators.len() > 1 {
            return Err("ambiguous_coordinator".into());
        }
        let coordinator_agent_id = coordinators.first().map(|a| a.id.clone());
        let removed_task_ids = strings(record.get("removedTaskIds"))?;
        let mut task_ids = HashSet::new();
        let mut tasks = vec![];
        for t in raw_tasks {
            let task_id = id(&t["id"])?;
            if t["workspaceId"] != ws
                || removed_task_ids.contains(&task_id)
                || !task_ids.insert(task_id.clone())
            {
                return Err("ambiguous_task".into());
            }
            let owner = if t.get("ownerAgentLabel").is_none() {
                None
            } else {
                Some(
                    labels
                        .get(&id(&t["ownerAgentLabel"])?)
                        .ok_or("unknown_owner")?
                        .clone(),
                )
            };
            let (reviewer, review_state) = if t["review"].is_null() {
                (None, None)
            } else {
                let r = &t["review"];
                let who = labels
                    .get(&id(&r["reviewerAgentLabel"])?)
                    .ok_or("unknown_reviewer")?
                    .clone();
                let state = id(&r["state"])?;
                if !["queued", "active", "returned", "approved", "unavailable"]
                    .contains(&state.as_str())
                {
                    return Err("invalid_review_state".into());
                }
                (Some(who), Some(state))
            };
            let status = id(&t["status"])?;
            if ![
                "open",
                "assigned",
                "planning",
                "building",
                "review",
                "done",
                "blocked",
                "cancelled",
            ]
            .contains(&status.as_str())
            {
                return Err("invalid_status".into());
            }
            let mut authors = strings(t.get("authorAgentIds"))?;
            if let Some(owner) = &owner {
                authors.push(owner.clone());
            }
            authors.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
            authors.dedup();
            let complete = match t.get("authorHistoryComplete") {
                None => false,
                Some(v) => v.as_bool().ok_or("invalid_author_history")?,
            };
            if complete && t.get("authorAgentIds").is_none() {
                return Err("invalid_author_history".into());
            }
            tasks.push(Task {
                id: task_id,
                workspace_id: ws.clone(),
                created_at: time(&t["createdAt"])?,
                owner_agent_id: owner,
                reviewer_agent_id: reviewer,
                review_state,
                status,
                goal_id: id(&t["goalId"])?,
                depends_on: strings(Some(t.get("dependsOn").ok_or("invalid_dependencies")?))?,
                updated_at: time(&t["updatedAt"])?,
                author_agent_ids: authors,
                author_history_complete: complete,
            });
        }
        let mut context = Self {
            schema: 1,
            scope_id: scopes.into_iter().next().unwrap_or_else(|| scope_id(&ws)),
            workspace_id: ws,
            swarm_created_at: created,
            roster_revision: String::new(),
            task_revision: String::new(),
            coordinator_agent_id,
            agents,
            tasks,
            removed_task_ids,
        };
        context.refresh_revisions()?;
        Ok(context)
    }
    pub fn validate_plan(&self, plan: &Plan) -> Result<()> {
        if plan.schema != 1
            || plan.roles.len() > 128
            || plan.task_owners.len() > 1024
            || !ordered_ids(plan.roles.iter().map(|r| r.agent_id.as_str()))
            || !ordered_ids(plan.task_owners.iter().map(|r| r.task_id.as_str()))
        {
            return Err("invalid_plan".into());
        }
        if plan.workspace_id != self.workspace_id || plan.scope_id != self.scope_id {
            return Err("stale_binding".into());
        }
        if plan.roster_revision != self.roster_revision || plan.task_revision != self.task_revision
        {
            return Err("stale_revision".into());
        }
        if plan.roles.is_empty() && plan.task_owners.is_empty() {
            return Err("empty_plan".into());
        }
        if plan.coordinator.expected_agent_id != self.coordinator_agent_id {
            return Err("stale_coordinator".into());
        }
        let mut final_roles: HashMap<_, _> = self
            .agents
            .iter()
            .map(|a| (a.id.as_str(), a.role.clone()))
            .collect();
        for c in &plan.roles {
            let current = final_roles
                .get(c.agent_id.as_str())
                .ok_or("removed_agent")?;
            if current != &c.expected_role {
                return Err("stale_role".into());
            }
            if current == &c.new_role {
                return Err("unchanged_role".into());
            }
            if c.new_role == Role::Reviewer {
                if self
                    .tasks
                    .iter()
                    .any(|t| t.status == "review" && t.author_agent_ids.contains(&c.agent_id))
                {
                    return Err("self_review".into());
                }
                if self
                    .tasks
                    .iter()
                    .any(|t| t.status == "review" && !t.author_history_complete)
                {
                    return Err("author_history_unknown".into());
                }
            }
            final_roles.insert(&c.agent_id, c.new_role.clone());
        }
        let coordinators: Vec<_> = final_roles
            .iter()
            .filter(|(_, r)| **r == Role::Coordinator)
            .map(|(id, _)| *id)
            .collect();
        if coordinators.len() > 1
            || coordinators.first().copied() != plan.coordinator.new_agent_id.as_deref()
        {
            return Err("invalid_coordinator".into());
        }
        for c in &plan.task_owners {
            let t = self
                .tasks
                .iter()
                .find(|t| t.id == c.task_id)
                .ok_or("removed_task")?;
            if t.owner_agent_id != c.expected_owner_agent_id {
                return Err("stale_owner".into());
            }
            let owner = c
                .new_owner_agent_id
                .as_deref()
                .ok_or("unsupported_owner_clear")?;
            if t.owner_agent_id.as_deref() == Some(owner) {
                return Err("unchanged_owner".into());
            }
            let role = final_roles.get(owner).ok_or("removed_agent")?;
            if !["open", "assigned", "planning", "building"].contains(&t.status.as_str()) {
                return Err("task_not_transferable".into());
            }
            if t.reviewer_agent_id.as_deref() == Some(owner) || *role == Role::Reviewer {
                return Err("self_review".into());
            }
        }
        Ok(())
    }
    pub fn apply(&self, record: &mut Value, plan: &Plan, commit_id: &str, at: u64) -> Result<Self> {
        self.validate_plan(plan)?;
        let mut next = record.clone();
        for c in &plan.roles {
            let a = next["agents"]
                .as_array_mut()
                .ok_or("invalid_agents")?
                .iter_mut()
                .find(|a| a["id"] == c.agent_id)
                .ok_or("removed_agent")?;
            a["role"] = json!(c.new_role);
        }
        for c in &plan.task_owners {
            let owner = self
                .agents
                .iter()
                .find(|a| Some(&a.id) == c.new_owner_agent_id.as_ref())
                .ok_or("removed_agent")?;
            let old = self
                .tasks
                .iter()
                .find(|t| t.id == c.task_id)
                .ok_or("removed_task")?;
            let mut authors = old.author_agent_ids.clone();
            authors.push(owner.id.clone());
            authors.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
            authors.dedup();
            let t = next["tasks"]
                .as_array_mut()
                .ok_or("invalid_tasks")?
                .iter_mut()
                .find(|t| t["id"] == c.task_id)
                .ok_or("removed_task")?;
            t["ownerAgentLabel"] = json!(owner.label);
            t["status"] = json!("assigned");
            t["updatedAt"] = json!(at.max(old.updated_at));
            t["updatedBy"] = json!("Operator");
            t.as_object_mut().unwrap().remove("blockedReason");
            t.as_object_mut().unwrap().remove("completedAt");
            if !t["fieldVersions"].is_object() {
                t["fieldVersions"] = json!({});
            }
            for field in [
                "goalId",
                "title",
                "description",
                "status",
                "ownerAgentLabel",
                "ownedFiles",
                "acceptanceCriteria",
                "dependsOn",
                "blockedReason",
                "completedAt",
                "review",
            ] {
                if t["fieldVersions"].get(field).is_none() {
                    t["fieldVersions"][field] = json!({"timestamp":old.updated_at,"eventId":""});
                }
            }
            for field in ["status", "ownerAgentLabel", "blockedReason", "completedAt"] {
                t["fieldVersions"][field] =
                    json!({"timestamp":at,"eventId":format!("workflow-{commit_id}")});
            }
            t["authorAgentIds"] = json!(authors);
            t["authorHistoryComplete"] = json!(old.author_history_complete);
        }
        next["workflowRevision"] = json!(commit_id);
        let context = Self::from_record(&next)?;
        *record = next;
        Ok(context)
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    pub fn fixture() -> (Value, Context, Plan) {
        let f: Value =
            serde_json::from_str(include_str!("fixtures/renderer-context.json")).unwrap();
        (
            f["record"].clone(),
            serde_json::from_value(f["context"].clone()).unwrap(),
            serde_json::from_value(f["plan"].clone()).unwrap(),
        )
    }
    #[test]
    fn renderer_revision_byte_parity() {
        let (r, c, p) = fixture();
        assert_eq!(Context::from_record(&r).unwrap(), c);
        c.validate_plan(&p).unwrap();
    }
    #[test]
    fn whole_plan_preserves_runtime_and_authorship() {
        let (mut r, c, p) = fixture();
        let before = r.clone();
        let after = c.apply(&mut r, &p, "commit", 999).unwrap();
        assert_eq!(r["workflowRevision"], "commit");
        assert_eq!(after.coordinator_agent_id.as_deref(), Some("c"));
        assert_eq!(r["tasks"][0]["ownerAgentLabel"], "Scout");
        assert_eq!(r["tasks"][0]["status"], "assigned");
        assert_eq!(r["tasks"][0]["authorAgentIds"], json!(["b", "c"]));
        assert_eq!(r["tasks"][0]["authorHistoryComplete"], false);
        assert_eq!(r["messages"], before["messages"]);
        assert_eq!(r["tasks"][0]["notes"], before["tasks"][0]["notes"]);
        for i in 0..3 {
            let mut a = r["agents"][i].clone();
            a["role"] = before["agents"][i]["role"].clone();
            assert_eq!(a, before["agents"][i]);
        }
    }
    #[test]
    fn failed_bundle_does_not_partially_apply() {
        let (mut r, c, mut p) = fixture();
        let before = r.clone();
        p.task_owners[0].new_owner_agent_id = Some("missing".into());
        assert!(c.apply(&mut r, &p, "bad", 999).is_err());
        assert_eq!(r, before);
    }
    #[test]
    fn stale_task_or_roster_rejects_entire_plan() {
        let (r, _, p) = fixture();
        for path in ["task", "roster"] {
            let mut changed = r.clone();
            if path == "task" {
                changed["tasks"][0]["updatedAt"] = json!(999)
            } else {
                changed["agents"][1]["role"] = json!("scout")
            };
            assert_eq!(
                Context::from_record(&changed)
                    .unwrap()
                    .validate_plan(&p)
                    .unwrap_err(),
                "stale_revision"
            );
        }
    }
    #[test]
    fn unknown_legacy_authors_cannot_become_reviewers() {
        let (mut r, _, mut p) = fixture();
        r["tasks"][0]["status"] = json!("review");
        let c = Context::from_record(&r).unwrap();
        p.roles = vec![RoleChange {
            agent_id: "c".into(),
            expected_role: Role::Scout,
            new_role: Role::Reviewer,
        }];
        p.task_owners.clear();
        p.coordinator.new_agent_id = Some("a".into());
        p.roster_revision = c.roster_revision.clone();
        p.task_revision = c.task_revision.clone();
        assert_eq!(c.validate_plan(&p).unwrap_err(), "author_history_unknown");
    }
    #[test]
    fn malformed_and_incomplete_records_fail_closed() {
        let (r, _, _) = fixture();
        for field in ["historyCold", "historyFallback"] {
            let mut x = r.clone();
            x[field] = json!(true);
            assert!(Context::from_record(&x).is_err());
        }
        let mut x = r.clone();
        x["tasks"][0].as_object_mut().unwrap().remove("dependsOn");
        assert!(Context::from_record(&x).is_err());
        let mut x = r.clone();
        x["removedTaskIds"] = json!(["task-1"]);
        assert!(Context::from_record(&x).is_err());
    }
}
