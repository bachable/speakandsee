# TinyASR live dictation

A desktop English speech recognition showcase in React and TypeScript. It uses the [TinyASR WebAssembly engine](https://github.com/dkaraush/tinyasr) with the [TelegramMessenger/TinyASR](https://huggingface.co/TelegramMessenger/TinyASR) English pack and Silero voice activity detection.

## Run locally

Use Node.js 22.18+ and curl. From this directory run

```sh
npm ci
npm run dev
```

Open the localhost URL printed by Vite. Choose **Start dictation** for live input or **Play sample** for a 16-second example generated with OpenAI Sound. Open **Model inspector** during or after either session. Copy or download any transcript you want to keep before starting another session.

## How it works

The page loads around 36 MB of engine and model files from its own origin. Cache Storage retains those files where available. AudioWorklet mixes down to mono and resamples the device input into 40 ms frames at 16 kHz. A dedicated worker runs the single-threaded SIMD build and uses a beam width of 4 for full-context passes. The live ribbon responds to input energy. Its shape is decorative.

No audio or transcript is sent to a server. The page keeps results in memory and stores theme preference locally. Microphone dictation can continue offline after initialization. Reloading the site or starting sample playback can require a network connection.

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

Publish the contents of dist at the root of an HTTPS static site. The host must accept a 33,400,935-byte English pack in a single file. Keep the engine directory available with its original filenames. There is no backend or API key. Both dev and build fetch missing artifacts using pinned upstream revisions and verify hashes in scripts/assets.mjs. Update the worker cache name when replacing model files.

## Tests

```sh
npm test
# In another terminal while the dev server runs on port 5173
node tests/demo.mjs
MIC_MS=56300 node tests/demo.mjs mic
node tests/controls.mjs
npx playwright install firefox webkit
BROWSER=firefox node tests/demo.mjs
BROWSER=webkit node tests/demo.mjs
```

The Chrome tests use installed Google Chrome and synthetic microphone input. Set APP_URL to test another origin, with a trailing slash. Screenshots go to test-results.

## Credits

The worker adapts the upstream [web demo](https://github.com/dkaraush/tinyasr/tree/c2e03f26442ab2e4b9e14c3919a85eede2f86d84/web) for a single English session. The TinyASR runtime and model use Apache 2.0. Silero VAD uses MIT. Licenses for the runtime, models, fonts and other bundled libraries are included in public.
