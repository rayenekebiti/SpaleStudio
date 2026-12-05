use crate::resource_system::SystemSample;
use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const MIB: u64 = 1024 * 1024;
pub const GIB: u64 = 1024 * MIB;
pub const MIN_RESERVE: u64 = 512 * MIB;

pub const MANAGED: bool = false;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub low_cpu: bool,
    pub mode: String,
    pub priority: String,
    pub concurrent_agents: Option<usize>,
    pub max_logical_agents: usize,
    pub queue_agents: bool,
    pub auto_start_queued: bool,
    pub reduce_under_pressure: bool,
    pub standby_workers: String,
    pub standby_count: usize,
    pub safety_multiplier: Option<f64>,
    pub memory_target_mb: Option<u64>,
    pub system_reserve_mb: Option<u64>,
    pub index_cache_mb: Option<u64>,
    pub indexing_workers: Option<usize>,
    pub release_inactive: bool,
    pub move_to_disk: bool,
    pub reduce_caches: bool,
    pub pause_indexing: bool,
    pub hidden_terminal_after_sec: u64,
    pub completed_terminal_retention: String,
    pub completed_terminal_minutes: u64,
    pub background_scrollback: Option<usize>,
    pub browser_inactive: String,
    pub browser_suspend_after_sec: u64,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            low_cpu: false,
            mode: "auto".into(),
            priority: "balanced".into(),
            concurrent_agents: None,
            max_logical_agents: 100,
            queue_agents: true,
            auto_start_queued: true,
            reduce_under_pressure: true,
            standby_workers: "auto".into(),
            standby_count: 0,
            safety_multiplier: None,
            memory_target_mb: None,
            system_reserve_mb: None,
            index_cache_mb: None,
            indexing_workers: None,
            release_inactive: true,
            move_to_disk: true,
            reduce_caches: true,
            pause_indexing: true,
            hidden_terminal_after_sec: 120,
            completed_terminal_retention: "disk".into(),
            completed_terminal_minutes: 5,
            background_scrollback: None,
            browser_inactive: "auto".into(),
            browser_suspend_after_sec: 30,
        }
    }
}

impl Settings {
    pub fn merge(&self, patch: &Value) -> Self {
        let mut doc = serde_json::to_value(self).unwrap_or_default();
        if let (Some(target), Some(patch)) = (doc.as_object_mut(), patch.as_object()) {
            for (key, value) in patch {
                if !target.contains_key(key) {
                    continue;
                }
                let mut candidate = target.clone();
                candidate.insert(key.clone(), value.clone());
                if serde_json::from_value::<Settings>(Value::Object(candidate)).is_ok() {
                    target.insert(key.clone(), value.clone());
                }
            }
        }
        let mut s: Self = serde_json::from_value(doc).unwrap_or_else(|_| self.clone());
        if !["auto", "low-memory", "balanced", "performance", "custom"].contains(&s.mode.as_str()) {
            s.mode = "auto".into();
        }
        if !["responsive", "balanced", "swarm-speed"].contains(&s.priority.as_str()) {
            s.priority = "balanced".into();
        }
        if !["auto", "disabled", "custom"].contains(&s.standby_workers.as_str()) {
            s.standby_workers = "auto".into();
        }
        if !["auto", "active", "suspend"].contains(&s.browser_inactive.as_str()) {
            s.browser_inactive = "auto".into();
        }
        if !["disk", "recent", "full"].contains(&s.completed_terminal_retention.as_str()) {
            s.completed_terminal_retention = "disk".into();
        }
        s.concurrent_agents = s.concurrent_agents.map(|n| n.clamp(1, 100));
        s.max_logical_agents = s.max_logical_agents.clamp(1, 100);
        s.standby_count = s.standby_count.min(16);
        s.safety_multiplier = s
            .safety_multiplier
            .filter(|n| n.is_finite())
            .map(|n| n.clamp(1.15, 3.0));
        s.system_reserve_mb = s.system_reserve_mb.map(|n| n.clamp(512, 65536));
        s.memory_target_mb = s.memory_target_mb.map(|n| n.clamp(256, 32768));
        s.index_cache_mb = s.index_cache_mb.map(|n| n.clamp(8, 256));
        s.indexing_workers = s.indexing_workers.map(|n| n.clamp(1, 8));
        s.hidden_terminal_after_sec = s.hidden_terminal_after_sec.clamp(10, 86400);
        s.completed_terminal_minutes = s.completed_terminal_minutes.clamp(1, 1440);
        s.background_scrollback = s.background_scrollback.map(|n| n.clamp(100, 10000));
        s.browser_suspend_after_sec = s.browser_suspend_after_sec.clamp(5, 86400);
        s
    }

    pub fn unmanaged(&self) -> Self {
        Self {
            low_cpu: false,
            reduce_under_pressure: false,
            release_inactive: false,
            move_to_disk: false,
            reduce_caches: false,
            pause_indexing: false,
            completed_terminal_retention: "full".into(),
            browser_inactive: "active".into(),
            max_logical_agents: Settings::default().max_logical_agents,
            ..self.clone()
        }
    }

    pub fn reserve(&self, sample: &SystemSample) -> u64 {
        let auto = (sample.physical_total_bytes / 20).clamp(MIN_RESERVE, 4 * GIB);
        self.system_reserve_mb
            .map(|n| n.saturating_mul(MIB))
            .unwrap_or(auto)
            .max(MIN_RESERVE)
    }

    pub fn cpu_target(&self) -> f64 {
        if self.low_cpu || self.priority == "responsive" {
            60.0
        } else if self.priority == "swarm-speed" {
            90.0
        } else {
            75.0
        }
    }

    pub fn behavior(&self, sample: &SystemSample, pressure: Pressure) -> &'static str {
        if pressure >= Pressure::Red
            || self.mode == "low-memory"
            || sample.physical_total_bytes < 10 * GIB
        {
            "low-memory"
        } else if self.mode == "performance"
            || (self.mode == "auto"
                && sample.physical_total_bytes >= 24 * GIB
                && pressure == Pressure::Green)
        {
            "performance"
        } else if self.mode == "custom" {
            "custom"
        } else {
            "balanced"
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Pressure {
    #[default]
    Green,
    Yellow,
    Red,
    Critical,
}

pub fn raw_pressure(s: &SystemSample, settings: &Settings) -> Pressure {
    if !s.valid || s.commit_limit_bytes == 0 {
        return Pressure::Critical;
    }
    let commit = s.commit_used_bytes as f64 / s.commit_limit_bytes as f64;
    let reserve = settings.reserve(s);
    if s.commit_headroom_bytes < MIN_RESERVE
        || commit >= 0.985
        || s.physical_available_bytes < 128 * MIB
    {
        Pressure::Critical
    } else if s.commit_headroom_bytes < reserve / 2
        || commit >= 0.95
        || s.physical_available_bytes < 256 * MIB
    {
        Pressure::Red
    } else if s.commit_headroom_bytes < reserve.saturating_mul(2)
        || commit >= 0.85
        || s.physical_available_bytes < (s.physical_total_bytes / 12).clamp(512 * MIB, 2 * GIB)
        || s.cpu_percent.is_some_and(|cpu| cpu > settings.cpu_target())
    {
        Pressure::Yellow
    } else {
        Pressure::Green
    }
}

#[derive(Default)]
pub struct PressureTracker {
    pub current: Pressure,
    recovery_since: Option<i64>,
}
impl PressureTracker {
    pub fn update(&mut self, desired: Pressure, now: i64) -> Pressure {
        if desired > self.current {
            self.current = desired;
            self.recovery_since = None;
        } else if desired < self.current {
            let since = self.recovery_since.get_or_insert(now);
            if now.saturating_sub(*since) >= 12_000 {
                self.current = desired;
                self.recovery_since = None;
            }
        } else {
            self.recovery_since = None;
        }
        self.current
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Budgets {
    pub hidden_terminal_after_sec: u64,
    pub safe_concurrency: usize,
    pub editor_cache_bytes: u64,
    pub index_cache_bytes: u64,
    pub terminal_cache_bytes: u64,
    pub swarm_cache_bytes: u64,
    pub feed_cache_bytes: u64,
    pub debug_cache_bytes: u64,
    pub cpu_target_percent: f64,
    pub background_allowed: bool,
}

pub fn remaining_growth(estimated: u64, measured: u64) -> u64 {
    estimated.saturating_sub(measured)
}

#[cfg(test)]
pub fn budgets(
    s: &SystemSample,
    settings: &Settings,
    pressure: Pressure,
    running: usize,
    growth: u64,
    typical_cost: u64,
) -> Budgets {
    budgets_weighted(
        s,
        settings,
        pressure,
        running,
        growth,
        (running as u64).saturating_mul(typical_cost),
        typical_cost,
    )
}

pub fn budgets_weighted(
    s: &SystemSample,
    settings: &Settings,
    pressure: Pressure,
    running: usize,
    growth: u64,
    scheduled_bytes: u64,
    typical_cost: u64,
) -> Budgets {
    let behavior = settings.behavior(s, pressure);
    let (cache, fraction): (u64, u64) = match behavior {
        "low-memory" => (16 * MIB, 35),
        "performance" => (128 * MIB, 65),
        _ => (64 * MIB, 50),
    };
    let cpu_slots = match settings.priority.as_str() {
        "responsive" => s.logical_cpus.div_ceil(3),
        "swarm-speed" => s.logical_cpus * 3 / 4,
        _ => s.logical_cpus.div_ceil(2),
    }
    .clamp(1, 64);
    let mut machine_budget = s.physical_total_bytes / 100 * fraction;
    if settings.reduce_under_pressure && pressure >= Pressure::Yellow {
        machine_budget /= 2;
    }
    let machine_slots = running
        .saturating_add(
            (machine_budget.saturating_sub(scheduled_bytes) / typical_cost.max(512 * MIB)) as usize,
        )
        .max(1);

    let room = s
        .commit_headroom_bytes
        .saturating_sub(settings.reserve(s))
        .saturating_sub(growth);
    let commit_slots = running.saturating_add((room / typical_cost.max(512 * MIB)) as usize);
    let physical_reserve = (s.physical_total_bytes / 32).clamp(256 * MIB, GIB);
    let physical_slots = running.saturating_add(
        (s.physical_available_bytes.saturating_sub(physical_reserve)
            / (typical_cost / 2).max(256 * MIB)) as usize,
    );
    let mut concurrency = cpu_slots
        .min(machine_slots)
        .min(commit_slots)
        .min(physical_slots)
        .min(settings.concurrent_agents.unwrap_or(100));
    if pressure >= Pressure::Red
        || s.cpu_percent
            .is_some_and(|cpu| cpu >= settings.cpu_target())
    {
        concurrency = concurrency.min(running);
    }
    if !s.valid {
        concurrency = 0;
    }
    let factor = if settings.reduce_caches {
        match pressure {
            Pressure::Critical => 8,
            Pressure::Red => 4,
            Pressure::Yellow => 2,
            Pressure::Green => 1,
        }
    } else {
        1
    };
    let app_target = settings
        .memory_target_mb
        .map(|n| n * MIB)
        .unwrap_or((s.physical_total_bytes / 16).clamp(256 * MIB, 4 * GIB));
    let index = settings
        .index_cache_mb
        .map(|n| n * MIB)
        .unwrap_or(cache)
        .min(app_target / 8)
        .min((room / 16).max(8 * MIB));
    Budgets {
        hidden_terminal_after_sec: if settings.release_inactive {
            match pressure {
                Pressure::Critical => 0,
                Pressure::Red => settings.hidden_terminal_after_sec.min(15),
                Pressure::Yellow => settings.hidden_terminal_after_sec.min(60),
                Pressure::Green => settings.hidden_terminal_after_sec,
            }
        } else {
            u64::MAX
        },
        safe_concurrency: concurrency,
        editor_cache_bytes: (app_target / 8 / factor).clamp(16 * MIB, 256 * MIB),
        index_cache_bytes: (index / factor).clamp(4 * MIB, 256 * MIB),
        terminal_cache_bytes: (app_target / 8 / factor).clamp(4 * MIB, 256 * MIB),
        swarm_cache_bytes: (app_target / 32 / factor).clamp(2 * MIB, 64 * MIB),
        feed_cache_bytes: (app_target / 128 / factor).clamp(256 * 1024, 4 * MIB),
        debug_cache_bytes: (2 * MIB / factor).max(128 * 1024),
        cpu_target_percent: settings.cpu_target(),
        background_allowed: s.valid
            && pressure == Pressure::Green
            && s.cpu_percent
                .is_none_or(|cpu| cpu < settings.cpu_target() - 10.0),
    }
}

#[cfg(test)]
pub fn spawn_reason(
    s: &SystemSample,
    settings: &Settings,
    pressure: Pressure,
    active: usize,
    growth: u64,
    cost: u64,
    priority: &str,
) -> Option<&'static str> {
    spawn_reason_weighted(
        s,
        settings,
        pressure,
        active,
        growth,
        (active as u64).saturating_mul(cost),
        cost,
        priority,
    )
}

pub fn spawn_reason_weighted(
    s: &SystemSample,
    settings: &Settings,
    pressure: Pressure,
    active: usize,
    growth: u64,
    scheduled_bytes: u64,
    cost: u64,
    priority: &str,
) -> Option<&'static str> {
    if priority == "interactive" {
        if !s.valid {
            return None;
        }
        if pressure == Pressure::Critical {
            return Some("Queued while system memory is critically low.");
        }
        if s.commit_headroom_bytes < MIN_RESERVE.saturating_add(growth) {
            return Some("Queued to preserve the Windows commit reserve.");
        }
        if settings
            .concurrent_agents
            .is_some_and(|limit| active >= limit)
        {
            return Some("Queued until a running worker finishes (your concurrency limit).");
        }
        return None;
    }
    let is_background = priority == "background";
    if !s.valid {
        return Some("System commit telemetry is unavailable; waiting for a reliable sample.");
    }
    if s.commit_headroom_bytes
        < settings
            .reserve(s)
            .saturating_add(growth)
            .saturating_add(cost)
    {
        return Some("Queued to preserve Windows commit reserve and already admitted agents' startup headroom.");
    }
    if pressure >= Pressure::Red {
        return Some("Queued while system memory pressure recovers.");
    }
    if s.cpu_percent
        .is_some_and(|cpu| cpu >= settings.cpu_target())
    {
        return Some("Queued to keep the computer responsive while CPU is busy.");
    }
    let b = budgets_weighted(s, settings, pressure, active, growth, scheduled_bytes, cost);
    if is_background && !b.background_allowed {
        return Some("Background work waits for interactive work and lower system load.");
    }
    if active >= b.safe_concurrency {
        return Some("Queued until a running worker yields or finishes.");
    }
    None
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ProviderCost {
    pub ewma_bytes: u64,
    pub recent_peaks: Vec<u64>,
    pub samples: u64,
    pub updated_at: i64,
}
impl ProviderCost {
    pub fn observe(&mut self, peak: u64, now: i64) {
        if !(64 * MIB..=64 * GIB).contains(&peak) {
            return;
        }
        self.ewma_bytes = if self.samples == 0 {
            peak
        } else {
            (self.ewma_bytes as f64 * 0.8 + peak as f64 * 0.2) as u64
        };
        if self.recent_peaks.len() >= 32 {
            self.recent_peaks.remove(0);
        }
        self.recent_peaks.push(peak);
        self.samples = self.samples.saturating_add(1);
        self.updated_at = now;
    }
    pub fn estimate(&self, _provider: &str, multiplier: Option<f64>, now: i64) -> u64 {
        let initial = 2 * GIB;
        let mut recent: Vec<u64> = self
            .recent_peaks
            .iter()
            .copied()
            .filter(|n| (64 * MIB..=64 * GIB).contains(n))
            .take(32)
            .collect();
        recent.sort_unstable();
        let p95 = recent
            .get(
                recent
                    .len()
                    .saturating_mul(95)
                    .div_ceil(100)
                    .saturating_sub(1),
            )
            .copied()
            .unwrap_or(0);
        let stale = now.saturating_sub(self.updated_at) > 30 * 86400 * 1000
            || self.updated_at > now + 60_000;
        let base = if stale || self.samples < 3 {
            initial.max(p95)
        } else {
            initial.max(self.ewma_bytes.min(64 * GIB)).max(p95)
        };
        (base as f64 * multiplier.unwrap_or(1.25).clamp(1.15, 3.0)) as u64
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn sample(
        ram_gb: u64,
        available_mb: u64,
        commit_limit_gb: u64,
        headroom_mb: u64,
        cpus: usize,
    ) -> SystemSample {
        SystemSample {
            physical_total_bytes: ram_gb * GIB,
            physical_available_bytes: available_mb * MIB,
            commit_limit_bytes: commit_limit_gb * GIB,
            commit_headroom_bytes: headroom_mb * MIB,
            commit_used_bytes: commit_limit_gb * GIB - headroom_mb * MIB,
            cpu_percent: Some(10.0),
            logical_cpus: cpus,
            valid: true,
            sampled_at: 100,
        }
    }
    #[test]
    fn high_commit_refuses_despite_free_physical_ram() {
        let s = sample(64, 32000, 80, 600, 32);
        assert!(spawn_reason(
            &s,
            &Settings::default(),
            raw_pressure(&s, &Settings::default()),
            0,
            0,
            GIB,
            "swarm"
        )
        .is_some());
    }
    #[test]
    fn weak_machine_can_run_one_and_queue_nine() {
        let s = sample(4, 2000, 8, 5000, 2);
        let settings = Settings::default();
        let cost = ProviderCost::default().estimate("unknown-provider", None, s.sampled_at);
        let p = raw_pressure(&s, &settings);
        assert_eq!(budgets(&s, &settings, p, 0, 0, cost).safe_concurrency, 1);
        assert!(spawn_reason(&s, &settings, p, 0, 0, cost, "swarm").is_none());
        assert!(spawn_reason(&s, &settings, p, 1, cost, cost, "swarm").is_some());
        assert!(
            spawn_reason(&s, &settings, p, 0, 0, cost, "swarm").is_none(),
            "completion frees the slot"
        );
    }
    #[test]
    fn powerful_hardware_scales_down_for_other_apps() {
        let mut s = sample(64, 50000, 96, 64000, 32);
        let settings = Settings::default();
        let normal = budgets(&s, &settings, Pressure::Green, 0, 0, GIB).safe_concurrency;
        assert!(normal >= 8);
        s.commit_headroom_bytes = 5 * GIB;
        s.commit_used_bytes = s.commit_limit_bytes - s.commit_headroom_bytes;
        assert!(
            budgets(&s, &settings, raw_pressure(&s, &settings), 0, 0, GIB).safe_concurrency
                < normal
        );
    }
    #[test]
    fn outstanding_reservations_cannot_spend_same_headroom() {
        let s = sample(16, 10000, 24, 5000, 8);
        let settings = Settings::default();
        let cost = 1600 * MIB;
        assert!(spawn_reason(&s, &settings, Pressure::Green, 0, 0, cost, "swarm").is_none());
        assert!(spawn_reason(&s, &settings, Pressure::Green, 1, cost, cost, "swarm").is_none());
        assert!(spawn_reason(&s, &settings, Pressure::Green, 2, cost * 2, cost, "swarm").is_some());
    }
    #[test]
    fn private_commit_not_double_counted() {
        assert_eq!(remaining_growth(1500, 1200), 300);
        assert_eq!(remaining_growth(1500, 1700), 0);
    }
    #[test]
    fn cpu_backpressure_recovers_without_killing_workers() {
        let mut s = sample(32, 20000, 48, 30000, 16);
        let cfg = Settings::default();
        s.cpu_percent = Some(99.0);
        assert!(spawn_reason(&s, &cfg, Pressure::Green, 2, 0, GIB, "swarm").is_some());
        s.cpu_percent = Some(30.0);
        assert!(spawn_reason(&s, &cfg, Pressure::Green, 2, 0, GIB, "swarm").is_none());
    }
    #[test]
    fn pressure_rises_immediately_and_recovers_with_hysteresis() {
        let mut p = PressureTracker::default();
        assert_eq!(p.update(Pressure::Yellow, 0), Pressure::Yellow);
        assert_eq!(p.update(Pressure::Red, 1), Pressure::Red);
        assert_eq!(p.update(Pressure::Green, 100), Pressure::Red);
        assert_eq!(p.update(Pressure::Green, 12100), Pressure::Green);
    }
    #[test]
    fn performance_and_zero_reserve_cannot_disable_guard() {
        let cfg = Settings::default().merge(
            &serde_json::json!({"mode":"performance","systemReserveMb":0,"safetyMultiplier":0}),
        );
        let s = sample(64, 40000, 96, 600, 32);
        assert_eq!(cfg.reserve(&s), MIN_RESERVE);
        assert!(spawn_reason(&s, &cfg, Pressure::Green, 0, 0, GIB, "swarm").is_some());
        assert_eq!(cfg.safety_multiplier, Some(1.15));
    }
    #[test]
    fn corrupt_key_does_not_reset_other_preferences() {
        let cfg = Settings::default().merge(
            &serde_json::json!({"lowCpu":true,"concurrentAgents":"bad","mode":"performance"}),
        );
        assert!(cfg.low_cpu);
        assert_eq!(cfg.mode, "performance");
        assert_eq!(cfg.concurrent_agents, None);
    }
    #[test]
    fn caches_shrink_but_dirty_data_is_not_a_policy_input() {
        let s = sample(16, 8000, 32, 16000, 8);
        let cfg = Settings::default();
        assert!(
            budgets(&s, &cfg, Pressure::Red, 2, 0, GIB).index_cache_bytes
                < budgets(&s, &cfg, Pressure::Green, 2, 0, GIB).index_cache_bytes
        );
    }
    #[test]
    fn provider_learning_keeps_peaks_and_rejects_tiny_failed_starts() {
        let mut cost = ProviderCost::default();
        let now = 100000;
        cost.observe(5 * MIB, now);
        assert_eq!(cost.samples, 0);
        for peak in [GIB, GIB, 3 * GIB] {
            cost.observe(peak, now);
        }
        assert!(cost.estimate("claude", None, now) >= 3 * GIB);
        for _ in 0..100 {
            cost.observe(GIB, now);
        }
        assert_eq!(cost.recent_peaks.len(), 32);
    }
    #[test]
    fn missing_telemetry_is_fail_closed() {
        assert_eq!(
            raw_pressure(&SystemSample::default(), &Settings::default()),
            Pressure::Critical
        );
        assert!(spawn_reason(
            &SystemSample::default(),
            &Settings::default(),
            Pressure::Green,
            0,
            0,
            GIB,
            "swarm"
        )
        .is_some());
    }
    #[test]
    fn hardware_matrix_keeps_low_end_work_sequential_and_adapts_to_external_load() {
        for (ram_gib, cores) in [(4u64, 2usize), (6, 2), (8, 4), (16, 8), (32, 12), (64, 24)] {
            let total = ram_gib * GIB;
            let mut machine = SystemSample {
                physical_total_bytes: total,
                physical_available_bytes: total * 3 / 4,
                commit_used_bytes: total / 2,
                commit_limit_bytes: total * 3 / 2,
                commit_headroom_bytes: total,
                cpu_percent: Some(15.0),
                logical_cpus: cores,
                valid: true,
                sampled_at: 1000,
            };
            let settings = Settings::default();
            let cost =
                ProviderCost::default().estimate("unknown-provider", None, machine.sampled_at);
            let normal = budgets(
                &machine,
                &settings,
                raw_pressure(&machine, &settings),
                0,
                0,
                cost,
            );
            assert!(normal.safe_concurrency >= 1);
            assert!(normal.safe_concurrency <= cores.div_ceil(2));
            if ram_gib <= 6 {
                assert_eq!(normal.safe_concurrency, 1);
            }
            assert!(normal.index_cache_bytes <= 256 * MIB);
            machine.commit_headroom_bytes = 400 * MIB;
            machine.commit_used_bytes = machine.commit_limit_bytes - machine.commit_headroom_bytes;
            assert!(spawn_reason(
                &machine,
                &settings,
                raw_pressure(&machine, &settings),
                0,
                0,
                cost,
                "swarm"
            )
            .is_some());
            println!("simulated {} GiB / {} CPUs: {} safe workers normally; no new worker with only400MiBcommitheadroom",ram_gib,cores,normal.safe_concurrency);
        }
    }

    #[test]
    fn mixed_workers_use_their_own_machine_budget_weight() {
        let s = sample(16, 12000, 32, 24000, 16);
        let settings = Settings::default();
        let cheap = 1600 * MIB;
        assert!(
            spawn_reason_weighted(&s, &settings, Pressure::Green, 1, 0, 6 * GIB, cheap, "swarm")
                .is_none()
        );
        assert!(spawn_reason_weighted(
            &s,
            &settings,
            Pressure::Green,
            2,
            0,
            6 * GIB + cheap,
            cheap,
            "swarm"
        )
        .is_some());
        assert!(spawn_reason_weighted(
            &s,
            &settings,
            Pressure::Green,
            2,
            0,
            cheap * 2,
            4 * GIB,
            "swarm"
        )
        .is_none());
    }
    #[test]
    fn all_cli_bootstraps_are_conservative_and_provider_agnostic() {
        let empty = ProviderCost::default();
        let costs: Vec<_> = [
            "claude",
            "codex",
            "opencode",
            "kimi",
            "cline",
            "future-provider",
        ]
        .iter()
        .map(|p| empty.estimate(p, None, 100))
        .collect();
        assert!(costs.iter().all(|n| *n == 2560 * MIB));
        let mut learned = ProviderCost::default();
        for _ in 0..40 {
            learned.observe(128 * MIB, 100);
        }
        assert_eq!(learned.estimate("future-provider", None, 100), 2560 * MIB);
    }
    #[test]
    fn interactive_launch_waits_only_for_an_exhausted_machine() {
        let mut s = sample(47, 16000, 68, 3000, 16);
        s.cpu_percent = Some(92.0);
        let settings = Settings::default();
        let p = raw_pressure(&s, &settings);
        assert!(p >= Pressure::Yellow && p < Pressure::Critical);
        assert!(spawn_reason(&s, &settings, p, 2, GIB, 2560 * MIB, "interactive").is_none());
        assert!(spawn_reason(&s, &settings, p, 2, GIB, 2560 * MIB, "swarm").is_some());
        s.commit_headroom_bytes = 300 * MIB;
        s.commit_used_bytes = s.commit_limit_bytes - s.commit_headroom_bytes;
        let p = raw_pressure(&s, &settings);
        assert_eq!(p, Pressure::Critical);
        assert!(spawn_reason(&s, &settings, p, 0, 0, GIB, "interactive").is_some());
        assert!(spawn_reason(&SystemSample::default(), &settings, Pressure::Critical, 0, 0, GIB, "interactive").is_none());
        assert!(spawn_reason(&SystemSample::default(), &settings, Pressure::Critical, 0, 0, GIB, "swarm").is_some());
        let cfg = Settings::default().merge(&serde_json::json!({"concurrentAgents":1}));
        let s = sample(47, 16000, 68, 12000, 16);
        assert!(spawn_reason(&s, &cfg, Pressure::Green, 1, 0, GIB, "interactive").is_some());
        assert!(spawn_reason(&s, &cfg, Pressure::Green, 0, 0, GIB, "interactive").is_none());
    }
    #[test]
    fn commit_headroom_below_reserve_is_a_warning_not_red() {
        let settings = Settings::default();
        let s = sample(47, 16000, 12, 2000, 16);
        assert_eq!(raw_pressure(&s, &settings), Pressure::Yellow);
        let s = sample(47, 16000, 12, 1000, 16);
        assert_eq!(raw_pressure(&s, &settings), Pressure::Red);
        let s = sample(47, 16000, 12, 400, 16);
        assert_eq!(raw_pressure(&s, &settings), Pressure::Critical);
    }
}
