// TinyASR's input contract. One full-context encoder frame spans one packet.
// The mel filter bank and Silero use separate clocks on the same mono samples.
export const SAMPLE_RATE_HZ = 16_000
export const PACKET_MS = 40
export const PACKET_SECONDS = PACKET_MS / 1000
export const PACKET_SAMPLES = SAMPLE_RATE_HZ * PACKET_SECONDS
export const VAD_WINDOW_SECONDS = 512 / SAMPLE_RATE_HZ
export const MEL_HOP_SAMPLES = 160
export const MEL_FRAMES_PER_SECOND = SAMPLE_RATE_HZ / MEL_HOP_SAMPLES
export const MEL_BANDS = 80
export const WINDOW_SAMPLES = 400
export const WINDOW_LEFT = (WINDOW_SAMPLES - MEL_HOP_SAMPLES) / 2
export const FFT_SIZE = 512
export const PCM_SCALE = 2 ** 15
export const BEAM_WIDTH = 4

// Integer sample counts exclude the model's flush padding, even when converting
// the duration to seconds and back would round up to another frame.
export const lastMelFrame = (samples: number) => Math.floor((samples - 1) / MEL_HOP_SAMPLES)
