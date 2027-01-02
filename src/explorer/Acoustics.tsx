import {
  MEL_BANDS,
  MEL_FRAMES_PER_SECOND,
  FFT_SIZE,
  SAMPLE_RATE_HZ,
  WINDOW_SAMPLES,
  PCM_SCALE,
} from '../model'
import { QUERY_ROWS, HISTORY_ROWS, QUANT_GROUP, models } from './models'
import type { ChunkSlice, PassSlice } from './slices'
import { useState } from 'react'
import { simdSoftmax } from './kernels'
import { Preview } from './Graph'
import { Range, Readout, Table, Inspect, fmt } from './Instruments'
import { attention, fourier, projection, spectrum, sum } from './numerics'
import { attentionLayout, clamp, seconds, type Selection } from './trace'

type Props = { s: Selection; slice: ChunkSlice }

export function Feature({ s, slice, band }: { band: number } & Props) {
  const [index, pick] = useState(200)
  const [bin, choose] = useState(0)
  const { first, mean, weights, windowed, power, energy, log } = spectrum(
    s.trace,
    slice,
    s.feature,
    band,
  )
  const j = clamp(bin, weights.length - 1),
    k = first + j
  const sample = windowed[index]
  const f = fourier(windowed, k)
  return (
    <details>
      <summary>Feature calculation</summary>
      <p>
        The window spans samples {windowed[0].at} to {windowed[WINDOW_SAMPLES - 1].at}. Adjacent
        windows share 240 samples.
      </p>
      <Range label="Window sample" value={index} max={WINDOW_SAMPLES - 1} set={pick} />
      <Readout
        rows={[
          [
            'Source',
            sample.at < 0
              ? 'Mirrored → ' + sample.index
              : sample.at >= s.trace.pcm.length
                ? 'Zero padding'
                : 'PCM ' + sample.index,
          ],
          [s.trace.mic ? 'Float32 PCM' : 'PCM ÷ 32768', fmt(sample.pcm / PCM_SCALE)],
          ['Captured mean', fmt(mean)],
          ['Subtract mean', fmt(sample.centered)],
          ['Pre-emphasis', fmt(sample.emphasized)],
          ['Povey taper', fmt(sample.taper)],
          ['Windowed sample', fmt(sample.value)],
        ]}
      />
      <p>
        Recomputed from PCM. Subtract 0.97 × the previous centered sample, repeating sample 0 at the
        start. Multiply by the captured taper and append 112 zeros.
      </p>
      <Range label="Filter tap" value={j} set={choose} max={weights.length - 1} />
      <b>
        Fourier bin {k} · {(k * SAMPLE_RATE_HZ) / FFT_SIZE} Hz
      </b>
      <p>Sum windowed samples × exp(−2πi × {k} × sample index / 512).</p>
      <Readout
        rows={[
          ['Real part', fmt(f.re)],
          ['Imaginary part', fmt(f.im)],
          ['Real² + imaginary²', fmt(f.power)],
          ['Captured FFT power', fmt(power[k])],
        ]}
      />
      <Table
        labels={['Bin', 'Filter', 'Power', 'Product']}
        active={j}
        rows={weights.map((w, i) => [
          first + i,
          fmt(w),
          fmt(power[first + i]),
          fmt(w * power[first + i]),
        ])}
      />
      <Readout
        rows={[
          ['Sum of products', fmt(energy)],
          ['ln(max(sum, 2⁻²³))', fmt(log)],
          ['Captured log energy', fmt(s.trace.mel[s.feature * MEL_BANDS + band])],
        ]}
      />
    </details>
  )
}

function Projection({ s, slice, query }: { query: number } & Props) {
  const [channel, setChannel] = useState(0),
    [i, set] = useState(0)
  const zap = !!slice.zapQueries
  const p = projection(s.trace, slice, query, channel)
  const g = Math.floor(i / QUANT_GROUP),
    group = p.groups[g],
    code = p.shifted[i] / 16
  const max = Math.max(
    ...p.x.subarray(g * QUANT_GROUP, g * QUANT_GROUP + QUANT_GROUP).map(Math.abs),
  )
  const low = i & ~8,
    packed = ((p.shifted[low] / 16) & 15) | (p.shifted[low + 8] & 240)
  return (
    <details>
      <summary>Quantized query projection</summary>
      <p>
        {zap
          ? 'RMS-normalized input, 256 channels. The 400 × 256 projection produces 48 query channels for head 0. TinyASR divides each query by √48 before scoring.'
          : 'Input 16 × 192, weights 272 × 192. Inspect the first head’s 32 query channels.'}
      </p>
      <Range
        label="Output channel"
        value={channel}
        max={s.trace.projection.length - 1}
        set={setChannel}
      />
      <Range label="Input channel" value={i} max={p.x.length - 1} set={set} />
      <Readout
        rows={[
          ['Float input', fmt(p.x[i])],
          ['Group ' + g + ' max |x|', fmt(max)],
          ['INT8 scale · max / 127', fmt(group.sx)],
          ['INT8 · round(x / scale)', p.codes[i]],
          ['Packed byte · derived', '0x' + packed.toString(16).padStart(2, '0')],
          [(i & 8 ? 'High' : 'Low') + ' INT4 nibble', code],
          ['Shifted code ×16', p.shifted[i]],
          ['INT8 × shifted code', p.codes[i] * p.shifted[i]],
          ['Logical weight scale', fmt(group.sw * 16)],
          ['Kernel weight scale', fmt(group.sw)],
        ]}
      />
      <p>
        Each integer dot product sums 64 pairs. Multiply each sum by both kernel scales, then add
        the bias.
      </p>
      <Table
        labels={['Group', 'Dot', 'Input scale', 'Weight scale', 'Partial']}
        active={g}
        rows={p.groups.map(({ acc, sw, sx, partial }, j) => [
          j,
          acc,
          fmt(sx),
          fmt(sw),
          fmt(partial),
        ])}
      />
      <Readout
        rows={[
          ['Bias', fmt(p.bias)],
          ['Recomputed sum + bias', fmt(p.value)],
          ['Captured Q[' + channel + ']', fmt(p.out)],
        ]}
      />
    </details>
  )
}

export function Attention({ s }: { s: Selection }) {
  const [query, setQuery] = useState(8),
    [slot, setSlot] = useState<number>()
  const { keys, offset: base } = attentionLayout(s.trace, s.chunkIndex)
  const offset = base + query * keys
  const weights = s.trace.attention.subarray(offset, offset + keys)
  const peak = weights.indexOf(Math.max(...weights)),
    key = Math.min(slot ?? peak, keys - 1)
  const absolute = s.chunkIndex * QUERY_ROWS + key - HISTORY_ROWS
  return (
    <>
      <div
        className="large-preview matrix mint"
        onClick={(e) => {
          const rect = e.currentTarget.getBoundingClientRect()
          setQuery(
            clamp(Math.floor((QUERY_ROWS * (e.clientY - rect.top)) / rect.height), QUERY_ROWS - 1),
          )
          setSlot(clamp(Math.floor((keys * (e.clientX - rect.left)) / rect.width), keys - 1))
        }}
      >
        <Preview id="attention" s={s} />
        <i style={{ top: (query / QUERY_ROWS) * 100 + '%' }} />
        <i style={{ left: (key / keys) * 100 + '%', width: 100 / keys + '%' }} />
      </div>
      <b>Chunk {s.chunkIndex + 1} · layer 1 · head 0</b>
      <Range label="Query" value={query} max={QUERY_ROWS - 1} set={setQuery} />
      <Range label="Key" value={key} max={keys - 1} set={setSlot} />
      <div className="trace-result">
        <span>
          {s.trace.language === 'vi'
            ? 'Window row ' + key + ' of ' + keys + ' (zero-based)'
            : absolute < 0
              ? 'Masked history'
              : (key < HISTORY_ROWS ? 'Cached' : 'New') +
                ' · ' +
                seconds((absolute * 2) / MEL_FRAMES_PER_SECOND)}
        </span>
        <b>Weight {fmt(weights[key])}</b>
      </div>
      <button className="trace-link" onClick={() => setSlot(undefined)}>
        Follow peak key {peak}
      </button>
      <Inspect s={s} stream>
        {(slice) => (
          <>
            <AttentionMath {...{ s, slice, query, weights, slot: key }} />
            <Projection {...{ s, slice, query }} />
          </>
        )}
      </Inspect>
    </>
  )
}
function AttentionMath({
  slice,
  query,
  weights,
  slot: key,
}: Props & { query: number; weights: Float32Array; slot: number }) {
  const [channel, set] = useState(0)
  const a = attention(slice, weights, query, key, channel)
  const max = Math.max(...a.scores)
  const bounds = slice.zapQueries?.[query]
  return (
    <>
      <details>
        <summary>Scores and softmax</summary>
        <p>
          {bounds ? (
            <>
              Zapformer recomputes a sliding window. Query {query} is row{' '}
              {weights.length - QUERY_ROWS + query} of {weights.length}. It can attend to keys{' '}
              {bounds[0]}–{bounds[1] - 1}. The score uses Q / √48 and a relative position term.
            </>
          ) : (
            <>
              {sum(slice.keys.subarray(0, models.en.maxKeys))} of 128 history slots are masked. Keys
              128–143 belong to this chunk.
            </>
          )}
        </p>
        <Readout
          rows={[
            [
              a.int8
                ? 'Content · INT8 dot product'
                : bounds
                  ? 'Content · (Q / √48) · K'
                  : 'Content · Q · K',
              fmt(a.content),
            ],
            ['Relative position', fmt(a.position)],
            ['Sum before masking', fmt(a.content + a.position)],
            [a.masked ? 'Captured mask override' : 'Captured score', fmt(a.score)],
            ['Row maximum', fmt(max)],
            ['exp(score − max)', fmt(Math.exp(a.score - max))],
            ['Σ exp(score − max)', fmt(sum(Array.from(a.scores, (v) => Math.exp(v - max))))],
            ['Standard softmax', fmt(a.theoretical)],
            ['SIMD replay', fmt(simdSoftmax([...a.scores])[key])],
            ['Captured weight', fmt(weights[key])],
            ['Sum of captured weights', fmt(sum(weights))],
          ]}
        />
        <p>
          TinyASR uses an approximate exponential and float32 sums. A masked score of −1000 can
          retain a tiny positive weight.
        </p>
        <details>
          <summary>Dot product operands</summary>
          {a.int8 && (
            <p>
              These are the inputs before quantization. For windows of 128 rows or more, TinyASR
              converts the scaled query and key to INT8 in groups of 16 channels. Each group uses
              its own maximum absolute value divided by 127 as its scale.
            </p>
          )}
          <Table
            labels={['Index', bounds ? 'Q / √48' : 'Q', 'K', 'Product']}
            rows={Array.from(a.q, (q, i) => [i, fmt(q), fmt(a.k[i]), fmt(q * a.k[i])])}
          />
          <p>Relative position row {15 - query + key}</p>
          <Table
            labels={['Index', 'Query', 'Position', 'Product']}
            rows={Array.from(a.pq, (q, i) => [i, fmt(q), fmt(a.pos[i]), fmt(q * a.pos[i])])}
          />
        </details>
      </details>
      <details>
        <summary>Weighted values</summary>
        <Range label="Value channel" value={channel} max={slice.values[0] - 1} set={set} />
        <Readout
          rows={[
            ['Value at key ' + key, fmt(a.values[key])],
            ['Weight × value', fmt(weights[key] * a.values[key])],
            [(a.int8 ? 'INT8 sum over ' : 'Sum over ') + weights.length + ' keys', fmt(a.weighted)],
            ['Captured output', fmt(a.out)],
          ]}
        />
        {a.int8 && (
          <p>
            The product above uses the original floats. TinyASR quantizes the weights and values to
            INT8 in groups of 64 keys before summing.
          </p>
        )}
        {bounds && (
          <>
            <p>
              Each value already includes its input gate. Zapformer adds a weighted running mean,
              then applies the output gate.
            </p>
            <Readout
              rows={[
                ['Weighted mean', fmt(a.mean)],
                ['Output gate', fmt(a.gate)],
                ['Derived gated output', fmt((a.out + a.mean) * a.gate)],
              ]}
            />
          </>
        )}
        <p>
          First self-attention block, before the output projection. Attention weights describe how
          this streaming head combines values. They cannot explain a word choice on their own.
        </p>
      </details>
      <details>
        <summary>All {weights.length} weights</summary>
        <Table
          labels={['Key', 'Score', 'Weight', 'Value ' + channel]}
          active={key}
          rows={Array.from(weights, (w, i) => [
            i + (a.mask[i] ? ' masked' : ''),
            fmt(a.scores[i]),
            fmt(w),
            fmt(a.values[i]),
          ])}
        />
      </details>
    </>
  )
}

const zipOperations = [
  'Layer input',
  'Feed-forward 1',
  'Nonlinear attention',
  'Self-attention 1',
  'Convolution 1',
  'Feed-forward 2',
  'Mid bypass',
  'Self-attention 2',
  'Convolution 2',
  'Feed-forward 3',
  'Norm and bypass',
]
function zapOperations(conv: number) {
  return [
    'Layer input',
    'Feed-forward 1',
    'Gated attention',
    ...(conv ? ['Convolution', 'Feed-forward 2'] : []),
    'Residual blend · 0.25',
    'Causal norm and clamp',
  ]
}
export function Encoder({ s, slice }: { s: Selection; slice: PassSlice }) {
  const [stack, setStack] = useState(0),
    [layer, setLayer] = useState(0),
    [half, setHalf] = useState(0)
  const f = s.token.frame
  const zap = s.trace.language === 'vi'
  const [t, width, ds, count, heads, conv] = slice.stacks[stack]
  const l = clamp(layer, count - 1),
    row = clamp(2 * f + half, t - 1),
    inner = Math.floor(row / ds)
  const operations = zap ? zapOperations(conv) : zipOperations
  const base =
    sum(
      slice.stacks
        .slice(0, stack)
        .map((r) => r[3] * (zap ? zapOperations(r[5]).length : zipOperations.length)),
    ) +
    l * operations.length
  const last = slice.outputs.at(-1)!
  const inputs = [last[2 * f], last[Math.min(2 * f + 1, t - 1)]]
  return (
    <>
      <details>
        <summary>Convolutional front end</summary>
        <Range label="Row in pair" value={half} max={1} set={setHalf} />
        <p>
          Full pass, frequency bin 0 and channel 0. Row {row} begins at mel frame {row * 2}. Each 3
          × 3 convolution applies {zap ? 'Swash' : 'SwooshR'}.
        </p>
        <Table
          labels={['Output', 'Rows', 'Index', 'Value']}
          rows={[
            zap ? 'Conv 1 · 80 × 16' : 'Conv 1 · 80 × 8',
            zap ? 'Conv 2 · 39 × 64' : 'Conv 2 · 39 × 32',
            'Conv 3 · 19 × 128',
            'ConvNeXt',
            'Embedding + language',
          ].map((name, i) => {
            const j = i ? Math.min(row, slice.front[i].length - 1) : row * 2
            return [name, slice.front[i].length, j, fmt(slice.front[i][j])]
          })}
        />
      </details>
      <details>
        <summary>{zap ? 'Four Zapformer stacks' : 'Six encoder stacks'}</summary>
        <div className="token-list purple">
          {slice.stacks.map((_, i) => (
            <button
              key={i}
              aria-label={'Stack ' + (i + 1)}
              aria-pressed={i === stack}
              onClick={() => {
                setStack(i)
                setLayer(0)
              }}
            >
              {i + 1}
            </button>
          ))}
        </div>
        <p>
          Stack {stack + 1} · {width} channels · {heads} heads · {count} layers. {t} rows at 50 Hz →{' '}
          {Math.ceil(t / ds)} rows at {50 / ds} Hz. Full context uses no streaming cache.
        </p>
        <Range label="Layer" value={l + 1} min={1} set={(v) => setLayer(v - 1)} max={count} />
        <Range label="Stack row in pair" value={half} max={1} set={setHalf} />
        <Table
          labels={['Channel 0 · row ' + inner, 'Captured']}
          rows={operations.map((name, i) => [name, fmt(slice.layers[base + i][inner])])}
        />
        <p>
          After restoring the time axis, stack {stack + 1} outputs {fmt(slice.outputs[stack][row])}{' '}
          at row {row}.
        </p>
      </details>
      <details>
        <summary>Combine rows into frame {f}</summary>
        {zap ? (
          <>
            <p>
              Zapformer joins two 256-channel rows, then applies RMS normalization across all 512
              channels. It repeats the last embedding to pad the stack input.
            </p>
            <Readout
              rows={[
                ['Row ' + 2 * f + ' · channel 0', fmt(inputs[0])],
                ['Row ' + (2 * f + 1) + ' · channel 0', fmt(inputs[1])],
                ['Sum of squares', fmt(slice.down[2 + f])],
                ['Scale', fmt(slice.down[0])],
                ['ε²', fmt(slice.down[1])],
                [
                  'Derived channel 0',
                  fmt(
                    (inputs[0] * slice.down[0]) /
                      Math.sqrt(slice.down[2 + f] / 512 + slice.down[1]),
                  ),
                ],
                ['Captured channel 0', fmt(s.token.channels[0])],
              ]}
            />
          </>
        ) : (
          <>
            <p>Take channels 0–255 from stack 6, 256–383 from stack 5 and 384–511 from stack 4.</p>
            <Table
              labels={['Row', 'Channel 0', 'Weight']}
              active={half}
              rows={inputs.map((v, i) => [Math.min(t - 1, 2 * f + i), fmt(v), fmt(slice.down[i])])}
            />
            <Readout
              rows={[
                ['Weighted sum', fmt(sum(inputs.map((v, i) => v * slice.down[i])))],
                ['Captured channel 0', fmt(s.token.channels[0])],
              ]}
            />
          </>
        )}
      </details>
    </>
  )
}
