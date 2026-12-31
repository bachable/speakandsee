# Model Explorer phase 2 · English replay

[Scope](model-explorer.md) · [Phase 1 instrumentation](model-explorer-phase-1.md)

The separate `#/explorer` route opens on pass 8 at 2.72 s. Compare pass 7, select “Stockholm” and inspect the token “h”. The full-context decoder emitted it at frame 60 with an advance of two frames. That frame maps to 2.40 s in the recording. The token ranked third among four retained choices for that parent. It survived on the winning history even though a blank scored higher locally. The estimated word span was 1.80–2.36 s in this pass and 1.84–2.60 s at commit.

## Reading the data

- During playback and scrubbing, the playhead determines the latest pass. Choosing a word or token pins that pass for inspection. Selecting a word on the final track opens the pass that committed it. Choosing a token moves to its original frame or, for synthetic padding, the pass time. The purple line on the pass track marks retained audio.
- The upper path shows streaming data for the inspected time. Each chunk covers 320 ms and can be emitted later than the audio it covers. Attention shows layer 1, head 0, with 16 queries and 144 key slots including cached history. The spectrogram and waveform previews show a neighborhood of the inspected time. The timeline stops at 16 seconds and excludes finish padding.
- The middle path uses the selected full-context pass. The encoder grid shows channels 0 through 63 of the 512-component output row at the selected emission. The search view shows four retained choices from that parent. Its scores include the parent and duration. The token log probability alone does not measure word accuracy. When histories merge, the trace follows the same representative as the engine's token list.
- The lower path shows Silero probabilities and state separately from end-of-turn probabilities. The latter are public event values at the engine's reported precision. The bar chart covers the entire recording.
- Displayed spans come from public events. If unchanged text produces no new event, the previous displayed spans persist while the token path updates. Word grouping uses the pack's word-start marker and skips token 12. The loader checks word count and normalized text in order, preserving repeated words and display punctuation. The frame map is zero-based. Emissions beyond it belong to the 800 ms of silence appended by the engine.
- Pass and chunk labels start at 1. Sample, frame, band, query and channel indices start at 0. Waveform heights are scaled PCM peaks. Heatmaps use color for magnitude. The numerical controls show captured values, with normalization of PCM calculated in the viewer.

## Reproduce the fixture

Use the [Phase 1 prerequisites](model-explorer-phase-1.md#reproduce-from-the-project-root), including the pinned Rust nightly and Chrome. Normal development and hosting use the checked-in fixture directly.

```sh
npm run trace:explorer
npm test
npm run build
node tests/explorer.mjs
```

The optional Explorer build applies [an additional patch](../scripts/trace/explorer.patch) after the Phase 1 patch, leaving the stock and benchmark builds intact. It records full-context output row count and winning score (18), token decisions and encoder slices (19), streaming tokens (20) and streaming attention rows (21). The [exporter](../scripts/trace/explorer.js) runs the shipped and instrumented engines with the same 892 clock readings from the Phase 1 English benchmark. It checks all 400 packet responses and finish byte for byte, pairs each new decision with its original tag 5 token, and verifies the counts and input hashes before publishing.

The fixture includes 52 public events, 500 Silero windows, 52 streaming chunks including flush, 46 full-context passes and 726 output tokens. The JSON file contains provenance, events, pass maps, vocabulary entries and selected numerical records. The two little-endian float32 files store streaming features in frame × band order and attention weights in chunk × query × key order. Only these files and the existing WAV are needed for replay. The larger numerical investigation, all rejected search histories and live microphone tracing remain outside this milestone.
