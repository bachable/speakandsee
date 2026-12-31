# Model Explorer phase 4 · English and Vietnamese microphone recording and replay

[Scope](model-explorer.md) · [Numerical views](model-explorer-phase-3.md) · [Runtime verification](model-explorer-phase-1.md)

## Try a recording

Open **Model Explorer** and choose **Record in English** or **Record in Vietnamese**. The browser loads TinyASR before asking for the microphone. Choose **Start recording**, allow access, speak a sentence and pause. The live plots show up to six seconds of processed sound. Dots identify graph nodes that ran in the last 250 ms. The queue measures captured audio still waiting for the worker. A deferred refresh counts a 40 ms frame where a full pass was due but TinyASR’s timing rule made it wait. On slower devices TinyASR can drop the streaming path and continue using full passes.

**Stop recording** releases the microphone and opens the replay. The guide looks for a changed word in adjacent passes, then falls back to the first committed word. When there are no words, the guide ends at the speech detector. Choose **Audio input** to inspect samples or loop a range. Open the recording information in the header to check the clock count and scheduling decisions.

**Cancel** discards the session. Clear, source changes, recording again and leaving Explorer release the previous recording. The main demo retains its own language and transcript. Microphone audio and recognition results stay in memory. Only the static model, detector, runtime and sample assets need network access.

## Vietnamese traces

Choosing **Record in Vietnamese** loads the Vietnamese pack (`vi.tzf.gz`). The worker reads the vocabulary from the pack using the offset reported by TinyASR. Word comparisons preserve Vietnamese tone marks and treat equivalent Unicode spellings as the same word.

The [Zapformer probes](../scripts/trace/zapformer.patch) capture the last 16 queries of the first attention head as its window grows from 20 to 148 keys. Record 53 contains each query’s mask bounds and unscaled projection. At 128 rows and above, the WASM kernel uses INT8 dot products in groups of 16 channels for scores and 64 keys for weighted values. The inspector mirrors that switch.

The encoder view follows four stacks with 3, 4, 12 and 4 layers. It shows how pairs of 256-channel rows become 512-channel outputs after RMS normalization. The joiner scores 2,080 tokens and five frame advances. The Vietnamese pack has no end-of-turn classifier. Record 52 marks a sentence ending after 40 consecutive quiet packets. Stopping the microphone can also finalize words.

## What the engine saves

The [Explorer worker](../src/explorer/live.worker.ts) owns one instrumented TinyASR instance. The [live patch](../scripts/trace/live.patch) extends the Phase 3 probes. Mode 3 records Silero windows, streaming features, attention weights, greedy tokens, full-pass frame maps, scores, winning emissions, candidate previews and turn checks. Records 48 and 49 preserve word origins through filtering and commits. A word retained from an earlier prediction has no new winning token in the later pass. Records 50 and 51 identify streaming shutdown and deferred refreshes. The [overview reader](../src/explorer/overview.ts) keeps these values separate from the sample fixture.

The worker saves float32 packets, the raw response to each push and finish, and all calls to the imported clock, starting at session creation. The audio element plays a local 16-bit WAV copy. Model replay uses the original samples and packet boundaries. Modes 4 and 5 rerun from the start through the packet that produced the requested pass or chunk. The [runtime](../src/explorer/runtime.ts) checks the clock cursor and response at every boundary before returning detail. A mismatch or missing result reports an error. Changing the selection cancels obsolete work. **Cancel replay** stops numerical replay without discarding the recording. Cancellation can take until the current synchronous WASM call returns. Uncached details near the end of long recordings can take several seconds.

| Resource | Bound |
| --- | --- |
| Input | 60 seconds, 960,000 mono samples at 16 kHz. At the limit the microphone stops and the worker finishes the run. Each float32 copy occupies 3.84 MB. |
| Overview | Fixed PCM, mel and attention buffers. The worker rejects more than 24 MiB of cumulative binary records and response text. This counts serialized data. JavaScript objects and WASM model memory are additional. |
| Numerical detail | 8 MiB per drain and per requested result. A per-recording least recently used cache retains up to 32 MiB of binary detail. The active pane creates typed views into one result. |
| Lifecycle | One worker per microphone run. Stop flushes a short final packet. If the worklet stops responding, the worker finishes with the packets received after a one-second wait. Late permission grants release their tracks. Teardown closes the context, terminates the worker and revokes the playback URL. |

## Verification

The [runtime tests](../tests/live.test.ts) matched the stock recognizer on the English fixture’s 400 pushes and finish with 892 recorded clock calls. All 46 full passes and the public events matched the saved overview. Chunk 2 and passes 8 and 46 matched the Phase 3 binary details byte for byte. Additional tests cover silence, short final packets, forced streaming shutdown, clock and event mismatches, cancellation and cache eviction.

The Vietnamese runtime test feeds the bundled sample followed by two seconds of silence. It checks every response and clock boundary against the stock engine, then verifies attention calculations in short and full windows, encoder normalization, vocabulary size and the silence timeout.

The [browser tests](../tests/live.mjs) exercised keyboard seeking, reduced motion, theme changes, short recordings, playback, looping, numerical replay, denial, late permission, device ending, clearing and navigation. Chrome used its file-backed microphone. Firefox and WebKit used Web Audio streams fed from the same sample. These tests use synthetic sources. The demo and language tests also passed in all three browsers.

One 60-second English Chrome run stopped at exactly 960,000 samples with 3,370 clock readings. Streaming stayed active. The largest queue sampled every 100 ms was 400 ms. Chrome reported a peak page JavaScript heap of about 54 MiB and about 31 MiB at the last live reading. Those readings exclude separate worker and browser allocations. Starting a late attention replay, waiting 300 ms, cancelling it and opening the first chunk took 662 ms in total. Scheduling and memory readings vary with device and load.

The 60-second Vietnamese Chrome run also reached 960,000 samples with streaming active. The largest sampled queue was 960 ms and the peak page JavaScript heap was about 60 MiB. Cancelling a late replay and reopening the first chunk took 661 ms including a 300 ms delay before cancellation.

## Reproduce

The checked-in [live WASM](../public/explorer/live.wasm) has SHA-256 `b34dae9b81fc29826521ccb0701e6dd189b8fb30efc3ce9f26fe1c9a318b38db`. To rebuild it, follow the [Phase 1 prerequisites](model-explorer-phase-1.md#reproduce-from-the-project-root) and run `npm run trace:live`. The build verifies the unmodified engine before applying the trace patches. The following checks use the shipped binary.

```sh
npm run build
npm test
node tests/explorer.mjs
node tests/live.mjs
BROWSER=firefox node tests/live.mjs
BROWSER=webkit node tests/live.mjs
LANGUAGE=vi node tests/live.mjs
LIMIT=1 node tests/live.mjs
LANGUAGE=vi LIMIT=1 node tests/live.mjs
```
