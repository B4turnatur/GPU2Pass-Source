// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
//! Bilder einer Datei zählen, ohne sie ganz zu lesen: MP4/MOV führt ein Verzeichnis aller Bilder, in MKV steht vor jedem
//! Bild ein kleiner Kopf. ffprobe liest dagegen immer alles, bei 14 GB rund 9 Sekunden.
//! Grundsatz: Alles Ungewöhnliche (Bruchstücke, mehrere Bildspuren, besondere Schnittlisten, abgeschnittene Datei …) gibt None,
//! dann liest ffprobe wie bisher. Das Ergebnis muss ffprobe auf die Mikrosekunde gleichen (Test `wie_ffprobe`).
use crate::ff::Packet;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::os::windows::fs::{FileExt, OpenOptionsExt};
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering::Relaxed};

/// Alle Videobilder in Dateireihenfolge, None = lieber ffprobe fragen.
pub fn lese(p: &Path) -> Option<Vec<Packet>> {
    let mut f = File::open(p).ok()?;
    let len = f.metadata().ok()?.len();
    let mut k = [0u8; 8];
    f.read_exact(&mut k).ok()?;
    let v = if &k[4..] == b"ftyp" {
        mp4(&mut f, len)?
    } else if k[..4] == [0x1A, 0x45, 0xDF, 0xA3] && crate::win::springt_schnell(p) {
        mkv(p, len)? // viele kleine Sprünge, auf einer Festplatte wäre das viel langsamer als alles zu lesen
    } else {
        return None;
    };
    (v.len() > 1).then_some(v)
}

/// Sekunden so gerundet, wie ffprobe sie ausgibt.
fn sekunden(zeit: i64, takt: f64) -> f64 {
    (zeit as f64 * takt * 1e6).round() / 1e6
}

// ─────────────────────────────────────────────────────────────── MP4 / MOV

pub(crate) fn be32(b: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_be_bytes(b.get(at..at + 4)?.try_into().ok()?))
}

pub(crate) fn be64(b: &[u8], at: usize) -> Option<u64> {
    Some(u64::from_be_bytes(b.get(at..at + 8)?.try_into().ok()?))
}

/// Die Kästen in `b`: Name und Inhalt. None bei kaputten Längen.
pub(crate) fn kaesten(mut b: &[u8]) -> Option<Vec<([u8; 4], &[u8])>> {
    let mut v = Vec::new();
    while b.len() >= 8 {
        let (n, kopf) = match be32(b, 0)? {
            1 => (usize::try_from(be64(b, 8)?).ok()?, 16),
            0 if v.is_empty() => return None,
            0 => break, // Abschluss in alten MOV-Dateien
            n => (n as usize, 8),
        };
        v.push((b[4..8].try_into().ok()?, b.get(kopf..n)?));
        b = &b[n..];
    }
    Some(v)
}

pub(crate) fn einer<'a>(v: &[([u8; 4], &'a [u8])], name: &[u8; 4]) -> Option<&'a [u8]> {
    let mut it = v.iter().filter(|x| &x.0 == name);
    let x = it.next()?.1;
    it.next().is_none().then_some(x)
}

/// Tabelle aus Zeilen mit `n` Zahlen zu 32 Bit.
pub(crate) fn tabelle(b: &[u8], n: usize) -> Option<impl Iterator<Item = [u32; 3]> + '_> {
    let zeilen = be32(b, 4)? as usize;
    let daten = b.get(8..8 + zeilen.checked_mul(4 * n)?)?;
    Some(daten.chunks_exact(4 * n).map(move |z| {
        let mut r = [0u32; 3];
        for (k, w) in z.chunks_exact(4).enumerate() {
            r[k] = u32::from_be_bytes(w.try_into().unwrap());
        }
        r
    }))
}

fn mp4(f: &mut File, len: u64) -> Option<Vec<Packet>> {
    let (mut at, mut moov) = (0u64, None);
    while at + 8 <= len {
        let mut k = [0u8; 16];
        f.seek(SeekFrom::Start(at)).ok()?;
        f.read_exact(&mut k[..if at + 16 <= len { 16 } else { 8 }]).ok()?;
        let (n, kopf) = match be32(&k, 0)? as u64 {
            0 => (len - at, 8),
            1 => (be64(&k, 8)?, 16),
            n => (n, 8),
        };
        if n < kopf || at.checked_add(n)? > len {
            return None; // abgeschnitten
        }
        match &k[4..8] {
            b"moov" if moov.is_none() && n < 1 << 30 => {
                let mut b = vec![0u8; (n - kopf) as usize];
                f.seek(SeekFrom::Start(at + kopf)).ok()?;
                f.read_exact(&mut b).ok()?;
                moov = Some(b);
            }
            b"moov" | b"moof" => return None,
            _ => {}
        }
        at += n;
    }
    let moov = moov?;
    let oben = kaesten(&moov)?;
    if oben.iter().any(|x| &x.0 == b"mvex") {
        return None;
    }
    let mvhd = einer(&oben, b"mvhd")?;
    let film_takt = be32(mvhd, if *mvhd.first()? == 1 { 20 } else { 12 })? as f64;
    let mut bild = None;
    for (_, t) in oben.iter().filter(|x| &x.0 == b"trak") {
        let t = kaesten(t)?;
        let m = kaesten(einer(&t, b"mdia")?)?;
        if einer(&m, b"hdlr")?.get(8..12)? == b"vide" && bild.replace((t, m)).is_some() {
            return None; // welche ffprobe als erste nimmt, soll es selbst entscheiden
        }
    }
    let (t, m) = bild?;
    let mdhd = einer(&m, b"mdhd")?;
    let takt = be32(mdhd, if *mdhd.first()? == 1 { 20 } else { 12 })?;
    if takt == 0 || film_takt == 0.0 {
        return None;
    }
    let minf = kaesten(einer(&m, b"minf")?)?;
    let stbl = kaesten(einer(&minf, b"stbl")?)?;
    let hat = |n: &[u8; 4]| stbl.iter().any(|x| &x.0 == n);

    let stsz = einer(&stbl, b"stsz")?;
    let (fest, n) = (be32(stsz, 4)?, be32(stsz, 8)? as usize);
    if fest != 0 || n == 0 {
        return None;
    }
    let groesse: Vec<u32> = stsz.get(12..12 + n.checked_mul(4)?)?.chunks_exact(4).map(|w| u32::from_be_bytes(w.try_into().unwrap())).collect();
    if groesse.contains(&0) {
        return None;
    }

    // Zeiten: Dauer je Bild, dazu der Versatz für B-Bilder
    let mut zeit: Vec<i64> = Vec::with_capacity(n);
    let mut jetzt = 0i64;
    for [mal, dauer, _] in tabelle(einer(&stbl, b"stts")?, 2)? {
        if mal as usize > n - zeit.len() || dauer == 0 || dauer > i32::MAX as u32 {
            return None;
        }
        for _ in 0..mal {
            zeit.push(jetzt);
            jetzt += dauer as i64;
        }
    }
    if zeit.len() != n {
        return None;
    }
    if hat(b"ctts") {
        let mut i = 0usize;
        for [mal, versatz, _] in tabelle(einer(&stbl, b"ctts")?, 2)? {
            if mal as usize > n - i || versatz as i32 <= -1 {
                return None;
            }
            for z in &mut zeit[i..i + mal as usize] {
                *z += versatz as i64;
            }
            i += mal as usize;
        }
        if i != n {
            return None;
        }
    }

    // Schnittliste: nur „ab dem ersten Bild, bis zum Ende“, davor höchstens eine Pause
    let (erstes, letztes) = (*zeit.iter().min()?, *zeit.iter().max()?);
    let mut schieben = 0i64;
    if let Some((_, e)) = t.iter().find(|x| &x.0 == b"edts") {
        let k = kaesten(e)?;
        let e = einer(&k, b"elst")?;
        let lang = *e.first()? == 1;
        let breit = if lang { 20 } else { 12 };
        let mut teile = Vec::new();
        for i in 0..be32(e, 4)? as usize {
            let z = e.get(8 + i * breit..8 + (i + 1) * breit)?;
            let (dauer, ab, tempo) = if lang { (be64(z, 0)?, be64(z, 8)? as i64, be32(z, 16)?) } else { (be32(z, 0)? as u64, be32(z, 4)? as i32 as i64, be32(z, 8)?) };
            if tempo != 0x10000 {
                return None;
            }
            teile.push((dauer, ab));
        }
        let pause = match teile[..] {
            [_] => 0,
            [(d, -1), _] => d,
            _ => return None,
        };
        let (dauer, ab) = *teile.last()?;
        if ab != erstes || (dauer as f64 / film_takt * takt as f64) < (letztes - ab + 1) as f64 {
            return None;
        }
        schieben = (pause as f64 * takt as f64 / film_takt).round() as i64 - ab;
    }

    // Liegen alle Bilder wirklich in der Datei? (Sonst liest ffprobe weniger, als das Verzeichnis nennt)
    let orte: Vec<u64> = if hat(b"co64") {
        let b = einer(&stbl, b"co64")?;
        b.get(8..8 + (be32(b, 4)? as usize).checked_mul(8)?)?.chunks_exact(8).map(|w| u64::from_be_bytes(w.try_into().unwrap())).collect()
    } else {
        tabelle(einer(&stbl, b"stco")?, 1)?.map(|z| z[0] as u64).collect()
    };
    let gruppen: Vec<[u32; 3]> = tabelle(einer(&stbl, b"stsc")?, 3)?.collect();
    let mut i = 0usize;
    for (g, z) in gruppen.iter().enumerate() {
        let bis = gruppen.get(g + 1).map_or(orte.len(), |x| (x[0] as usize).saturating_sub(1));
        if z[0] == 0 || z[2] != gruppen[0][2] || bis > orte.len() || (g == 0 && z[0] != 1) {
            return None; // mehrere Formate in einer Spur
        }
        for ort in orte.get(z[0] as usize - 1..bis)? {
            let b = groesse.get(i..i.checked_add(z[1] as usize)?)?;
            if ort.checked_add(b.iter().map(|&x| x as u64).sum::<u64>())? > len {
                return None;
            }
            i += b.len();
        }
    }
    if i != n {
        return None;
    }

    let mut key = vec![!hat(b"stss"); n];
    if hat(b"stss") {
        for [k, ..] in tabelle(einer(&stbl, b"stss")?, 1)? {
            *key.get_mut((k as usize).checked_sub(1)?)? = true;
        }
    }
    let takt = 1.0 / takt as f64;
    Some((0..n).map(|i| Packet { pts: sekunden(zeit[i] + schieben, takt), size: groesse[i] as u64, key: key[i] }).collect())
}

// ─────────────────────────────────────────────────────────────── MKV / WebM

/// Zahl veränderlicher Länge. `marke`: das Längenbit bleibt stehen (bei Kennungen).
pub(crate) fn vint(b: &[u8], marke: bool) -> Option<(u64, usize)> {
    let n = b.first()?.leading_zeros() as usize + 1;
    if n > 8 {
        return None;
    }
    let mut v = if marke { b[0] as u64 } else { b[0] as u64 & ((1u64 << (8 - n)) - 1) };
    for x in b.get(1..n)? {
        v = v << 8 | *x as u64;
    }
    // lauter Einsen heißt „Länge unbekannt“ (abgebrochene Aufnahme)
    (marke || v != (1u64 << (7 * n)) - 1).then_some((v, n))
}

/// Kopf eines Elements: Kennung, Länge des Inhalts, Länge des Kopfs.
pub(crate) fn element(b: &[u8]) -> Option<(u64, u64, usize)> {
    let (id, a) = vint(b, true)?;
    let (n, c) = vint(b.get(a..)?, false)?;
    Some((id, n, a + c))
}

pub(crate) fn zahl(b: &[u8]) -> u64 {
    b.iter().fold(0, |v, x| v << 8 | *x as u64)
}

pub(crate) fn inhalt(mut b: &[u8]) -> Option<Vec<(u64, &[u8])>> {
    let mut v = Vec::new();
    while !b.is_empty() {
        let (id, n, k) = element(b)?;
        let ende = k.checked_add(usize::try_from(n).ok()?)?;
        v.push((id, b.get(k..ende)?));
        b = &b[ende..];
    }
    Some(v)
}

/// Liest bis zu `n` Bytes ab `at` (am Dateiende weniger).
pub(crate) fn hole(f: &File, at: u64, b: &mut [u8]) -> Option<usize> {
    let mut da = 0;
    while da < b.len() {
        match f.seek_read(&mut b[da..], at + da as u64).ok()? {
            0 => break,
            n => da += n,
        }
    }
    Some(da)
}

fn mkv(p: &Path, len: u64) -> Option<Vec<Packet>> {
    // FILE_FLAG_RANDOM_ACCESS: Windows soll nicht auf Verdacht weiterlesen
    let oeffne = || File::options().read(true).custom_flags(0x1000_0000).open(p).ok();
    let f = oeffne()?;
    let mut k = [0u8; 32];
    let kopf = |at: u64, k: &mut [u8; 32]| hole(&f, at, k).and_then(|n| element(&k[..n]));
    let (_, n, h) = kopf(0, &mut k)?;
    let mut at = h as u64 + n;
    let (id, n, h) = kopf(at, &mut k)?;
    at += h as u64;
    let ende = at.checked_add(n)?;
    if id != 0x18538067 || ende > len {
        return None;
    }
    let (mut takt, mut spur, mut haufen) = (1_000_000u64, None, Vec::new());
    while at < ende {
        let (id, n, h) = kopf(at, &mut k)?;
        let von = at + h as u64;
        at = von.checked_add(n)?;
        if at > ende {
            return None;
        }
        match id {
            0x1F43B675 => haufen.push((von, n)),
            0x1549A966 | 0x1654AE6B if n < 64 << 20 => {
                let mut b = vec![0u8; n as usize];
                if hole(&f, von, &mut b)? != b.len() {
                    return None;
                }
                let teile = inhalt(&b)?;
                if id == 0x1549A966 {
                    if let Some(x) = teile.iter().find(|x| x.0 == 0x2AD7B1) {
                        takt = zahl(x.1);
                    }
                    continue;
                }
                for (_, t) in teile.iter().filter(|x| x.0 == 0xAE) {
                    let t = inhalt(t)?;
                    let wert = |id| t.iter().find(|x| x.0 == id).map(|x| x.1);
                    if wert(0x83).map(zahl) != Some(1) {
                        continue;
                    }
                    // gepackte Köpfe (0x6D80) ändern die Größe, ein eigener Takt (0x23314F) die Zeit
                    if spur.is_some() || wert(0x6D80).is_some() || wert(0x23314F).is_some() || wert(0x56AA).is_some() {
                        return None;
                    }
                    // In AVI-Art verpackt (V_MS/VFW) stehen andere Zeiten, ProRes und RealVideo ändern die Größe
                    if ![b"V_AV1".as_slice(), b"V_MPEG4/ISO/AVC", b"V_MPEGH/ISO/HEVC", b"V_VP9", b"V_VP8"].contains(&wert(0x86)?) {
                        return None;
                    }
                    spur = Some(zahl(wert(0xD7)?));
                }
            }
            _ => {}
        }
    }
    let spur = spur?;
    if takt == 0 || haufen.is_empty() {
        return None;
    }
    // Viele Haufen gleichzeitig: Eine SSD antwortet auf viele kleine Fragen zusammen viel schneller als nacheinander
    let (naechster, kaputt) = (AtomicUsize::new(0), AtomicBool::new(false));
    let mut teile: Vec<(usize, Vec<Packet>)> = std::thread::scope(|s| {
        let faeden: Vec<_> = (0..16)
            .map(|_| {
                s.spawn(|| {
                    let mut v = Vec::new();
                    // eigener Griff je Faden: über denselben arbeitet Windows alles nacheinander ab
                    let Some(f) = oeffne() else { kaputt.store(true, Relaxed); return v };
                    while !kaputt.load(Relaxed) {
                        let i = naechster.fetch_add(1, Relaxed);
                        let Some(&(von, n)) = haufen.get(i) else { break };
                        match haufen_lesen(&f, von, n, spur, takt) {
                            Some(p) => v.push((i, p)),
                            None => kaputt.store(true, Relaxed),
                        }
                    }
                    v
                })
            })
            .collect();
        faeden.into_iter().flat_map(|t| t.join().unwrap_or_else(|_| { kaputt.store(true, Relaxed); Vec::new() })).collect()
    });
    if kaputt.load(Relaxed) {
        return None;
    }
    teile.sort_by_key(|t| t.0);
    Some(teile.into_iter().flat_map(|t| t.1).collect())
}

/// Ein Haufen (Cluster): nur die Köpfe der Blöcke lesen, die Bilddaten überspringen.
fn haufen_lesen(f: &File, von: u64, n: u64, spur: u64, takt: u64) -> Option<Vec<Packet>> {
    let (mut at, ende) = (von, von + n);
    let (mut start, mut v) = (None, Vec::new());
    let mut b = [0u8; 512];
    let (mut b_at, mut b_n) = (0u64, 0usize); // was gerade in `b` steht
    while at < ende {
        // 64 Bytes reichen für jeden Kopf samt Anfang des Blocks
        if at < b_at || at + 64 > b_at + b_n as u64 {
            b_n = hole(f, at, &mut b)?;
            b_at = at;
        }
        let k = &b[(at - b_at) as usize..b_n];
        let (id, n, h) = element(k)?;
        let innen = at + h as u64;
        let k = &k[h..];
        at = innen.checked_add(n)?;
        if at > ende {
            return None;
        }
        match id {
            0xE7 => start = Some(zahl(k.get(..usize::try_from(n).ok().filter(|n| *n <= 8)?)?) as i64),
            0xA3 => v.extend(block(k, n, spur, start?, takt)?.map(|(pts, size, flags)| Packet { pts, size, key: flags & 0x80 != 0 })),
            0xA0 => {
                // Block mit Zusätzen: ein Verweis auf ein anderes Bild (0xFB) heißt „kein Keyframe“
                let (mut a, mut bild, mut verweis) = (innen, None, false);
                while a < at {
                    let mut k = [0u8; 64];
                    let da = hole(f, a, &mut k)?;
                    let (id, n, h) = element(&k[..da])?;
                    match id {
                        0xA1 => bild = Some(block(&k[h..da], n, spur, start?, takt)?),
                        0xFB => verweis = true,
                        _ => {}
                    }
                    a = a.checked_add(h as u64)?.checked_add(n)?;
                }
                if a != at {
                    return None;
                }
                v.extend(bild.flatten().map(|(pts, size, _)| Packet { pts, size, key: !verweis }));
            }
            _ => {}
        }
    }
    Some(v)
}

/// Some(None) = gehört zu einer anderen Spur.
fn block(k: &[u8], n: u64, spur: u64, start: i64, takt: u64) -> Option<Option<(f64, u64, u8)>> {
    let (s, h) = vint(k, false)?;
    if s != spur {
        return Some(None);
    }
    let rel = i16::from_be_bytes(k.get(h..h + 2)?.try_into().ok()?) as i64;
    let flags = *k.get(h + 2)?;
    if flags & 0x06 != 0 {
        return None; // mehrere Bilder in einem Block
    }
    Some(Some((sekunden(start + rel, takt as f64 / 1e9), n.checked_sub(h as u64 + 3)?, flags)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ff;

    /// Vergleicht mit ffprobe. Ok(false) = der schnelle Weg hat abgelehnt.
    fn vergleiche(t: &ff::Tools, p: &Path) -> Result<bool, String> {
        let Some(mut a) = lese(p) else { return Ok(false) };
        a.sort_by(|a, b| a.pts.total_cmp(&b.pts));
        let b = ff::read_packets_ffprobe(t, None, p)?;
        if a.len() != b.len() {
            return Err(format!("{}: {} statt {} Bilder", p.display(), a.len(), b.len()));
        }
        match a.iter().zip(&b).position(|(a, b)| (a.pts - b.pts).abs() > 1.5e-6 || a.size != b.size || a.key != b.key) {
            Some(i) => Err(format!("{}: Bild {i}: {:?} statt {:?}", p.display(), (a[i].pts, a[i].size, a[i].key), (b[i].pts, b[i].size, b[i].key))),
            None => Ok(true),
        }
    }

    #[test]
    fn wie_ffprobe() {
        let t = ff::find_tools(None).unwrap();
        let d = std::env::temp_dir().join(format!("g2p-verzeichnis-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        let mach = |name: &str, vor: &[&str], args: &[&str]| {
            let p = d.join(name);
            let mut c = ff::cmd(&t.ffmpeg);
            c.args(["-v", "error", "-y"]).args(vor).args(args).arg(&p);
            ff::run(None, c).unwrap();
            p
        };
        let bild = ["-f", "lavfi", "-i", "testsrc2=s=320x240:r=30000/1001:d=4", "-f", "lavfi", "-i", "sine=d=4"];
        let a = mach("a.mp4", &bild, &["-c:v", "mpeg4", "-bf", "2", "-g", "25", "-c:a", "aac"]);
        let q = a.to_str().unwrap();
        for (name, vor, args, schnell) in [
            ("vorn.mp4", vec!["-i", q], vec!["-c", "copy", "-movflags", "+faststart"], true),
            ("spaet.mp4", vec!["-i", q, "-itsoffset", "0.7", "-i", q], vec!["-map", "0:a", "-map", "1:v", "-c", "copy"], true),
            ("film.mov", vec!["-i", q], vec!["-c", "copy"], true),
            ("schnitt.mp4", vec!["-ss", "1.3", "-i", q], vec!["-c", "copy"], false),
            ("stuecke.mp4", vec!["-i", q], vec!["-c", "copy", "-movflags", "+frag_keyframe+empty_moov"], false),
        ] {
            let p = mach(name, &vor, &args);
            assert_eq!(vergleiche(&t, &p).unwrap(), schnell, "{name}");
        }
        assert!(vergleiche(&t, &a).unwrap());
        // abgeschnitten: Verzeichnis vorn heil, Bilder fehlen
        let b = std::fs::read(d.join("vorn.mp4")).unwrap();
        std::fs::write(d.join("halb.mp4"), &b[..b.len() / 2]).unwrap();
        assert!(lese(&d.join("halb.mp4")).is_none());
        let _ = std::fs::remove_dir_all(&d);
    }

    /// Kaputte Dateien dürfen höchstens abgelehnt werden, nie abstürzen oder hängen.
    #[test]
    fn kaputtes_stuerzt_nicht_ab() {
        let t = ff::find_tools(None).unwrap();
        let d = std::env::temp_dir().join(format!("g2p-kaputt-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        let mut zufall = 12345u64;
        let mut wuerfel = |n: usize| {
            zufall = zufall.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            (zufall >> 33) as usize % n
        };
        for name in ["a.mp4", "a.mkv"] {
            let p = d.join(name);
            let mut c = ff::cmd(&t.ffmpeg);
            c.args(["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=64x64:r=30:d=2", "-c:v", "mpeg4"]).arg(&p);
            ff::run(None, c).unwrap();
            let mut heil = std::fs::read(&p).unwrap();
            if name.ends_with("mkv") {
                // die Prüfung kennt MPEG-4 in MKV nicht als schnellen Fall: Kennung gleich lang austauschen
                if let Some(i) = heil.windows(15).position(|w| w == b"V_MPEG4/ISO/ASP") {
                    heil[i + 14] = b'C';
                    heil[i + 13] = b'V';
                }
            }
            for _ in 0..400 {
                let mut b = heil.clone();
                for _ in 0..1 + wuerfel(4) {
                    // bevorzugt vorn und hinten, dort stehen die Verzeichnisse
                    let i = match wuerfel(3) { 0 => wuerfel(b.len()), 1 => wuerfel(1500.min(b.len())), _ => b.len() - 1 - wuerfel(1500.min(b.len())) };
                    b[i] = wuerfel(256) as u8;
                }
                std::fs::write(&p, &b).unwrap();
                let _ = lese(&p);
            }
        }
        let _ = std::fs::remove_dir_all(&d);
    }

    /// Alle Videos unter G2P_CLIPS (mehrere Ordner mit `;`) gegen ffprobe: cargo test --release clips_wie_ffprobe -- --ignored --nocapture
    #[test]
    #[ignore]
    fn clips_wie_ffprobe() {
        let t = ff::find_tools(None).unwrap();
        let (mut ja, mut nein, mut falsch) = (0, 0, 0);
        let mut offen: Vec<_> = std::env::var("G2P_CLIPS").unwrap().split(';').map(std::path::PathBuf::from).collect();
        while let Some(p) = offen.pop() {
            if p.is_dir() {
                offen.extend(p.read_dir().into_iter().flatten().flatten().map(|e| e.path()));
            } else if ["mp4", "mov", "mkv", "webm", "m4v"].contains(&crate::jobs::ext_of(&p).as_str()) {
                let z = std::time::Instant::now();
                let _ = lese(&p);
                let z = z.elapsed().as_secs_f64();
                match vergleiche(&t, &p) {
                    Ok(true) => ja += 1,
                    Ok(false) => { nein += 1; println!("abgelehnt  {}", p.display()); }
                    Err(e) => { falsch += 1; println!("FALSCH     {e}"); }
                }
                if z > 0.1 { println!("{z:.2} s  {}", p.display()); }
            }
        }
        println!("gleich {ja}, abgelehnt {nein}, falsch {falsch}");
        assert_eq!(falsch, 0);
    }
}
