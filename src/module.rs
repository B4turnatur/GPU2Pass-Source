// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! Where library, queue, target size and test bench dock on: short requests of the UI, invoke('modul', { modul, befehl, angaben }).
//! Module and command names, their arguments and what they return are German, because ui/ and saved files use them.
//! `run` is for long work that goes through the queue (progress, pause, cancel): invoke('start_extra', …), `starteExtra()` in ui/module.js.
//! Test without a window:  gpu2pass-open --befehl mediathek.einlesen args.json

use crate::ff::{Ctx, Tools};
use crate::jobs::{JobResult, Sink};
use crate::{bench, queue, library, target_size};
use serde_json::Value;
use std::path::Path;
use std::sync::Arc;

pub type EventSink = Arc<dyn Fn(&str, Value) + Send + Sync>;

/// What a module gets from the program.
pub struct Api {
    tools: Option<Tools>,
    /// sends an event to the UI; names start with the name of the module ("mediathek-stand")
    pub emit: EventSink,
}

impl Api {
    pub fn new(tools: Option<Tools>, emit: EventSink) -> Self {
        Api { tools, emit }
    }
    pub fn tools(&self) -> Result<&Tools, String> {
        self.tools.as_ref().ok_or_else(|| "ffmpeg wurde noch nicht gefunden.".to_string())
    }
}

pub fn command(api: &Api, module: &str, name: &str, args: &Value) -> Result<Value, String> {
    match module {
        "liste" => queue::command(api, name, args),
        "mediathek" => library::command(api, name, args),
        "groesse" => target_size::command(api, name, args),
        "bench" => bench::command(api, name, args),
        _ => Err(format!("Unbekanntes Modul: {module}")),
    }
}

pub fn run(kind: &str, tools: &Tools, ctx: &Ctx, output: &Path, plan: &Value, sink: &dyn Sink) -> Result<JobResult, String> {
    match kind {
        "groesse" => target_size::run(tools, ctx, output, plan, sink),
        "bench" => bench::run(tools, ctx, output, plan, sink),
        _ => Err(format!("Unbekannte Auftragsart: {kind}")),
    }
}

/// The program ends: cancel background work. Must not block.
pub fn end() {
    queue::end();
    library::end();
    target_size::end();
    bench::end();
}

pub fn unknown(name: &str) -> Result<Value, String> {
    Err(format!("Unbekannter Befehl: {name}"))
}
