# Model Explorer phase 3 · Numerical replay

[Scope](model-explorer.md) · [English replay](model-explorer-phase-2.md) · [Runtime verification](model-explorer-phase-1.md)

The English walkthrough uses the same 16 seconds of PCM and 892 clock readings as Phase 2. The instrumented run matched the shipped recognizer byte for byte on all 400 packet responses and finish. The main demo still runs the original WebAssembly binary.

## Try three calculations

1. **Attention.** Seek to 0.48 s and select query 8 in chunk 2. Head 0 of the first streaming layer has 112 masked history slots. Key 134 receives the largest weight, 0.07819126. Open the projection to reproduce query channel 0, −0.02328631. Select key 0 to see how the mask overrides its score. The numerical table covers all 144 keys. Use the sliders or click a cell.
2. **Beam search.** In pass 8, select Stockholm. The first piece, ▁St, has a merge at index 418. Branches #938 and #954 arrive at frame 56 with equal token histories. Their scores of −3.330155 and −1.560592 combine to −1.40324. Select a branch ID to inspect its parent and siblings. Now choose the piece h. The winning path used the third choice from that parent at frame 60. A locally higher blank score did not win the sequence.
3. **End of turn.** Select the check at 3.24 s. The last projection yields a logit of 2.295762 and the sigmoid yields 0.9085263. The public event rounds that to 0.909. Silence continued until the commit at 3.48 s. Compare the low score at 7.04 s, the recheck at 7.28 s and speech resuming at 7.36 s. The state machine evaluates quiet in 40 ms packets, independently of Silero’s 32 ms windows.

Use **Transcript** to pin either comparison pass, hear the intervening audio or jump to the commit. The token comparison uses the same word and piece indices within a sentence. Insertions can change the text at those positions. The compared scores belong to different runs of the search and are not confidence estimates.

## What was recorded

The [Explorer-only patch](../scripts/trace/numerics.patch) runs after the earlier two patches. The exporter uses an 8 MiB buffer per drain with overflow detection. It runs offline and ships only the replay data. The [viewer calculations](../src/explorer/numerics.ts) use unrounded operands. Standard math uses JavaScript doubles. The [SIMD replay](../src/explorer/kernels.ts) also reproduces TinyASR’s float32 exponential approximation and reduction order for the 144-key softmax. It matched every stored weight exactly. Rounded numbers shown in the pane can differ in the last digits.

| Records | Contents and limits |
| --- | --- |
| 1, 22–24 | Silero probability, state and thresholds. Povey window, all 80 mel filters, streaming means and power spectra. Direct Fourier sums use mirrored start samples and zero padding at finish. |
| 21, 25–29 | First streaming layer, head 0. All 16 query rows, 32 projected channels, shifted INT4 weights, INT8 activations and scales, keys, relative positions, masks, scores, weights and all 12 first self-attention value channels. The viewer reconstructs packed bytes from the two shifted codes. |
| 30–34 | Full-context channel 0 through the convolutional front end, all 15 layers and six stack outputs, plus the two final downsampling weights. Convolution samples use frequency bin 0. The output preview retains the first 64 of 512 channels at each winning emission. |
| 35, 38–39 | Active vocabulary mapping, first eight projected audio, decoder and joint channels, all 1,056 token logits and five duration logits for each greedy step and each winning nonblank beam parent. Other branches retain their selected pair scores. |
| 36–37, 40–41 | All 80,856 expansions retained by the local top-four operation, 28,869 merges, 4,479 pruning steps and the final candidate lists. Expansion IDs start at 1 per pass. ID 0 is the root. A merge updates the first representative’s accumulated score while preserving its token times. Parent links recover both input histories. |
| 42–47 | Eight turn checks. Greedy context IDs, attention scores and exponentials, pooled channel 0, last and decoder channel 0, final classifier inputs, weights, logit, probability, quiet duration and subsequent pause action. Each recheck is linked to the earlier check in that pause. |

The full recording includes 52 streaming chunks with two flush chunks beyond the audible timeline. The timeline selects the first 50. The 46 full-context passes include passes with no displayed words. The viewer keeps the streaming and full-context selections separate. A token emitted in synthetic padding has no original audio frame.

## Files and verification

The base replay loads the WAV, JSON, mel and attention files. Detailed records are split into 98 gzip-compressed binary files under `public/explorer/details`, totaling about 11.2 MiB. Serve each `.bin` as a binary file with its gzip payload intact. The browser requests one chunk or pass at a time, cancels obsolete loads and checks the decompressed byte count and SHA-256 against the JSON manifest. It retains four decoded files, each limited to 1 MiB of float data. The largest is 591,388 bytes. A failed request displays a retry control. Use localhost or HTTPS for the browser digest API.

With the [Phase 1 prerequisites](model-explorer-phase-1.md#reproduce-from-the-project-root), run `npm run trace:explorer` to regenerate the fixture and repeat the parity check. The checked-in files suffice for the following checks.

```sh
npm test
npm run build
node tests/explorer.mjs
```

[The numerical tests](../tests/numerics.test.ts) verify the stored hashes, projection dot products, masks, softmax, weighted values, greedy and beam scores, history equality, pruning, winning paths and turn decisions. [The Chrome test](../tests/explorer.mjs) covers interactive selections, comparison, retry, cancellation, navigation and demo isolation. See [Phase 4](model-explorer-phase-4.md) for live recording.
