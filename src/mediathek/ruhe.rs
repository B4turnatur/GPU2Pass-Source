// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! Wie lange hat niemand Maus oder Tastatur benutzt? Es wird nur die Zeit der letzten Eingabe gelesen, nicht welche es war.

#[repr(C)]
struct LetzteEingabe {
    size: u32,
    zeit: u32,
}

#[link(name = "user32")]
extern "system" {
    fn GetLastInputInfo(info: *mut LetzteEingabe) -> i32;
}
#[link(name = "kernel32")]
extern "system" {
    fn GetTickCount() -> u32;
}

/// Sekunden seit der letzten Eingabe am PC, auch in anderen Programmen. 0, wenn Windows es nicht sagt.
pub fn sekunden() -> f64 {
    let mut i = LetzteEingabe { size: 8, zeit: 0 };
    // SAFETY: Die Struktur hat die angegebene Größe und lebt bis nach dem Aufruf.
    let jetzt = unsafe { if GetLastInputInfo(&mut i) == 0 { return 0.0 } else { GetTickCount() } };
    seit(jetzt, i.zeit)
}

/// Der Zähler von Windows läuft nach 49 Tagen über. Eine Eingabe zwischen beiden Aufrufen läge in der Zukunft und zählt als „gerade eben“.
fn seit(jetzt: u32, eingabe: u32) -> f64 {
    let ms = jetzt.wrapping_sub(eingabe);
    if ms > u32::MAX - 60_000 { 0.0 } else { ms as f64 / 1000.0 }
}

#[cfg(test)]
mod tests {
    #[test]
    fn ueberlauf_und_zukunft() {
        assert_eq!(super::seit(5_000, 2_000), 3.0);
        assert_eq!(super::seit(1_000, u32::MAX - 999), 2.0);
        assert_eq!(super::seit(1_000, 1_016), 0.0);
        assert!(super::sekunden() >= 0.0);
    }
}
