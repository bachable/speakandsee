# Speak and See (SnS)

A desktop speech recognition showcase for English, Swedish, Vietnamese and French, built with React and TypeScript. It uses the [TinyASR WebAssembly engine](https://github.com/dkaraush/tinyasr) with the [TelegramMessenger/TinyASR](https://huggingface.co/TelegramMessenger/TinyASR) language packs and Silero voice activity detection.

![Model Explorer showing the computation graph, attention weights, and audio timeline for “Stockholm”](docs/images/model-explorer.png)

## Run locally

Use Node.js 22.18+ and curl. From this directory run

```sh
npm ci
npm run dev
```

Open the localhost URL printed by Vite. Use the language selector beside **Transcript** before starting. English is the default on first visit. Choose **Start dictation** for live input or **Play sample** to transcribe a recording in that language. Open **Model inspector** during or after either session.

Stop the session before changing languages. Switching keeps the latest transcript and inspector history for each language in the current tab. Starting again replaces the selected language’s results. Reloading clears all transcripts.

## Model Explorer

Choose **Model Explorer** in the header or visit `/#/explorer` to replay the bundled English sample. The walkthrough starts with “Stockham” changing to “Stockholm” after another 320 ms of audio. Click a node to inspect it, choose a pass, or select a word and a token to follow its path. Toggle **Walkthrough** to explore independently and resume the same step.

For your own speech, choose **Record in English** or **Record in Vietnamese**, then **Start recording** and allow microphone access. Watch the waveform, speech detector, spectrogram, graph and provisional words as you speak. **Stop recording** opens replay. Recording stops automatically at 60 seconds. **Cancel** discards the run. The recording stays in this tab until you clear it, change sources, record again or leave Explorer.

The timeline shares one time scale for the waveform, speech detector, log-mel features and committed words. Click or drag across the plots to seek. With the timeline focused, use Left and Right for 40 ms steps, Shift for 320 ms, and Home or End to jump. Choose **Final words** to jump to any committed word. Use the repeat button to loop the selected word. Under **Audio input**, open **Loop a range** to set two boundaries from the playhead.

Choose **Expand details** on desktop to give calculations more room. Click an attention cell to inspect the query projection, softmax and weighted values. Under **Beam search**, select a token to see its competing choices, then follow branch IDs through merges and pruning. **End of turn** shows pause scores for English and 1.6-second silence timeouts for Vietnamese. Pin a pass under **Transcript** to compare it with another prediction.

Opening Explorer stops any active demo input. Returning keeps the selected language and transcripts in this tab. The [sample](docs/model-explorer-phase-3.md) needs no model download or microphone permission. [Microphone replay](docs/model-explorer-phase-4.md) runs the selected model locally using the recording’s original clock readings. Late passes can take several seconds to recompute. Choose **Cancel replay** or move to another pass to cancel an outstanding calculation.

## Word timing

Open **Model inspector** to see a single scrollable track with a time ruler, word labels and the audio level measured every 10 ms. The bar under each word marks its estimated duration. Short labels can extend into pauses for readability. Dashed outlines indicate predictions that may change.

Select a word or drag across the ruler to inspect its start, end and duration. Use the zoom slider to separate short words. With the timeline focused, the arrow keys move one word at a time and Home and End go to the first and last word. While recording, scrolling back or selecting a word pauses automatic scrolling. Select **Live** to resume following the newest audio.

## How it works

The browser fetches the selected language pack (32–38 MB) and the shared runtime and voice detector (2.8 MB) from the same origin. It loads a single pack into a worker at a time and caches files locally where supported. The first dev or production build downloads all four packs to the host machine (about 144 MB including shared assets). The model filenames, sizes, checksums and sample paths are in [languages.json](src/languages.json).

AudioWorklet mixes down to mono and resamples the device input into 40 ms frames at 16 kHz. A dedicated worker runs the single-threaded SIMD build and uses a beam width of 4 for full-context passes. The live ribbon responds to input energy. Its shape is decorative.

No audio or transcript is sent to a server. The page keeps results in memory and stores the theme and last successfully loaded language locally. Microphone dictation can continue offline after initialization. Reloading the site or starting sample playback can require a network connection.

- **First text** measures how much audio the recognizer consumed before emitting text. It includes leading silence.
- **Compute time** totals the duration of recognition calls. Real-time speed divides consumed audio duration by that time. Neither is end-to-end microphone latency.
- **Predictions** counts changes to provisional text. Blue words can still change.
- **Revisions** counts events that edit previously displayed text, including punctuation. The history shows the changed span, with ∅ for an insertion or deletion. A revision may improve or worsen recognition. The count is separate from accuracy.
- **Pause** shows the model’s end-of-turn probability. Word timing uses the recognizer’s start and end estimates. The log retains the most recent 200 events.

## Build and host

```sh
npm run build
npm run preview
```

Publish the contents of dist at the root of an HTTPS static site. The host must accept the largest pack (38,278,216 bytes) in a single file. Keep the engine directory available with its original filenames. There is no backend or API key. Both dev and build fetch missing artifacts using pinned upstream revisions and verify hashes in scripts/assets.mjs. Update the worker cache name when replacing model files.

## Tests

```sh
npm run build
npm test
node tests/explorer.mjs
node tests/recovery.mjs
node tests/live.mjs
BROWSER=firefox node tests/live.mjs
BROWSER=webkit node tests/live.mjs
LANGUAGE=vi node tests/live.mjs
LIMIT=1 node tests/live.mjs
# In another terminal while the dev server runs on port 5173
node tests/demo.mjs
MIC_MS=56300 node tests/demo.mjs mic
node tests/controls.mjs
npx playwright install firefox webkit
BROWSER=firefox node tests/demo.mjs
BROWSER=webkit node tests/demo.mjs

# Language tests start a temporary preview server for the built app
npm run build
node tests/languages.mjs
BROWSER=firefox node tests/languages.mjs
BROWSER=webkit node tests/languages.mjs
```

The Chrome tests use installed Google Chrome and synthetic microphone input. Set APP_URL to test another origin, with a trailing slash. Screenshots go to test-results.

## Experimental model tracing

The [audio constants](src/model.ts) define packet and frame sizes. The [shared WASM bindings](src/tinyasr.ts) own a single active session per worker. For changes to the probes, update the [trace tags and layouts](src/explorer/traceFormat.ts), [model dimensions](src/explorer/models.ts) and [detail decoders](src/explorer/slices.ts) together. The saved English walkthrough and live replay share the detail format.

The [Model Explorer phase 1 report](docs/model-explorer-phase-1.md) covers the separate instrumented WebAssembly build, parity checks and browser benchmarks. The normal demo runs the original TinyASR binary. The Explorer microphone uses a separate checked-in binary. Rust is only needed to rebuild it with `npm run trace:live` or to reproduce the instrumentation experiments.

## Credits

The worker adapts the upstream [web demo](https://github.com/dkaraush/tinyasr/tree/c2e03f26442ab2e4b9e14c3919a85eede2f86d84/web) for one active language at a time. The TinyASR runtime and model use Apache 2.0. Silero VAD uses MIT. Licenses for the runtime, models, fonts and other bundled libraries are included in public.

The English sample was generated with OpenAI Sound. Swedish, Vietnamese and French samples are adapted from [Google FLEURS](https://huggingface.co/datasets/google/fleurs) under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). See [sample credits](public/sample-credits.txt) for recording identifiers, processing and attribution.
