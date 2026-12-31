# Model Explorer engineering investigation

This is the initial investigation. See the [phase 1 report](model-explorer-phase-1.md) for subsequent rebuild, numerical checks and performance measurements.

[Agreed scope and proposed experience](model-explorer.md)

**Finding.** The pinned Rust code computes the values we want to show. The shipped ASR WebAssembly interface exposes recognition events and hides most intermediate values. A separate instrumented build looks feasible. A stock replay experiment succeeded. Numerical parity and overhead for a modified binary remain unverified.

## Evidence from the English sample

I checked the local runtime and detector against [the pinned hashes](../scripts/assets.mjs) and the English pack against [the language manifest](../src/languages.json). All matched. I inspected the exported functions, read the pack's TZF3 header and tensor metadata, and ran the shipped WebAssembly directly under Node 25.8.1.

The input was [sample.wav](../public/sample.wav), 256,000 mono PCM samples at 16 kHz. I divided the signed 16-bit values by 32,768, pushed 400 packets of 640 samples with language `en`, beam width 4 and low-CPU mode off, then called finish. These are selected events from that run. Times mean **audio consumed**, independent of how long computation took.

| Audio consumed | Observation |
| --- | --- |
| 1.12 s | The open text ended in “early days.” |
| 1.44 s | The ending changed to “early train.” |
| 2.40 s | The recognizer displayed “I took the early train to Stockham this year.” |
| 2.72 s | It displayed “I took the early train to Stockholm this morning.” |
| 3.24 s | The end-of-turn probability was 0.909. |
| 3.48 s | It committed the sentence. The estimated span for “Stockholm” was 1.84–2.60 s. |

The first run used a monotonic clock and recorded all 892 calls to the imported `env.now` function. A fresh instance replayed those readings in order with the same audio. It consumed all 892 readings and returned identical nonempty recognition event payloads at the same input boundaries. This checks repeatability for one stock run. Browser playback can resample the audio and scheduling varies. Use actual events from the current run for the walkthrough.

**Why capture the clock?** [Session scheduling][session] uses elapsed computation time to space full-context refreshes. It can even disable streaming on a slow device. Collecting every tensor live could change the history we are trying to explain. Save the original clock sequence cheaply in the worker and replay it for targeted inspection. Keep real elapsed time separate for performance measurements. Compare the event sequence, pass identifiers and clock consumption before attaching replayed details to a live prediction. If they diverge, keep the original history and report the mismatch.

## What executes

The existing [capture worklet](../src/capture.js) sends 40 ms packets. The [worker](../src/engine.worker.ts) retains 10 ms energy levels and the [UI](../src/recognition.ts) derives a history capped at 200 rows. Neither preserves the input needed for replay. The model's own clocks and branches matter more than the packet boundary.

```mermaid
flowchart LR
  A[16 kHz samples] --> S[Streaming features and encoder]
  S --> G[Greedy token and duration decisions]
  A --> V[Silero speech activity]
  A --> B[Buffered original audio]
  V --> R[Refresh and pause decisions]
  B --> C[Select context and compress silence]
  R --> C
  C --> F[Full-context features and encoder]
  F --> D[Beam search over tokens and durations]
  B --> E[End-of-turn evaluation]
  R --> E
  G --> W[Combine open words and streaming tail]
  D --> W
  W --> T[Displayed transcript and revisions]
  E --> K[Sentence closure]
  K --> T
```

- **Speech and pauses.** [Silero][vad] consumes 512 samples at a time, or 32 ms. The English pack uses the defaults of 0.50 to enter speech and 0.35 to leave. [Session::frame][frame] also feeds the streaming recognizer independently. After speech, the end-of-turn head can run at 240 ms of quiet and again at 480 ms. A high score can lead to closure at 480 ms if silence continues. Show speech probability and end-of-turn probability on separate tracks.
- **Features.** [Fbank::frame][fbank] uses 400 samples every 160 samples, centered at sample `160i + 80`. It mirrors out-of-range samples, removes the mean, applies 0.97 pre-emphasis and a Povey window, then computes a 512-point power spectrum and 80 log-mel bands from 20 to 7,600 Hz. A cell is `ln(max(sum(weight × power), f32::EPSILON))`. Trace the ASR filterbank itself. The exported `tinylid_log_mel` belongs to language identification.
- **Streaming.** [Stream::accept and chunk][stream] use a 45-row feature window and advance by 32 rows for this pack. Convolution, ConvNeXt, projection and a language vector feed 16 encoder positions. The stream caches prior context, masks unfilled positions and emits eight 512-component encoder rows per complete chunk at 25 Hz.
- **Full context.** The session can refresh the open sentence during speech, at a pause and on finish. [Compression][compress] can drop quiet intervals and appends 12,800 zero samples. Preserve the exact retained-frame map and mark the 800 ms synthetic tail. A selected word's timestamps alone cannot reproduce a pass. [Display logic][display] filters duplicate words and can add a temporary ellipsis.
- **Tokenization and timing.** [Word assembly][words] joins pieces using the word-start marker, skips the end-of-utterance token and uses frame indices for timing. Trace token membership through filtering and formatting. Keep the emission frame, estimated word span, amount of audio consumed and wall-clock time distinct.

### Encoder details from the shipped English pack

The English/Russian/Ukrainian pack selects the Zipformer path. These are actual configuration values from the local pack, interpreted using the [loader][loader]. The downsampling factor applies inside each stack relative to the 50 Hz input. [The stack][stack] restores the timeline before passing its result onward.

| Stack | Layers | Width | Heads | Downsampling | Rows inside a streaming chunk |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1 | 2 | 192 | 4 | 1 | 16 |
| 2 | 2 | 256 | 4 | 2 | 8 |
| 3 | 3 | 384 | 4 | 4 | 4 |
| 4 | 3 | 512 | 8 | 8 | 2 |
| 5 | 3 | 384 | 4 | 4 | 4 |
| 6 | 2 | 256 | 4 | 2 | 8 |

[The encoder][encoder] combines the last stack with extra channels from wider stacks before final downsampling. [Each layer][layer] computes attention weights once and reuses them across submodules. Show the real sequence of feed-forward, nonlinear attention, self-attention, convolution, bypass and normalization operations when expanded.

**First numerical example.** The first attention input projection has a 272 × 192 INT4 weight matrix with groups of 64 and a float bias. Select one of the 16 input rows and one output channel. Show its three groups, packed codes, activation values, scales, partial sums, bias and recorded output. [The kernel][quant] shifts INT4 codes and compensates in the scale. Show logical values and kernel representation separately. Other tensors include INT8 and float32. Inspect the executed path before choosing the equation.

**Attention.** [The weights calculation][attention] combines content dot products with a learned relative-position term, masks missing context and applies softmax over keys. A first-stack streaming head has 16 queries and 144 key slots including 128 cached positions. Trace one selected row before and after each operation, then follow it into a weighted value. Show unavailable history as masked. Attention alone cannot establish what caused a word choice.

### The decoder predicts two things

The pack contains a five-row duration projection. This selects the token-and-duration transducer (TDT) branches. The joiner combines projected acoustic and decoder states with `tanh`, then scores token pieces and frame advances of 0–4 separately. The [language-specific output][ids] selects the active token IDs from the 3,104-piece multilingual vocabulary. Capture that ID mapping alongside the scores.

- [Greedy streaming][greedy] chooses a token and a duration. Blank must advance. A nonblank can stay on the same frame, subject to a repetition limit. A jump may carry into the next chunk.
- [Full-context search][beam] keeps up to four hypotheses per pruning step in this demo. Without phrase bias, a candidate score is the previous log score plus the token and duration log probabilities. Identical token histories arriving in the same bucket can merge by log addition. Draw a graph with merge edges, frame jumps and same-frame rounds. Retain the winning path, rejected alternatives and reason for each removal.
- A displayed revision can compare two separate model passes. A candidate competing within a single pass is a different comparison. Label both. When normalizing captured greedy logits for display, identify those probabilities as derived. Avoid interpreting a token probability as word accuracy.

## Proposed implementation

1. **Isolate the runtime.** Use the [single-thread SIMD build][build] at upstream revision `c2e03f26442ab2e4b9e14c3919a85eede2f86d84`. Maintain a small versioned patch and a reproducible build recipe with Rust version, flags, license and artifact hash. Give the trace binary a separate cache key. Keep the existing worker and binary for normal dictation. Reuse the English pack and detector. The local Rust installation lacks the `wasm32-unknown-unknown` target. Install it for the first build. No toolchain or binary changes were made during this investigation.
2. **Capture a small live record.** An Explorer worker owns the engine, copies the resampled PCM before release and tracks packet lengths, [clock values][clock], speech probabilities, feature rows, execution markers and unabridged recognition events. Give each pass a unique ID and kind (stream, refresh, final or end-of-turn). Include its input range, compression map, padding, active options, original token IDs and word relationships. Record when streaming is skipped. Keep raw samples and tensors out of React state and persistent storage.
3. **Request details on demand.** Send the worker a run ID, pass ID and coordinates such as layer, head, query, frame, hypothesis and operation. Replay from the original start through the chosen pass with the saved clock. Capture only the requested slices before Rust recycles their buffers. Drain a bounded trace buffer after each push and finish, copying typed arrays before memory growth or session teardown. Report truncation explicitly. Cache recent slices, cancel obsolete requests and ignore stale results. Start with one active model and reserve expensive replays for stopped sessions.
4. **Link views by identity.** Maintain one selection shared by the graph, charts, transcript and walkthrough. Index time using integer input samples. For full passes, map processed frames back to original samples and show gaps. Preserve separate event IDs for repeated words and parent IDs for merged hypotheses. A selected word highlights its estimated span, the model's available context and the exact traced decisions as three distinct overlays.
5. **Bound memory and retention.** Mono float32 PCM costs 64,000 bytes/s. The sample takes 1,024,000 bytes, plus about 512,000 bytes for a single 100 Hz × 80-band float32 series. By comparison, a single 500 × 500 float32 attention head costs 1 MB per pass. Avoid storing every layer across repeated passes. As an initial test budget, try 60 seconds of Explorer input and 32 MiB of cached detail beyond model memory. Show the limit before recording and stop cleanly at it. Tune against measurements. Clear, replacement and exit should stop tracks, release buffers and invalidate pending responses. Preserve ordinary dictation's existing retention behavior.

## How to verify before expanding the feature

| Check | Evidence required |
| --- | --- |
| Runtime parity | Feed stock, rebuilt untraced and traced engines identical PCM, packet boundaries, options and clock readings. Compare every event, word, timestamp and end-of-turn score. Investigate any divergence before trusting the traces. |
| Numerical integrity | Recompute a mel cell, one quantized projection output, a masked attention row and a token-duration score from captured inputs. Compare against recorded outputs. Document tolerances for float operations and verify token IDs, pruning and merge decisions exactly. |
| Replay and alignment | Seek backward and forward across a revision, a long pause, repeated words, a partial last packet and final padding. Verify the same pass and values reappear. Simulate a clock mismatch and a missing slice. |
| Responsiveness | Measure live overhead, audio backlog, skipped streaming, heap growth, replay latency and cancellation on the sample and a longer synthetic microphone run. Test with the detail cache full. Record these measurements before fixing the recording budget. |
| Product behavior | Test the sample and microphone, denial of permission, silence, stop, clear, exit and language restoration. Check network requests for local-only processing. Verify keyboard navigation, reduced motion and both themes in Chrome, Firefox and WebKit. Rerun existing tests for all four languages. |

The most important unresolved question is whether a small live trace preserves scheduling under realistic browser load. Matching clock-controlled runs tests the computations. Separate live comparisons are needed to measure any timing changes.

## Source references

All Rust links above point to the exact [TinyASR revision](https://github.com/dkaraush/tinyasr/tree/c2e03f26442ab2e4b9e14c3919a85eede2f86d84/) pinned by the demo. Pack dimensions and tensor types came from the local English pack. Sample events came from the stock runtime experiment described above.

[session]: https://github.com/dkaraush/tinyasr/blob/c2e03f26442ab2e4b9e14c3919a85eede2f86d84/src/session.rs#L346-L381
[vad]: https://github.com/dkaraush/tinyasr/blob/c2e03f26442ab2e4b9e14c3919a85eede2f86d84/src/vad.rs#L15
[frame]: https://github.com/dkaraush/tinyasr/blob/c2e03f26442ab2e4b9e14c3919a85eede2f86d84/src/session.rs#L519-L621
[fbank]: https://github.com/dkaraush/tinyasr/blob/c2e03f26442ab2e4b9e14c3919a85eede2f86d84/src/fbank.rs#L65-L131
[stream]: https://github.com/dkaraush/tinyasr/blob/c2e03f26442ab2e4b9e14c3919a85eede2f86d84/src/model.rs#L2593-L2693
[compress]: https://github.com/dkaraush/tinyasr/blob/c2e03f26442ab2e4b9e14c3919a85eede2f86d84/src/session.rs#L627-L658
[display]: https://github.com/dkaraush/tinyasr/blob/c2e03f26442ab2e4b9e14c3919a85eede2f86d84/src/session.rs#L288-L344
[words]: https://github.com/dkaraush/tinyasr/blob/c2e03f26442ab2e4b9e14c3919a85eede2f86d84/src/text.rs#L25-L49
[loader]: https://github.com/dkaraush/tinyasr/blob/c2e03f26442ab2e4b9e14c3919a85eede2f86d84/src/model.rs#L1487-L1555
[stack]: https://github.com/dkaraush/tinyasr/blob/c2e03f26442ab2e4b9e14c3919a85eede2f86d84/src/model.rs#L963-L985
[encoder]: https://github.com/dkaraush/tinyasr/blob/c2e03f26442ab2e4b9e14c3919a85eede2f86d84/src/model.rs#L1795-L1861
[layer]: https://github.com/dkaraush/tinyasr/blob/c2e03f26442ab2e4b9e14c3919a85eede2f86d84/src/model.rs#L899-L929
[quant]: https://github.com/dkaraush/tinyasr/blob/c2e03f26442ab2e4b9e14c3919a85eede2f86d84/src/kernels.rs#L1591-L1636
[attention]: https://github.com/dkaraush/tinyasr/blob/c2e03f26442ab2e4b9e14c3919a85eede2f86d84/src/model.rs#L597-L645
[ids]: https://github.com/dkaraush/tinyasr/blob/c2e03f26442ab2e4b9e14c3919a85eede2f86d84/src/model.rs#L1710-L1749
[greedy]: https://github.com/dkaraush/tinyasr/blob/c2e03f26442ab2e4b9e14c3919a85eede2f86d84/src/model.rs#L2367-L2402
[beam]: https://github.com/dkaraush/tinyasr/blob/c2e03f26442ab2e4b9e14c3919a85eede2f86d84/src/model.rs#L2212-L2354
[build]: https://github.com/dkaraush/tinyasr/blob/c2e03f26442ab2e4b9e14c3919a85eede2f86d84/web/build.sh#L1-L10
[clock]: https://github.com/dkaraush/tinyasr/blob/c2e03f26442ab2e4b9e14c3919a85eede2f86d84/web/wasm/src/lib.rs#L22-L37
