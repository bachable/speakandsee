# Speak and See · Model Explorer

[Phase 4 microphone recording and replay](model-explorer-phase-4.md) · [Phase 3 numerical views](model-explorer-phase-3.md) · [Phase 2 English replay](model-explorer-phase-2.md) · [Phase 1 results and reproduction steps](model-explorer-phase-1.md) · [Initial source investigation](model-explorer-investigation.md)

## Agreed scope

The goal is to follow a spoken phrase from microphone samples to the final prediction, inspect the computations behind a particular word, and see how later audio changes earlier predictions. This document records the scope agreed before the engineering investigation. Phase 3 adds numerical views to the English sample replay. Phase 4 introduced live tracing and on-demand replay for English microphone recordings. Explorer now also supports Vietnamese recordings.

| Decision | Choice | What it means |
| --- | --- | --- |
| 1 · Audience | D · All three audiences | Start with plain language for newcomers. Let software engineers inspect data flow, shapes and algorithms. Let ML engineers open the numerical details of individual operations. |
| 2 · Authenticity | C · Fully instrumented model | Capture actual intermediate values from TinyASR. Modify and compile the Rust engine to WebAssembly where necessary. Never present simulated values as results of a run. |
| 3 · Interaction | D · All three modes | Show a live overview during speech, enable interactive replay with pause and scrubbing, and offer a guided walkthrough with forward and backward steps. |
| 4 · Visual direction | B + D · Interactive graph and scientific instruments | Combine an expandable 2D computational graph inspired by [Transformer Explainer](https://poloclub.github.io/transformer-explainer/) with synchronized waveforms, spectrograms, heatmaps and precise controls. Keep the existing visual identity. |
| 5 · Placement | B · Separate full-screen page | Open Model Explorer from the existing demo. Keep dictation and the current Model inspector available. |
| 6 · Depth | C · Individual operations | Step through the math, including matrix multiplication, attention, quantization and decoding. Show actual values, tensor dimensions and equations on demand. |
| 7 · First release | B · English sample and microphone | Support the bundled English recording and the user's own English speech. Keep other languages working in the main demo. Leave room to expand Explorer to them later. |

## Starting questions for the investigation

- Which computations actually run in this version of TinyASR, and in what order? The initial teaching outline covered audio, framing, spectral features, speech detection, encoding, attention, token scoring, search and transcript revisions. Verify that outline against the implementation.
- Which values are already observable? Where do we need to capture new data, and how can we verify it against the unmodified recognizer?
- How can all three modes share the same audio, time selection and numerical evidence while keeping inference responsive and local to the browser?
- How can someone follow one word through the model without confusing its estimated time span with the full context that influenced it?

## Review checkpoint

Before feature development, document feasibility, the proposed user experience and storyboard, the technical architecture, implementation phases, risks and verification criteria. Distinguish proposals from the choices above.

## Proposed experience

**Lead with a revision.** In a run of the bundled English sample, the recognizer wrote “Stockham this year” and then “Stockholm this morning” 320 ms later. Let someone hear what changed, compare the two predictions and follow the evidence back to the audio. The [investigation](model-explorer-investigation.md) records how this was measured and which details still need a custom build.

Open **Model Explorer** from the demo as a full-screen view at `#/explorer`. Offer **Play English sample**, **Record in English** and **Record in Vietnamese**. Explain that Explorer keeps audio in this tab for replay until cleared, replaced or exited. The regular demo keeps its existing behavior. Its past microphone sessions have no saved audio to reopen. Preserve the user's main language and transcript when returning.

### Three ways to explore one recording

- **Live.** Show the real waveform, speech activity, log-mel features and evolving transcript. Light up graph nodes on actual execution events. Distinguish the streaming tail from words already reconsidered with more context. If processing falls behind, show the lag and any skipped passes.
- **Replay.** Pause, scrub, loop a word or range, and move between predictions. Pin two passes for comparison. The audio playhead controls what has been heard. A separate marker shows where the selected word was placed. Highlight the wider context available to each pass.
- **Walkthrough.** Step through the graph with Back and Next. Keep the selected word, pass and time range in view. Offer a one-sentence explanation, then an expandable data view, then a calculation with real operands. Jump into free exploration and resume at the same step. Choose a revision from the current run. If there are none, follow the first completed word. For silence, stop at speech detection and explain the empty transcript.

### Screen layout

| Area | Behavior |
| --- | --- |
| Header | Back to demo, source, live/replay status, walkthrough toggle, clear recording |
| Shared timeline | Transport, zoom, waveform, voice activity, spectrogram, word spans and prediction markers on a common time axis |
| Main canvas | Expandable 2D graph. Separate the speech detector, streaming path, full-context passes and end-of-turn check. Show tensor shapes on connections and highlight the selected path. |
| Detail pane | Explanation, selected time and pass, heatmap or candidate list. Expand a cell to inspect the operation, equation, inputs, intermediate values and result. |
| Transcript | Selectable words, provisional and committed states, pass comparison and links to the token sequence behind a word |

Keep text and controls keyboard accessible. Give charts a numerical or tabular alternative. Use labels and patterns alongside color, preserve both themes and respect reduced motion. Show unavailable data explicitly. Label captured values, replayed computations and derived quantities separately.

### Walkthrough storyboard

The steps below are a reading order. Several paths run on the same audio, and full-context passes revisit earlier steps.

| Step | Interaction | Detail on demand |
| --- | --- | --- |
| 1 · Hear the input | Loop a phrase and zoom from waveform to samples. | Select a 40 ms packet, inspect its 640 samples and see how adjacent analysis windows overlap it. |
| 2 · Find speech | Compare the voice detector with a quiet stretch. | Inspect each 32 ms probability, threshold and resulting state. Compare silence with a separate end-of-turn decision. |
| 3 · Build the spectrogram | Pick one time column and one frequency band. | Step through centering, pre-emphasis, windowing, Fourier transform, power, weighted mel sum and logarithm. Highlight mirrored or padded samples. |
| 4 · Encode sound | Follow a feature row through the convolutional front end and six encoder stacks. | Expand a stack to see its time resolution, layer operations, channel changes, cached context and output. |
| 5 · Inspect one calculation | Click a cell in a projection, then an attention row. | Step through packed weights, scales, activation quantization, dot products and bias. Compare content scores, position scores, masked entries, softmax and the weighted values. |
| 6 · Predict a token and a time advance | Compare the audio representation with the decoder's token history. | Inspect both joiner outputs. Step through a blank, a token emission and a jump to a later frame where present. |
| 7 · Compare search paths | Switch between the greedy stream and a full-context pass. | Step through candidate scores, pruning and merges. See why a locally high token score need not lead to the winning sequence. |
| 8 · Revisit the transcript | Compare the earlier and later passes, replay the additional sound and locate the commit. | Trace token pieces into words, timestamps, display edits and sentence closure. Keep formatting decisions distinct from token choices. |

### Delivery plan for review

1. **Verify the instrumented runtime.** Rebuild the pinned single-threaded engine. Compare stock, rebuilt and traced runs with identical input and clock readings. Capture one feature, one projection cell, one attention row and one token-duration decision. Validate each numerically before expanding the UI.
2. **Connect one complete example.** Build the page, shared timeline, graph and step controls around a real sample revision. Follow a selected word to its winning token path, pass, frame map and original audio. Verify that changing the selection updates every view.
3. **Complete the numerical views.** Cover the remaining walkthrough operations, including search merges and the end-of-turn branch. Add explicit data provenance, comparison controls and bounded detail retrieval.
4. **Complete live recording and replay.** Exercise both sources, memory limits, clock replay, cancellation, microphone cleanup and navigation. Verify accessibility and performance across the demo's desktop browsers and rerun all existing language tests.

These phases sequence the work within the agreed first release. The sample and microphone share the replay workspace. The [phase 1 report](model-explorer-phase-1.md) records the runtime verification.
