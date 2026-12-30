// Average over each 16 kHz sample interval, including fractional input frames.
// Carry the partial interval and the 40 ms packet across render quanta.
class Capture extends AudioWorkletProcessor {
  constructor() {
    super()
    this.ratio = sampleRate / 16000
    this.remaining = this.ratio
    this.sum = 0
    this.index = 0
    this.packet = new Float32Array(640)
    this.closed = false
    this.port.onmessage = () => {
      this.closed = true
      if (this.index) this.port.postMessage(this.packet.slice(0, this.index))
      this.port.postMessage('end')
    }
  }
  process(inputs) {
    if (this.closed) return false
    const input = inputs[0][0]
    if (!input) return true
    for (let i = 0; i < input.length; i++) {
      let left = 1
      while (left > 0) {
        const take = Math.min(left, this.remaining)
        this.sum += input[i] * take
        this.remaining -= take
        left -= take
        if (this.remaining < 1e-8) {
          this.packet[this.index++] = this.sum / this.ratio
          this.sum = 0
          this.remaining = this.ratio
          if (this.index === 640) {
            this.port.postMessage(this.packet, [this.packet.buffer])
            this.packet = new Float32Array(640)
            this.index = 0
          }
        }
      }
    }
    return true
  }
}
registerProcessor('capture', Capture)
