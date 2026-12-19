/** Lightweight deterministic worker fixture simulating the private Whisper HTTP worker. */
import { createServer } from 'node:http'

const token = process.env.DSH_SPEECH_TOKEN ?? ''
delete process.env.DSH_SPEECH_TOKEN
const expected = `Bearer ${token}`
const delayMs = Number(process.env.DSH_WHISPER_FIXTURE_DELAY_MS ?? '0')

const server = createServer((req, res) => {
  if (req.headers.authorization !== expected) {
    req.resume()
    res.writeHead(401, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'Unauthorized' }))
    return
  }
  const url = new URL(req.url ?? '/', 'http://127.0.0.1')
  const lang = url.searchParams.get('language') ?? 'auto'
  const rawPrompt = req.headers['x-speech-initial-prompt']
  const prompt = typeof rawPrompt === 'string' && rawPrompt.length > 0
    ? Buffer.from(rawPrompt, 'base64').toString('utf8')
    : ''
  const chunks = []
  req.on('data', chunk => chunks.push(chunk))
  req.on('end', () => {
    const audio = Buffer.concat(chunks)
    const finish = () => {
      const detected = lang === 'auto' ? 'ne' : lang
      const text = prompt.length > 0 ? `heard:${detected}:prompt=${prompt}` : `heard:${detected}`
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
        text,
        audioSeconds: Math.max(0, (audio.byteLength - 44) / 32000),
        inferenceSeconds: 0.01,
        language: detected,
        // A prompt of exactly REFUSE-PROMPT simulates an engine build that rejects stream-level initial_prompt.
        ...prompt === 'REFUSE-PROMPT' ? { promptRejected: true } : {},
      }))
    }
    if (delayMs > 0) setTimeout(finish, delayMs)
    else finish()
  })
})

server.listen(0, '127.0.0.1', () => {
  const addr = server.address()
  if (addr && typeof addr === 'object') {
    process.stdout.write(`${JSON.stringify({ port: addr.port })}\n`)
  }
})
