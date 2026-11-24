use super::{model::*, store};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock},
};
pub type Generations = HashMap<String, String>;
const TTL: u64 = 15 * 60 * 1000;
fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
fn nonce() -> Result<String> {
    let mut b = [0u8; 24];
    getrandom::fill(&mut b).map_err(|_| "secure_random_unavailable")?;
    Ok(b.iter().map(|n| format!("{n:02x}")).collect())
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Request {
    pub schema: u8,
    pub request_id: String,
    pub plan: Plan,
    pub actor: Actor,
    pub state: String,
    pub created_at: u64,
    pub expires_at: u64,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Claim {
    pub schema: u8,
    pub claim_id: String,
    pub request_id: String,
    pub plan: Plan,
    pub actor: Actor,
}
#[derive(Clone)]
struct Publication {
    id: String,
    binding: Binding,
    context: Context,
    generations: HashMap<String, Option<String>>,
}
impl Publication {
    fn view(&self) -> Value {
        json!({"schema":1,"publicationId":self.id,"workspaceId":self.binding.workspace_id,"scopeId":self.binding.scope_id,"swarmCreatedAt":self.binding.swarm_created_at,"rosterRevision":self.context.roster_revision,"taskRevision":self.context.task_revision})
    }
    fn live(&self, g: &Generations) -> bool {
        self.generations
            .iter()
            .all(|(id, v)| v.as_ref() == g.get(id))
    }
    fn same_identity(&self, other: &Self) -> bool {
        self.binding == other.binding
            && self.generations == other.generations
            && self.context.agents.len() == other.context.agents.len()
            && self
                .context
                .agents
                .iter()
                .zip(&other.context.agents)
                .all(|(a, b)| {
                    a.id == b.id
                        && a.workspace_id == b.workspace_id
                        && a.created_at == b.created_at
                        && a.label == b.label
                        && a.session_id == b.session_id
                })
    }
}
#[derive(Clone)]
struct Entry {
    request: Request,
    publication: Publication,
    claim: Option<Claim>,
}
#[derive(Default)]
pub struct Authority {
    publications: HashMap<String, Publication>,
    requests: HashMap<String, Entry>,
}
impl Authority {
    fn expire(&mut self, at: u64) {
        for e in self.requests.values_mut() {
            if e.request.expires_at <= at
                && ["pending", "authorized"].contains(&e.request.state.as_str())
            {
                e.request.state = "expired".into();
                e.claim = None;
            }
        }
    }
    fn current(&self, plan: &Plan, g: &Generations) -> Result<Publication> {
        let p = self
            .publications
            .get(&plan.workspace_id)
            .ok_or("context_unavailable")?;
        if !p.live(g) {
            return Err("stale_generation".into());
        }
        p.context.validate_plan(plan)?;
        Ok(p.clone())
    }
    fn room(&mut self, at: u64) -> Result<()> {
        self.expire(at);
        if self.requests.len() >= 128 {
            let old = self
                .requests
                .iter()
                .filter(|(_, e)| {
                    [
                        "expired",
                        "denied",
                        "revoked",
                        "failed",
                        "applied",
                        "applied_sync_pending",
                    ]
                    .contains(&e.request.state.as_str())
                })
                .min_by_key(|(_, e)| e.request.created_at)
                .map(|(id, _)| id.clone());
            if let Some(id) = old {
                self.requests.remove(&id);
            }
        }
        if self.requests.len() >= 128 {
            Err("request_limit".into())
        } else {
            Ok(())
        }
    }
    pub fn publish(&mut self, path: &Path, input: &Value, g: &Generations) -> Result<Value> {
        let c: Context =
            serde_json::from_value(input["context"].clone()).map_err(|_| "invalid_context")?;
        if c.schema != 1 {
            return Err("invalid_context".into());
        }
        let mut canonical = c.clone();
        canonical.refresh_revisions()?;
        if canonical != c {
            return Err("invalid_context".into());
        }
        let root = input["rootPath"]
            .as_str()
            .filter(|s| !s.is_empty() && s.len() < 32768 && !s.chars().any(|c| c == '\0'))
            .ok_or("invalid_root")?
            .to_owned();
        let project = match input.get("projectId") {
            Some(Value::Null) => None,
            Some(Value::String(s)) if valid_id(s) => Some(s.clone()),
            _ => return Err("invalid_project".into()),
        };
        let binding = Binding {
            workspace_id: c.workspace_id.clone(),
            scope_id: c.scope_id.clone(),
            swarm_created_at: c.swarm_created_at,
            root_path: root,
            project_id: project,
        };
        store::check(path, &binding, &c)?;
        let generations = c
            .agents
            .iter()
            .filter_map(|a| {
                a.session_id
                    .as_ref()
                    .map(|id| (id.clone(), g.get(id).cloned()))
            })
            .collect();
        let p = Publication {
            id: nonce()?,
            binding,
            context: c,
            generations,
        };
        let view = p.view();
        self.publications.insert(p.binding.workspace_id.clone(), p);
        Ok(view)
    }
    pub fn withdraw(&mut self, input: &Value) -> Result<Value> {
        let ws = input["workspaceId"].as_str().ok_or("invalid_publication")?;
        if self
            .publications
            .get(ws)
            .is_some_and(|p| input["publicationId"] == p.id)
        {
            self.publications.remove(ws);
        }
        Ok(json!({"schema":1,"ok":true}))
    }
    fn insert(
        &mut self,
        plan: Plan,
        actor: Actor,
        publication: Publication,
        state: &str,
        at: u64,
    ) -> Result<Request> {
        self.expire(at);
        if let Some(e) = self.requests.values().find(|e| {
            e.request.plan == plan
                && e.request.actor == actor
                && e.publication.same_identity(&publication)
                && ["pending", "authorized", "applying"].contains(&e.request.state.as_str())
        }) {
            return Ok(e.request.clone());
        }
        self.room(at)?;
        if self
            .requests
            .values()
            .filter(|e| {
                e.request.actor == actor
                    && ["pending", "authorized", "applying"].contains(&e.request.state.as_str())
            })
            .count()
            >= 4
        {
            return Err("actor_request_limit".into());
        }
        let r = Request {
            schema: 1,
            request_id: nonce()?,
            plan,
            actor,
            state: state.into(),
            created_at: at,
            expires_at: at.saturating_add(TTL),
        };
        self.requests.insert(
            r.request_id.clone(),
            Entry {
                request: r.clone(),
                publication,
                claim: None,
            },
        );
        Ok(r)
    }
    pub fn approve(
        &mut self,
        plan: Plan,
        id: Option<&str>,
        g: &Generations,
        at: u64,
    ) -> Result<Request> {
        self.expire(at);
        let p = self.current(&plan, g)?;
        if let Some(id) = id {
            let e = self.requests.get_mut(id).ok_or("unknown_request")?;
            if !["pending", "authorized"].contains(&e.request.state.as_str()) || e.claim.is_some() {
                return Err("request_not_editable".into());
            }
            if !e.publication.same_identity(&p) {
                return Err("stale_binding".into());
            }
            e.request.plan = plan;
            e.request.state = "authorized".into();
            e.publication = p;
            return Ok(e.request.clone());
        }
        let r = self.insert(plan, Actor::Operator, p, "authorized", at)?;
        Ok(r)
    }
    pub fn decide(&mut self, id: &str, decision: &str, at: u64) -> Result<Request> {
        self.expire(at);
        let e = self.requests.get_mut(id).ok_or("unknown_request")?;
        let state = match decision {
            "deny" => "denied",
            "revoke" => "revoked",
            _ => return Err("invalid_decision".into()),
        };
        if !["pending", "authorized"].contains(&e.request.state.as_str()) {
            return Err("request_not_editable".into());
        }
        e.request.state = state.into();
        e.claim = None;
        Ok(e.request.clone())
    }
    pub fn claim(&mut self, id: &str, plan: Plan, g: &Generations, at: u64) -> Result<Claim> {
        self.expire(at);
        let p = self.current(&plan, g)?;
        let e = self.requests.get_mut(id).ok_or("unknown_request")?;
        if e.request.state != "authorized" || e.claim.is_some() {
            return Err("authorization_unavailable".into());
        }
        if e.request.plan != plan || !e.publication.same_identity(&p) {
            return Err("authorization_mismatch".into());
        }
        let claim = Claim {
            schema: 1,
            claim_id: nonce()?,
            request_id: id.into(),
            plan,
            actor: e.request.actor.clone(),
        };
        e.claim = Some(claim.clone());
        e.request.state = "applying".into();
        Ok(claim)
    }
    pub fn commit(
        &mut self,
        path: &Path,
        claim: Claim,
        g: &Generations,
        at: u64,
    ) -> Result<store::Receipt> {
        let entry = self
            .requests
            .get(&claim.request_id)
            .ok_or("unknown_claim")?
            .clone();
        if entry.request.expires_at <= at {
            return Err("authorization_expired".into());
        }
        if entry.claim.as_ref() != Some(&claim) || entry.request.state != "applying" {
            return Err("invalid_claim".into());
        }
        let p = self.current(&claim.plan, g)?;
        if !entry.publication.same_identity(&p) {
            return Err("stale_binding".into());
        }
        let r = store::commit(
            path,
            &p.binding,
            &p.context,
            &serde_json::to_value(&entry.request).map_err(|_| "invalid_request")?,
            &claim.plan,
            &nonce()?,
            at,
        )?;
        self.requests
            .get_mut(&claim.request_id)
            .unwrap()
            .request
            .state = "applied_sync_pending".into();
        Ok(r)
    }
    pub fn read(&mut self, path: &Path, id: &str, at: u64) -> Result<Value> {
        self.expire(at);
        if let Some(r) = store::read(path, id)? {
            let mut request = r.request;
            let state = self
                .requests
                .get(id)
                .filter(|entry| entry.request.state == "applied")
                .map(|_| "applied")
                .unwrap_or("applied_sync_pending");
            request["state"] = json!(state);
            return Ok(request);
        }
        self.requests
            .get(id)
            .map(|e| json!(e.request))
            .ok_or_else(|| "unknown_request".into())
    }
    pub fn list(&mut self, ws: &str, scope: &str, at: u64) -> Result<Value> {
        self.expire(at);
        let p = self
            .publications
            .get(ws)
            .filter(|p| p.binding.scope_id == scope)
            .ok_or("context_unavailable")?;
        let mut requests: Vec<_> = self
            .requests
            .values()
            .filter(|e| e.publication.same_identity(p))
            .map(|e| e.request.clone())
            .collect();
        requests.sort_by_key(|r| (r.created_at, r.request_id.clone()));
        Ok(json!({"schema":1,"requests":requests}))
    }
    pub fn agent(
        &mut self,
        path: &Path,
        from: &str,
        archive: &str,
        input: &Value,
        g: &Generations,
        at: u64,
    ) -> Result<Value> {
        if g.get(from).map(String::as_str) != Some(archive) {
            return Err("stale_generation".into());
        }
        let operation = input["operation"].as_str().ok_or("invalid_operation")?;
        if operation == "status" {
            let id = input["id"].as_str().ok_or("invalid_request")?;
            let r = self.read(path, id, at)?;
            let actor: Actor =
                serde_json::from_value(r["actor"].clone()).map_err(|_| "invalid_actor")?;
            if !matches!(&actor,Actor::Agent{session_id,archive_id,generation,..}if session_id==from&&archive_id==archive&&generation==archive)
            {
                return Err("foreign_request".into());
            }
            return Ok(r);
        }
        if operation != "request" {
            return Err("operator_approval_required".into());
        }
        if input.as_object().is_none_or(|o| {
            o.keys()
                .any(|k| !["action", "operation", "target", "role"].contains(&k.as_str()))
        }) {
            return Err("invalid_request".into());
        }
        let pubs: Vec<_> = self
            .publications
            .values()
            .filter(|p| {
                p.live(g)
                    && p.context
                        .agents
                        .iter()
                        .any(|a| a.session_id.as_deref() == Some(from))
            })
            .collect();
        if pubs.len() != 1 {
            return Err("ambiguous_sender".into());
        }
        let p = pubs[0].clone();
        let caller = p
            .context
            .agents
            .iter()
            .find(|a| a.session_id.as_deref() == Some(from))
            .ok_or("unknown_sender")?;
        let target = input["target"].as_str().ok_or("invalid_target")?;
        let choices: Vec<_> = p
            .context
            .agents
            .iter()
            .filter(|a| a.id == target || a.label == target)
            .collect();
        if choices.len() != 1 {
            return Err("ambiguous_target".into());
        }
        let target = choices[0];
        let role: Role =
            serde_json::from_value(input["role"].clone()).map_err(|_| "invalid_role")?;
        let mut plan = Plan {
            schema: 1,
            workspace_id: p.binding.workspace_id.clone(),
            scope_id: p.binding.scope_id.clone(),
            roster_revision: p.context.roster_revision.clone(),
            task_revision: p.context.task_revision.clone(),
            roles: vec![RoleChange {
                agent_id: target.id.clone(),
                expected_role: target.role.clone(),
                new_role: role.clone(),
            }],
            task_owners: vec![],
            coordinator: Coordinator {
                expected_agent_id: p.context.coordinator_agent_id.clone(),
                new_agent_id: p.context.coordinator_agent_id.clone(),
            },
        };
        if role == Role::Coordinator {
            plan.coordinator.new_agent_id = Some(target.id.clone());
            if let Some(old) = p
                .context
                .agents
                .iter()
                .find(|a| a.role == Role::Coordinator && a.id != target.id)
            {
                plan.roles.push(RoleChange {
                    agent_id: old.id.clone(),
                    expected_role: Role::Coordinator,
                    new_role: Role::Custom,
                });
            }
        } else if target.role == Role::Coordinator {
            plan.coordinator.new_agent_id = None;
        }
        plan.roles
            .sort_by(|a, b| a.agent_id.encode_utf16().cmp(b.agent_id.encode_utf16()));
        p.context.validate_plan(&plan)?;
        let actor = Actor::Agent {
            agent_id: caller.id.clone(),
            session_id: from.into(),
            archive_id: archive.into(),
            generation: archive.into(),
        };
        Ok(json!(self.insert(plan, actor, p, "pending", at)?))
    }
}
fn authority() -> &'static Mutex<Authority> {
    static A: OnceLock<Mutex<Authority>> = OnceLock::new();
    A.get_or_init(|| Mutex::new(Authority::default()))
}
fn path() -> PathBuf {
    crate::core::user_data_path().join("swarm-history.sqlite")
}
fn error(e: String) -> Value {
    json!({"ok":false,"code":e})
}
pub fn handle(op: &str, args: &[Value]) -> Value {
    let mut a = match authority().lock() {
        Ok(a) => a,
        Err(_) => return error("authority_unavailable".into()),
    };
    let v = |n: usize| args.get(n).cloned().unwrap_or(Value::Null);
    crate::agentbus::with_workflow_generations(|g| {
        let run = || -> Result<Value> {
            let first = v(0);
            let second = v(1);
            let id = || first.as_str().ok_or_else(|| "invalid_request".to_owned());
            match op {
                "Publish" => a.publish(&path(), &first, g),
                "Withdraw" => a.withdraw(&first),
                "List" => a.list(id()?, second.as_str().ok_or("invalid_scope")?, now()),
                "Read" => a.read(&path(), id()?, now()),
                "Approve" => Ok(json!(a.approve(
                    serde_json::from_value(first).map_err(|_| "invalid_plan")?,
                    second.as_str(),
                    g,
                    now()
                )?)),
                "Decide" => Ok(json!(a.decide(
                    id()?,
                    second.as_str().ok_or("invalid_decision")?,
                    now()
                )?)),
                "Claim" => Ok(json!(a.claim(
                    id()?,
                    serde_json::from_value(second).map_err(|_| "invalid_plan")?,
                    g,
                    now()
                )?)),
                "Commit" => Ok(json!(a.commit(
                    &path(),
                    serde_json::from_value(first).map_err(|_| "invalid_claim")?,
                    g,
                    now()
                )?)),
                "Project" => {
                    let receipt = store::read(&path(), id()?)?.ok_or("unknown_receipt")?;
                    store::current_binding(&path(), &receipt.binding)?;
                    let result = super::projection::project(&receipt);
                    let state = if result.is_ok() {
                        "applied"
                    } else {
                        "applied_sync_pending"
                    };
                    if let Some(e) = a.requests.get_mut(&receipt.request_id) {
                        e.request.state = state.into();
                    }
                    Ok(
                        json!({"ok":true,"state":state,"requestId":receipt.request_id,"commitId":receipt.commit_id,"rosterRevision":receipt.after.roster_revision,"taskRevision":receipt.after.task_revision,"code":result.err()}),
                    )
                }
                "Receipt" => Ok(json!(store::read(&path(), id()?)?)),
                "Receipts" => Ok(json!(store::list(
                    &path(),
                    &serde_json::from_value(first).map_err(|_| "invalid_binding")?
                )?)),
                _ => Err("unknown_operation".into()),
            }
        };
        let mut run = run;
        run().unwrap_or_else(error)
    })
}
pub fn agent_request(from: &str, archive: &str, input: &Value) -> Value {
    let mut a = match authority().lock() {
        Ok(a) => a,
        Err(_) => return error("authority_unavailable".into()),
    };
    crate::agentbus::with_workflow_generations(|g| {
        a.agent(&path(), from, archive, input, g, now())
            .unwrap_or_else(error)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    fn setup() -> (PathBuf, Authority, Generations, Plan, Value) {
        let (_, path, b, c, p, _) = store::tests::setup();
        let g = HashMap::from([
            ("t1".into(), "archive-a".into()),
            ("t2".into(), "archive-b".into()),
        ]);
        let mut a = Authority::default();
        let input = json!({"context":c,"rootPath":b.root_path,"projectId":b.project_id});
        a.publish(&path, &input, &g).unwrap();
        (path, a, g, p, input)
    }
    fn ask(a: &mut Authority, path: &Path, g: &Generations) -> Request {
        serde_json::from_value(a.agent(path,"t2","archive-b",&json!({"action":"roles","operation":"request","target":"Scout","role":"coordinator"}),g,1000).unwrap()).unwrap()
    }
    #[test]
    fn status_preserves_projected_ack_and_restart_requires_reconciliation() {
        let (path, mut a, g, plan, _) = setup();
        let request = a.approve(plan.clone(), None, &g, 1000).unwrap();
        let claim = a.claim(&request.request_id, plan, &g, 1001).unwrap();
        a.commit(&path, claim, &g, 1002).unwrap();
        assert_eq!(
            a.read(&path, &request.request_id, 1003).unwrap()["state"],
            "applied_sync_pending"
        );
        a.requests
            .get_mut(&request.request_id)
            .unwrap()
            .request
            .state = "applied".into();
        assert_eq!(
            a.read(&path, &request.request_id, 1004).unwrap()["state"],
            "applied"
        );
        let mut restarted = Authority::default();
        assert_eq!(
            restarted.read(&path, &request.request_id, 1005).unwrap()["state"],
            "applied_sync_pending"
        );
    }
    #[test]
    fn agent_intent_is_pending_duplicate_reuses_request() {
        let (path, mut a, g, _, _) = setup();
        let r = ask(&mut a, &path, &g);
        assert_eq!(r.state, "pending");
        assert_eq!(ask(&mut a, &path, &g).request_id, r.request_id);
        assert_eq!(a.requests.len(), 1);
        assert!(a.claim(&r.request_id, r.plan, &g, 1001).is_err());
    }
    #[test]
    fn payload_cannot_approve_itself_or_impersonate_operator() {
        let (path, mut a, g, _, _) = setup();
        for field in ["approved", "actor", "claimId", "workspaceId"] {
            let mut p =
                json!({"action":"roles","operation":"request","target":"Scout","role":"verifier"});
            p[field] = json!(true);
            assert!(a.agent(&path, "t2", "archive-b", &p, &g, 1000).is_err());
        }
        for op in ["approve", "commit", "publish", "claim", "deny"] {
            assert!(a
                .agent(&path, "t2", "archive-b", &json!({"operation":op}), &g, 1000)
                .is_err());
        }
    }
    #[test]
    fn explicit_edited_approval_keeps_original_actor() {
        let (path, mut a, g, plan, _) = setup();
        let r = ask(&mut a, &path, &g);
        assert!(r.plan.task_owners.is_empty());
        let approved = a
            .approve(plan.clone(), Some(&r.request_id), &g, 1001)
            .unwrap();
        assert_eq!(approved.actor, r.actor);
        assert_eq!(approved.plan, plan);
        assert_eq!(approved.state, "authorized");
        let claim = a.claim(&approved.request_id, plan, &g, 1002).unwrap();
        assert_eq!(claim.actor, r.actor);
        let receipt = a.commit(&path, claim, &g, 1003).unwrap();
        assert_eq!(receipt.record["tasks"][0]["ownerAgentLabel"], "Scout");
    }
    #[test]
    fn claim_and_replacement_have_only_one_winner() {
        let (_, mut a, g, p, _) = setup();
        let first = a.approve(p.clone(), None, &g, 1000).unwrap();
        let mut edited = p.clone();
        edited.task_owners.clear();
        a.approve(edited.clone(), Some(&first.request_id), &g, 1001)
            .unwrap();
        assert!(a.claim(&first.request_id, p, &g, 1002).is_err());
        let claim = a
            .claim(&first.request_id, edited.clone(), &g, 1002)
            .unwrap();
        assert!(a
            .approve(edited.clone(), Some(&first.request_id), &g, 1003)
            .is_err());
        assert!(a.claim(&first.request_id, edited, &g, 1003).is_err());
        assert!(!claim.claim_id.is_empty());
    }
    #[test]
    fn fabricated_claim_cannot_commit() {
        let (path, mut a, g, p, _) = setup();
        let claim = Claim {
            schema: 1,
            request_id: "fake".into(),
            claim_id: "fake".into(),
            plan: p,
            actor: Actor::Operator,
        };
        assert!(a.commit(&path, claim, &g, 1003).is_err());
    }
    #[test]
    fn current_generation_checked_at_commit() {
        let (path, mut a, mut g, p, _) = setup();
        let r = a.approve(p.clone(), None, &g, 1000).unwrap();
        let claim = a.claim(&r.request_id, p, &g, 1001).unwrap();
        g.insert("t2".into(), "replacement".into());
        assert_eq!(
            a.commit(&path, claim, &g, 1002).unwrap_err(),
            "stale_generation"
        );
        assert!(store::read(&path, &r.request_id).unwrap().is_none());
    }
    #[test]
    fn restart_loses_uncommitted_grants_but_recovers_receipts() {
        let (path, mut a, g, p, input) = setup();
        let r = a.approve(p.clone(), None, &g, 1000).unwrap();
        let claim = a.claim(&r.request_id, p, &g, 1001).unwrap();
        let mut restarted = Authority::default();
        restarted.publish(&path, &input, &g).unwrap();
        assert!(restarted.commit(&path, claim.clone(), &g, 1002).is_err());
        a.commit(&path, claim, &g, 1003).unwrap();
        assert_eq!(
            restarted.read(&path, &r.request_id, 1004).unwrap()["state"],
            "applied_sync_pending"
        );
    }
    #[test]
    fn denied_revoked_and_expired_cannot_be_reopened() {
        for decision in ["deny", "revoke", "expire"] {
            let (_, mut a, g, p, _) = setup();
            let r = a.approve(p.clone(), None, &g, 1000).unwrap();
            if decision == "expire" {
                a.expire(1000 + TTL);
            } else {
                a.decide(&r.request_id, decision, 1001).unwrap();
            }
            assert!(a
                .approve(p.clone(), Some(&r.request_id), &g, 1000 + TTL + 1)
                .is_err());
            assert!(a.claim(&r.request_id, p, &g, 1000 + TTL + 1).is_err());
        }
    }
    #[test]
    fn old_publication_withdraw_does_not_remove_replacement() {
        let (path, mut a, g, p, input) = setup();
        let old = a.publications[&p.workspace_id].view();
        a.publish(&path, &input, &g).unwrap();
        a.withdraw(&old).unwrap();
        assert!(a.approve(p, None, &g, 1000).is_ok());
    }
    #[test]
    fn stale_or_foreign_agent_cannot_read_request() {
        let (path, mut a, g, _, _) = setup();
        let r = ask(&mut a, &path, &g);
        let input = json!({"operation":"status","id":r.request_id});
        assert!(a.agent(&path, "t1", "archive-a", &input, &g, 1001).is_err());
        assert!(a.agent(&path, "t2", "old", &input, &g, 1001).is_err());
        assert_eq!(
            a.agent(&path, "t2", "archive-b", &input, &g, 1001).unwrap()["state"],
            "pending"
        );
    }
    #[test]
    #[ignore]
    fn renderer_native_bridge() {
        use std::io::{BufRead, Write};
        assert_eq!(
            std::env::var("SPALE_WORKFLOW_INTEGRATION").as_deref(),
            Ok("1")
        );
        let profile = crate::core::app_data_root();
        let temp = std::fs::canonicalize(std::env::temp_dir()).unwrap();
        std::fs::create_dir_all(&profile).unwrap();
        assert!(std::fs::canonicalize(&profile).unwrap().starts_with(&temp));
        let stdin = std::io::stdin();
        let mut stdout = std::io::stdout();
        for line in stdin.lock().lines() {
            let line = line.unwrap();
            let input: Value = serde_json::from_str(&line).unwrap();
            let method = input["method"].as_str().unwrap();
            let args = input["args"].as_array().unwrap();
            let result = match method {
                "swarmHistory" => {
                    crate::swarm_history::handle(args[0].as_str().unwrap(), args[1].clone())
                }
                "generations" => {
                    for row in args {
                        let id = row["id"].as_str().unwrap();
                        crate::agentbus::register(id, id, "fixture", "fixture");
                        crate::agentbus::begin_generation(id, row["archive"].as_str().unwrap());
                    }
                    json!({"ok":true})
                }
                "agentRequest" => agent_request(
                    args[0].as_str().unwrap(),
                    args[1].as_str().unwrap(),
                    &args[2],
                ),
                "restartAuthority" => {
                    *authority().lock().unwrap() = Authority::default();
                    json!({"ok":true})
                }
                "swarmWorkflowCapabilities" => {
                    json!({"schema":1,"roles":true,"taskOwnerBundles":true})
                }
                _ if method.starts_with("swarmWorkflow") => {
                    handle(method.trim_start_matches("swarmWorkflow"), args)
                }
                _ => panic!("unsupported integration operation"),
            };
            writeln!(
                stdout,
                "BRIDGE_RESULT={}",
                json!({"id":input["id"],"result":result})
            )
            .unwrap();
            stdout.flush().unwrap();
        }
    }
}
