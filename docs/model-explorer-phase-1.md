# Model Explorer phase 1 · TinyASR instrumentation

[Scope and storyboard](model-explorer.md) · [Source investigation](model-explorer-investigation.md) · [Machine-readable results](model-explorer-phase-1.json)

**Outcome.** The rebuilt baseline is byte-identical to the shipped runtime. With a recorded clock, all configurations produced identical public recognition events. Live capture added a median 0.40% in paired trials. A complete detail replay still took about 6.84 seconds for 16 seconds of audio. The cost of rerunning inference matters more for interaction design than the cost of copying these particular values.

## Results

Measured on one Apple M4 Pro running macOS 27.3, headless Chrome 159.0.8154.113 and Node 25.8.1. Results apply to the bundled English sample and this single-threaded SIMD build.

### Recognition parity

- **English sample.** All 401 responses (400 pushes and finish), 52 events, 39 committed words and 892 clock calls matched in the rebuilt engine and traced engine with recording off, live and detailed. All 32 timed runs also passed. The two recording modes produced identical live summary values, including 500 VAD observations, 52 streaming chunks, 46 full-context passes and 726 output token records across those passes.
- **Short final packet.** A second fixture used the first 32,000 samples, 24,640 zeros and the first 8,157 samples again. Its 101 full packets and 157-sample tail produced 14 events with 226 clock calls. All four configurations matched the reference through finish.
- **Buffer behavior.** The [Node test](../scripts/trace/buffer.test.mjs) deliberately withholds drains until overflow, verifies the error flag, resets to disabled mode and requests a nonexistent chunk. No detail values are manufactured for the missing chunk.

### Controlled performance

| Configuration | Median time | Median paired change | Paired range | Trace bytes per run |
| --- | ---: | ---: | ---: | ---: |
| Rebuilt baseline | 6,849.3 ms | Baseline | — | 0 |
| Instrumented, off | 6,795.4 ms | −0.74% | −2.06% to +1.46% | 0 |
| Live summary | 6,825.1 ms | +0.40% | −1.11% to +2.30% | 588,820 |
| Summary and selected details | 6,842.0 ms | −0.49% | −1.10% to +3.16% | 631,960 |

The ranges span zero. Treat negative estimates as run-to-run variation. Compared within the instrumented binary against recording off, the median paired change was +0.86% for live and +0.34% for detail. The largest single drain was 34,896 bytes. End-of-run WASM linear memory was 89.875 MiB in each configuration. That figure excludes JavaScript copies, PCM retention and browser overhead. The 43,140 extra bytes in detail mode cover a handful of probes, so these results cannot be extrapolated to all layers or all frames.

### Real-clock scheduling

The first pair produced the same 39 committed words and timestamps as the controlled run. Both reported 50 recognition events, compared with 52 for the controlled reference. Both had 51 calls longer than a 40 ms packet. The longest call took 323.4 ms on stock and 328.4 ms with tracing. Maximum start delay was 284.4 ms and 615.9 ms respectively. The worker can fall behind despite average throughput above twice real time.

I repeated the comparison in [four additional pairs](model-explorer-phase-1-pace.json), alternating which engine ran first. These times measure the worst delay in starting a scheduled packet in each 16-second run.

| Pair | First engine | Stock delay | Live trace delay | Packet responses that differed |
| --- | --- | ---: | ---: | ---: |
| 1 | Stock | 573.8 ms | 571.9 ms | 3 |
| 2 | Live trace | 576.2 ms | 580.3 ms | 7 |
| 3 | Stock | 303.0 ms | 585.9 ms | 7 |
| 4 | Live trace | 292.4 ms | 311.6 ms | 5 |

The large delay gap occurred again in one of four pairs. Both binaries occasionally fell more than half a second behind. All traced runs completed 52 streaming chunks but varied between 45 and 46 full-context passes. Two of four stock runs and two of four traced runs differed from the unpaced baseline in the combined record of committed text and timestamps. The paired test did not preserve those differences individually. The results show a scheduling risk for live animation and do not establish a fixed cost per packet.

### Separating clock effects from numerical changes

In [two further pairs](model-explorer-phase-1-cross.json), I saved each run's text and timestamp differences and immediately replayed its clock readings through the opposite binary. All four live-clock runs produced the same 39-word text. One stock run and one traced run shifted the same ten word records, beginning at “cinnamon”. The largest change was 160 ms in the end time of “for” (13.84 s to 13.68 s). Stock showed a peak delay of 617.6 ms in one run, so delays of this magnitude can occur with tracing disabled.

**All 1,604 replay responses matched exactly**, including the shifted timestamps, partial results and empty packets. This isolates a reproducible scheduling effect in these examples. Saving only audio would lose information needed to reconstruct the original prediction history.

## Numerical checks

Probes use zero-based indices. The second streaming chunk provides a partly populated attention cache, so the same test covers valid history, masked history and new keys. The token and search probes are independent examples.

| Operation | Independent check | Maximum absolute error | Limit |
| --- | --- | ---: | ---: |
| Log-mel frame 48, band 40 | Sum filter weights × power and take the natural logarithm | 1.44 × 10⁻⁷ | 10⁻⁶ |
| Same cell from PCM | Recompute the 400-sample window, direct DFT for the contributing bins and log energy with captured filter weights | 1.66 × 10⁻⁸ | 10⁻⁵ |
| First attention projection, query 8, channel 0 | Requantize all 192 inputs, check codes and scales, sum three integer dot products with their scales and bias | 4.84 × 10⁻⁹ | 10⁻⁶ |
| Attention before softmax | Recompute content and relative position scores, apply the 112-slot mask | 3.17 × 10⁻⁷ | 10⁻⁵ |
| Attention after softmax | Compare all 144 entries against double-precision softmax | 2.89 × 10⁻⁶ | 10⁻⁵ |
| Greedy token | Independently select the highest token and duration, recompute token log probability | 4.88 × 10⁻⁷ | 10⁻⁵ |
| Beam expansion | Rank all 5,279 legal token-duration pairs and compare the four retained scores | 8.24 × 10⁻⁶ | 10⁻⁴ |
| Beam merge | Verify the two histories both contain token 282 and recompute log addition | 3.47 × 10⁻⁶ | 10⁻⁴ |

The selected projection produced −0.0232863072, exactly the first component of the traced query. The attention distribution peaked at key 134 with weight 0.07819126. The first nonblank streaming decision emitted token 60 at frame 12 and advanced four frames. The sampled beam expansion at frame 9 kept token-duration pairs (6, 4), (6, 3), (0, 4) and (6, 2), in that order. The pruning check independently sorted six scores and confirmed that the top four survived.

**Why the probabilities differ slightly from textbook math.** The first attention test used an absolute tolerance of 10⁻⁶ against standard softmax and failed. TinyASR [approximates exponentials in WebAssembly](https://github.com/dkaraush/tinyasr/blob/c2e03f26442ab2e4b9e14c3919a85eede2f86d84/src/kernels.rs#L3409-L3419) and accumulates the denominator in SIMD lanes. A separate float32 implementation of that polynomial and reduction order reproduced all 144 weights exactly. Masked weights can be tiny positive numbers because the exponential is clamped. The verifier retains the mathematical comparison with a 10⁻⁵ limit and the exact implementation check. It also checks the row sum within 10⁻⁶. Display the captured weights and identify any idealized calculation separately.

The float32 scores for the greedy emission, four retained expansions and sampled merge matched the implementation-aware calculation exactly in this run. The corresponding automated absolute limits are 2 × 10⁻⁶, 3 × 10⁻⁶ and 10⁻⁶. Token IDs, duration choices, ranks and quantized activation codes require exact matches.

## Implications for the Explorer

Keep the live path limited to the summary. Preserve packet boundaries and clock readings, then verify the event sequence before attaching replayed details to a prediction. Reuse a computed slice when scrubbing nearby frames. For new selections, stop replay once the target pass is complete and allow cancellation. A fresh full replay for every pointer movement would be too slow. The current benchmark times complete runs only.

Remaining work includes tracing arbitrary layer and token selections, testing longer recordings and microphone capture, measuring memory under repeated seeks, and validating other browsers. No UI has been added.

## Build and isolation

The [build script](../scripts/trace/build.sh) fetches the pinned [TinyASR source](https://github.com/dkaraush/tinyasr/tree/c2e03f26442ab2e4b9e14c3919a85eede2f86d84), checks out only the files needed for the build, compiles the original, compares it byte for byte with the shipped module, then applies the [instrumentation patch](../scripts/trace/tinyasr.patch) and [trace module](../scripts/trace/trace.rs). Both builds use the upstream single-threaded release profile, SIMD128 and path trimming. The output directory is ignored by Git and sits outside the public asset tree. No change to dictation, the production runtime, the asset cache or the UI is needed.

| File | Bytes | SHA-256 |
| --- | ---: | --- |
| Shipped and rebuilt | 885,977 | `feaf674f85b66ff80243397f3c10f103d5eef92ffae277490601ea45af2eb0e7` |
| Traced | 893,774 | `52ad80085c52d5b3b51b28a5a205a9a41c37faa7909fdb8efd7b3bb4680e470f` |

The traced binary adds 7,797 bytes (0.88% uncompressed). The initial stable Rust 1.101.0 build produced a different binary. The shipped module's producer section identified Rust 1.102.0-nightly, commit `995a63205`. The nightly distribution dated 2026-12-15 reproduced it exactly on this machine. The script stops on a baseline mismatch. The [upstream Apache 2.0 license](../public/TinyASR-LICENSE.txt) also accompanies the generated files.

### Reproduce from the project root

Use the project's Node dependencies, installed Google Chrome, Git, Bash, rustup and shasum. The Rust build needs no third-party crates. The first run downloads the compiler, upstream source and any missing demo assets. The pinned toolchain applies only to the build script.

```sh
npm ci
rustup toolchain install nightly-2026-12-15 --profile minimal --target wasm32-unknown-unknown --no-self-update
npm run trace:build
npm run trace:check
npm run trace:benchmark
npm run trace:pace
npm run trace:cross
```

- `trace:build` writes `.tinyasr/rebuilt.wasm` and `.tinyasr/traced.wasm`.
- `trace:check` tests buffer behavior and runs the two fixtures with numerical validation. Its reports use the `quick` prefix.
- `trace:benchmark` repeats the fixture checks and adds eight timed rounds and two paced runs. It writes the captured slices, clock readings and raw measurements to `.tinyasr/benchmark.json`. The [verifier](../scripts/trace/verify.mjs) produces `.tinyasr/benchmark-summary.json`. Run `node scripts/trace/verify.mjs` to recheck a saved run without retiming it. The checked-in results are a snapshot. Running the benchmark leaves the docs unchanged.
- `trace:pace` runs four additional pairs of [paced trials](../scripts/trace/pace.js) with alternating order and saves per-run data to `.tinyasr/pace.json`. Its `differentPackets` count compares stock and live responses directly. In the first benchmark pair, `changes` counts differences from the initial unpaced stock reference.
- `trace:cross` collects two more pairs and tests each captured clock sequence in the opposite engine. It records text separately from timing changes and writes `.tinyasr/cross.json`.

## Measurement design

The [Playwright harness](../scripts/trace/benchmark.mjs) serves an allowlist of local assets over loopback. A [dedicated browser worker](../scripts/trace/worker.js) reads the fixed 16 kHz mono WAV directly, uses the English language block and Silero detector, and sends 640 samples per push with beam 4 and low-CPU mode off. It bypasses device resampling and rendering. The fixed WAV header offset is guarded by its SHA-256. No microphone permission or external audio service is involved.

**Parity.** Each fixture begins with a real-clock run of the shipped module. The worker replays its exact sequence of imported clock values in the other runs. A missing or extra reading fails the test. Every returned event string, including empty arrays and the finish response, must match at the same packet boundary. This covers the public precision of text, timestamps and end-of-turn probabilities. Additional checks compare the full summary arrays from the live and detail warmups. The stock binary cannot expose internal tensors for direct comparison.

**Controlled timings.** After one warmup per configuration, rotate the four configurations through all four timing positions twice. Each processes the same 16 seconds as fast as possible with the same clock sequence. Measure elapsed browser time from the first packet through finish, including audio copies, recognition, event string decoding, trace draining and copying into worker-owned arrays. Exclude loading, session construction, later record parsing, validation, messaging to a UI and rendering. Each percentage is the median of eight within-round differences relative to that round's rebuilt baseline. It can differ from the ratio of the two published medians.

**Paced timings.** Schedule each successive packet 40 ms apart, with the original clock import enabled. Measure the longest call and the maximum delay in starting a scheduled packet. Run stock once and live tracing once. A slow call can delay several packets. These runs test scheduling separately because TinyASR adapts its refresh cadence to compute time. One pair cannot establish a typical latency difference.

## Trace interface

The experimental interface assumes a single active English session per single-threaded module. Call `tinyasr_trace_reset(mode, chunk)` before starting. Mode 0 disables recording, mode 1 captures the live summary, and mode 2 adds selected calculations. The zero-based chunk selects the first layer probes and the associated mel row. Decoder probes capture the first qualifying decisions anywhere in that session. They need not correspond to that chunk or the same word.

After every push and finish, read `tinyasr_trace_len()` in float32 elements. A result of −1 invalidates the batch because the buffer overflowed. Otherwise copy that many elements at the byte address returned by `tinyasr_trace_ptr()` from the current memory buffer and call `tinyasr_trace_clear()`. Copy before further inference or memory growth. A batch contains at most 65,536 elements (256 KiB). Each record starts with a numeric tag and payload length followed by that many float32 values. Integers used here fit in float32 for the test fixtures.

| Tags | Data captured |
| --- | --- |
| 1–3 | Silero probability and speech state, first feature index and consecutive 80-band rows, streaming chunk index |
| 4–5 | Full-context pass position in samples, final-pass flag and original 40 ms frame map, followed by selected output tokens with compressed frame, ID and log probability |
| 10 | Streaming feature frame, mel band, first spectrum bin, output, 256 power values and the band's filter weights |
| 11 | Bias, output, float input, shifted INT4 codes, three weight scales, INT8 activations and three activation scales |
| 12–13 | Query, cached and new keys, position query and vectors, mask, scores before softmax and weights after it |
| 14–15 | First nonblank greedy decision and first beam expansion led by a nonblank. Each includes active vocabulary mapping, token logits and duration logits. Beam data includes parent score and retained pairs. |
| 16–17 | First merge with a nonempty token history and the first pruning step with more candidates than the beam width |

The compact live records include features generated during finish padding. A future timeline must identify the original input length and label synthetic context. The patch samples representative operations. It does not collect every layer, associate all tokens with display edits or reconstruct the complete search graph.
