# LD1 before / after (interleaved)

The desktop app built from `main` (`f3f33b1`) and from each LD1 branch (#314 outline lookup, #317 outline rows, #312 first-key restyle, #310 heading sizes) and from all four merged (`ld1-all`), staged side by side and measured with `scripts/spike-b0/electron.ts` through `B0_STAGE`.

- Three rounds; each round runs every build once, back to back, at 2, 4 and 8 MiB, so machine load (load average 30 → 6 over the run, 2026-12-01) spreads over all builds.
- Each `<build>-r<n>.json` is one round. `summary.json` holds the medians of the three rounds per build and size: open, settle, longest task, heap, and typing p50 / p95 / max at the end of the document and in the title.
- Machine: Apple M5 Max, 18 cores, 48 GiB, macOS 27.2, Electron 45.3.2. A context machine, not the reference Mac.
