// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! Andockstelle fuer Mediathek und Warteschlange: kurze Anfragen der Oberflaeche, invoke('modul', { modul, befehl, angaben }).
//! `auftrag` is for long work that runs through the queue (progress, pause, cancel): invoke('start_extra', …), `starteExtra()` in ui/module.js.
//! Ohne Fenster testen:  gpu2pass --befehl mediathek.einlesen angaben.json

use crate::ff::{Ctx, Tools};
use crate::jobs::{JobResult, Sink};
use crate::{bench, liste, mediathek, target_size};
use serde_json::Value;
use std::path::Path;
use std::sync::Arc;

pub type Melder = Arc<dyn Fn(&str, Value) + Send + Sync>;

/// Was ein Modul vom Programm bekommt.
pub struct Api {
    tools: Option<Tools>,
    /// schickt ein Ereignis an die Oberflaeche; Namen beginnen mit dem Modulnamen ("mediathek-stand")
    pub melden: Melder,
}

impl Api {
    pub fn new(tools: Option<Tools>, melden: Melder) -> Self {
        Api { tools, melden }
    }
    pub fn tools(&self) -> Result<&Tools, String> {
        self.tools.as_ref().ok_or_else(|| "ffmpeg wurde noch nicht gefunden.".to_string())
    }
}

pub fn befehl(api: &Api, modul: &str, name: &str, angaben: &Value) -> Result<Value, String> {
    match modul {
        "liste" => liste::befehl(api, name, angaben),
        "mediathek" => mediathek::befehl(api, name, angaben),
        "groesse" => target_size::befehl(api, name, angaben),
        "bench" => bench::befehl(api, name, angaben),
        _ => Err(format!("Unbekanntes Modul: {modul}")),
    }
}

pub fn auftrag(art: &str, tools: &Tools, ctx: &Ctx, ausgabe: &Path, plan: &Value, sink: &dyn Sink) -> Result<JobResult, String> {
    match art {
        "groesse" => target_size::auftrag(tools, ctx, ausgabe, plan, sink),
        "bench" => bench::auftrag(tools, ctx, ausgabe, plan, sink),
        _ => Err(format!("Unbekannte Auftragsart: {art}")),
    }
}

/// Das Programm endet: Hintergrundarbeit abbrechen. Darf nicht blockieren.
pub fn ende() {
    liste::ende();
    mediathek::ende();
    target_size::ende();
    bench::ende();
}

pub fn unbekannt(name: &str) -> Result<Value, String> {
    Err(format!("Unbekannter Befehl: {name}"))
}
