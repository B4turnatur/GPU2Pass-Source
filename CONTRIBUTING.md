# Contributing

Bug reports, measurements from other graphics cards and pull requests are welcome.

- **Reports:** card, driver version, the command or settings, and the log of the job. A short clip helps most.
- **Quality comparisons:** compare at the same file size or at the same score, never both different. Say which metric, and use more than one.
- **Pull requests:** one topic each. Run `cargo test` first. If you touch the engine, say whether the output changed (it is deterministic, the
  same input gives the same bits) and what that does to size and score on at least two clips.
- **New source files** start with the same three lines as [src/ff.rs](src/ff.rs). Add yourself to [AUTHORS](AUTHORS).

By sending code you agree that it is published under the GPL-3.0 with the [additional terms](ADDITIONAL-TERMS.md) of this project, and that
Baturnatur may also use it in the closed edition of GPU2Pass. If you only want the first, say so in the pull request.
