// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! How long has nobody used mouse or keyboard? Only the time of the last input is read, not what it was.

#[repr(C)]
struct LastInput {
    size: u32,
    time: u32,
}

#[link(name = "user32")]
extern "system" {
    fn GetLastInputInfo(info: *mut LastInput) -> i32;
}
#[link(name = "kernel32")]
extern "system" {
    fn GetTickCount() -> u32;
}

/// Seconds since the last input on the PC, also in other programs. 0 if Windows doesn't say.
pub fn seconds() -> f64 {
    let mut i = LastInput { size: 8, time: 0 };
    // SAFETY: the structure has the size it states and lives until after the call.
    let now = unsafe { if GetLastInputInfo(&mut i) == 0 { return 0.0 } else { GetTickCount() } };
    since(now, i.time)
}

/// The counter of Windows overflows after 49 days. An input between both calls would lie in the future and counts as "just now".
fn since(now: u32, input: u32) -> f64 {
    let ms = now.wrapping_sub(input);
    if ms > u32::MAX - 60_000 { 0.0 } else { ms as f64 / 1000.0 }
}

#[cfg(test)]
mod tests {
    #[test]
    fn overflow_and_future() {
        assert_eq!(super::since(5_000, 2_000), 3.0);
        assert_eq!(super::since(1_000, u32::MAX - 999), 2.0);
        assert_eq!(super::since(1_000, 1_016), 0.0);
        assert!(super::seconds() >= 0.0);
    }
}
