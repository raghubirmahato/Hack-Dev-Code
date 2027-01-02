/** What `patches/chrome-devtools-mcp@1.9.0.patch` adds to the browser server, without a browser. */
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'

/** One rule of the patched server, as far as the tests set it. */
interface Rule {
  url?: string
  method?: string
  effect: 'block' | 'respond' | 'change_request' | 'change_response'
  status?: number
  headers?: Record<string, string>
  body?: string
  replace?: Array<{ find: string; with: string }>
  times?: number
}

interface Rules {
  rules: Array<{ id: number; hits: number }>
  ads: number
  log: Array<{ problem?: string }>
  add(rule: Rule): Promise<{ id: number }>
  remove(id?: number): Promise<number>
  setAds(blocked: boolean): Promise<void>
}

const server = 'chrome-devtools-mcp/build/src/utils/'
const { RequestRules, expressionOf, matcher } = await import(`${server}requestRules.js`) as {
  RequestRules: new (page: object) => Rules
  expressionOf: (text: string, global?: boolean) => RegExp | undefined
  matcher: (pattern?: string) => (text: string) => boolean
}
const { pageChanges } = await import(`${server}pageChanges.js`) as { pageChanges: (before: string, after: string) => string }
const { hideSecretBody, hideSecretHeaders, hideSecrets } = await import(`${server}secretHeaders.js`) as {
  hideSecretBody: (text: string) => string
  hideSecretHeaders: (headers: Record<string, string>) => Record<string, string>
  hideSecrets: (value: unknown) => unknown
}

/** A tab whose DevTools session records what it was told. */
function tab(responseBody = '', refused?: string) {
  const sent: Array<{ method: string; params: Record<string, unknown> }> = []
  const client = Object.assign(new EventEmitter(), {
    send: async (method: string, params: Record<string, unknown> = {}) => {
      sent.push({ method, params })
      if (method === refused) throw new Error('Invalid http status code or phrase')
      return method === 'Fetch.getResponseBody' ? { body: Buffer.from(responseBody).toString('base64'), base64Encoded: true } : {}
    },
  })
  const page = Object.assign(new EventEmitter(), { frames: () => [{ client }], _client: () => client })
  const ask = async (
    request: { url: string; method?: string; postData?: string; hasPostData?: boolean; headers?: object }, answer?: object,
  ) => {
    const before = sent.length
    client.emit('Fetch.requestPaused', {
      requestId: 'R', resourceType: 'Fetch', request: { method: 'GET', headers: { Accept: '*/*', 'X-Old': '1' }, ...request }, ...answer,
    })
    const ends = /^Fetch\.(?:(?:continue|fulfill|fail)Request|continueResponse)$/u
    const settled = (): boolean => sent.slice(before).some(({ method }) => ends.test(method))
    await expect.poll(settled).toBe(true)
    return sent.at(-1)
  }
  return { rules: new RequestRules(page), sent, ask, listening: () => client.listenerCount('Fetch.requestPaused') }
}
const decoded = (value: unknown): string => Buffer.from(String(value), 'base64').toString('utf8')

describe('request rules of the patched server', () => {
  it('reads a path as text and only /…/flags as a regular expression', () => {
    expect(expressionOf('/api/order')).toBeUndefined()
    expect(expressionOf('/api/i')?.flags).toBe('i')
    expect(() => expressionOf('/(/')).toThrow('is not a valid regular expression')
    expect(matcher('/api/order')('http://shop/api/order?x=1')).toBe(true)
    expect(matcher('*/api/*.json')('http://shop/api/a.json')).toBe(true)
    expect(matcher('*/api/*.json')('http://shop/api/a.jsonp')).toBe(false)
    expect(matcher()('anything')).toBe(true)
  })

  it('changes a request, answers one itself, and lets the others through', async () => {
    const { rules, ask, listening } = tab()
    const change = await rules.add({ url: '/order', method: 'post', effect: 'change_request', replace: [{ find: '"count":1', with: '"count":3' }], headers: { 'X-New': '2', 'X-Old': '' } })
    expect(listening()).toBe(1)
    const changed = await ask({ url: 'http://shop/order', method: 'POST', postData: '{"count":1}', hasPostData: true })
    expect(changed?.method).toBe('Fetch.continueRequest')
    expect(decoded(changed?.params['postData'])).toBe('{"count":3}')
    expect(changed?.params['headers']).toEqual([{ name: 'Accept', value: '*/*' }, { name: 'X-New', value: '2' }])
    expect(await ask({ url: 'http://shop/order' })).toEqual({ method: 'Fetch.continueRequest', params: { requestId: 'R' } })
    expect(rules.rules[0]?.hits).toBe(1)
    expect(await rules.remove(change.id)).toBe(1)
    // Without a rule nothing is paused any more.
    expect(listening()).toBe(0)

    await rules.add({ url: '/order', effect: 'respond', body: '{"ok":true}', times: 1 })
    const answered = await ask({ url: 'http://shop/order' })
    expect(answered).toMatchObject({ method: 'Fetch.fulfillRequest', params: { responseCode: 200, responseHeaders: [{ name: 'content-type', value: 'application/json' }] } })
    expect((await ask({ url: 'http://shop/order' }))?.method).toBe('Fetch.continueRequest')
  })

  it('changes a response and drops the headers that described the old body', async () => {
    const { rules, ask } = tab('stock: 0, price: $5')
    await rules.add({ url: '/items', effect: 'change_response', replace: [{ find: '/stock: \\d/', with: 'stock: $9' }] })
    const changed = await ask({ url: 'http://shop/items' }, {
      responseStatusCode: 200, responseHeaders: [{ name: 'Content-Encoding', value: 'gzip' }, { name: 'X-Kept', value: 'yes' }],
    })
    expect(changed?.method).toBe('Fetch.fulfillRequest')
    expect(decoded(changed?.params['body'])).toBe('stock: $9, price: $5')
    expect(changed?.params['responseHeaders']).toEqual([{ name: 'X-Kept', value: 'yes' }])
  })

  it('blocks advertising hosts only while asked to', async () => {
    const { rules, ask, listening } = tab()
    await rules.setAds(true)
    expect((await ask({ url: 'https://ads.doubleclick.net/a.js' }))?.method).toBe('Fetch.failRequest')
    expect((await ask({ url: 'https://notdoubleclick.net/a.js' }))?.method).toBe('Fetch.continueRequest')
    expect(rules.ads).toBe(1)
    await rules.setAds(false)
    expect(listening()).toBe(0)
  })
})

describe('request rules that must not let the wrong thing through', () => {
  it('stops a request when its rule cannot be applied, and says so', async () => {
    const { rules, sent, ask } = tab('', 'Fetch.fulfillRequest')
    await rules.add({ url: '/order', effect: 'respond' })
    await ask({ url: 'http://shop/order', method: 'POST' })
    await expect.poll(() => sent.at(-1)?.method).toBe('Fetch.failRequest')
    expect(sent.some(({ method }) => method === 'Fetch.continueRequest')).toBe(false)
    await expect.poll(() => rules.log[0]?.problem).toContain('Invalid http status')
  })

  it('refuses a rule that could never be applied', async () => {
    const { rules } = tab()
    await expect(rules.add({ effect: 'change_request', headers: { 'bad name': 'x' } })).rejects.toThrow('is not a header name')
    expect(rules.rules).toEqual([])
  })

  it('answers the question before a request to another site without counting it', async () => {
    const { rules, sent, ask } = tab()
    await rules.add({ url: '/items', effect: 'respond', body: '{}', times: 1 })
    const asked = await ask({ url: 'http://api/items', method: 'OPTIONS', headers: {
      Origin: 'http://shop', 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type',
    } })
    expect(asked?.params).toMatchObject({ responseCode: 204 })
    expect(asked?.params['responseHeaders']).toContainEqual({ name: 'access-control-allow-headers', value: 'content-type' })
    expect(rules.rules[0]?.hits).toBe(0)
    // A service worker of the site would send requests past the rules.
    expect(sent).toContainEqual({ method: 'Network.setBypassServiceWorker', params: { bypass: true } })
  })

  it('leaves streams and unrelated files as they are', async () => {
    const { rules, sent, ask } = tab('\u00e9 unrelated')
    await rules.add({ effect: 'change_response', replace: [{ find: 'price', with: 'cost' }] })
    const stream = await ask({ url: 'http://shop/live' }, { responseStatusCode: 200, responseHeaders: [{ name: 'content-type', value: 'text/event-stream' }] })
    expect(stream?.method).toBe('Fetch.continueResponse')
    expect(sent.some(({ method }) => method === 'Fetch.getResponseBody')).toBe(false)
    const file = await ask({ url: 'http://shop/a.txt' }, { responseStatusCode: 200, responseHeaders: [] })
    expect(decoded(file?.params['body'])).toBe('\u00e9 unrelated')
  })
})

describe('what an action changed', () => {
  const before = 'uid=1 RootWebArea "Shop"\n  uid=2 button "Buy" focusable\n  uid=3 StaticText "Empty"\n'

  it('shows new and changed lines, names what is gone, and ignores the focus', () => {
    const after = 'uid=1 RootWebArea "Shop"\n  uid=2 button "Buy" focusable focused\n  uid=4 StaticText "1 lamp"\n'
    expect(pageChanges(before, after)).toBe('New or changed on the page:\n  uid=4 StaticText "1 lamp"\nGone: StaticText "Empty"')
    expect(pageChanges(before, before.replace('focusable', 'focusable focused'))).toBe('Nothing on the page has changed yet.')
  })

  it('does not list an old page after another one opened', () => {
    expect(pageChanges(before, 'uid=9 RootWebArea "Paid"\n')).toBe('New or changed on the page:\nuid=9 RootWebArea "Paid"')
  })
})

describe('sign-ins in what the patched server shows', () => {
  it('hides passwords and tokens in what a page sent, by the name of the field', () => {
    expect(hideSecretBody('user=me&pass=abc&next=1')).toBe('user=me&pass=<hidden>&next=1')
    expect(hideSecretBody('{"user":"me","newPassword":"a\\"b","access_token": "t","count":1}'))
      .toBe('{"user":"me","newPassword":"<hidden>","access_token": "<hidden>","count":1}')
    expect(hideSecretBody('--x\r\nContent-Disposition: form-data; name="password"\r\n\r\nabc\r\n--x')).not.toContain('abc')
    expect(hideSecrets({ request: { postData: 'pwd=abc' } })).toEqual({ request: { postData: 'pwd=<hidden>' } })
  })

  it('keeps the names and hides the values', () => {
    expect(hideSecretHeaders({ Cookie: 'sid=abc; lang=en', authorization: 'Bearer abcdef', accept: '*/*' })).toEqual({
      Cookie: 'sid=<hidden>; lang=<hidden>', authorization: 'Bearer <hidden, 13 characters>', accept: '*/*',
    })
    expect(hideSecretHeaders({ 'set-cookie': 'sid=abc; Path=/; HttpOnly' })).toEqual({ 'set-cookie': 'sid=<hidden>; Path=/; HttpOnly' })
    expect(hideSecrets({ list: [{ name: 'sid', value: 'abc', domain: 'shop' }, { name: 'Authorization', value: 'x' }, { name: 'color', value: 'red' }], headersText: 'Cookie: a' })).toEqual({
      list: [{ name: 'sid', value: '<hidden>', domain: 'shop' }, { name: 'Authorization', value: '<hidden>' }, { name: 'color', value: 'red' }], headersText: '<hidden>',
    })
  })
})

it('offers the added tools beside those of the server', async () => {
  const { createTools } = await import(`${server}../tools/tools.js`) as { createTools: (args: object) => Array<{ name: string }> }
  const names = createTools({}).map(({ name }) => name)
  expect(names).toEqual(expect.arrayContaining(['click', 'new_page', 'download_file', 'downloads', 'search_requests', 'use_saved_sign_in']))
  expect(new Set(names).size).toBe(names.length)
})

/** One download as the patched server keeps it. */
interface DownloadRecord { id: string; state: string; name: string; path?: string }

interface Log {
  records: DownloadRecord[]
  watch(connection: object, find: (frameId: string) => object | undefined): Promise<void>
  during(page: object, work: () => Promise<void>): Promise<void>
  expect(page: object): { within(ms: number): Promise<DownloadRecord | undefined> }
  settled(records: DownloadRecord | DownloadRecord[], ms: number): Promise<void>
  cancel(record: DownloadRecord): Promise<void>
  describe(record: DownloadRecord): string
  news(): { began: boolean; lines: string[] }
}

const { DownloadLog, moveDownload, shownAddress, sizeText } = await import(`${server}downloads.js`) as {
  DownloadLog: new (now?: () => number) => Log
  moveDownload: (record: DownloadRecord, target: string) => Promise<string>
  shownAddress: (url: string) => string
  sizeText: (bytes: number) => string
}

describe('downloads the patched server keeps', () => {
  /** A connection to a browser with a page this server opened and one of the person. */
  async function browser(log: Log) {
    const sent: Array<{ method: string; params: unknown }> = []
    const connection = Object.assign(new EventEmitter(), {
      send: async (method: string, params: unknown) => { sent.push({ method, params }) },
    })
    const mine = { mine: true, pptrPage: {} }, persons = { mine: false, pptrPage: {} }
    await log.watch(connection, frameId => ({ MINE: mine, INNER: mine, PERSON: persons })[frameId])
    return {
      connection, sent, mine, persons,
      begin: (guid: string, frameId = 'MINE', suggestedFilename = 'report.pdf') => {
        connection.emit('Browser.downloadWillBegin', { guid, frameId, url: 'https://a.example/f?key=secret', suggestedFilename })
      },
      progress: (guid: string, state: string, receivedBytes: number, filePath?: string) => {
        connection.emit('Browser.downloadProgress', { guid, state, totalBytes: 2000, receivedBytes, filePath })
      },
    }
  }

  it('only listens, and tells each download once when it begins and once when it ends', async () => {
    const log = new DownloadLog()
    const { sent, begin, progress } = await browser(log)
    expect(sent).toEqual([{ method: 'Browser.setDownloadBehavior', params: { behavior: 'default', eventsEnabled: true } }])
    begin('G')
    progress('G', 'inProgress', 500)
    const { began, lines } = log.news()
    expect(began).toBe(true)
    expect(lines.join('\n')).toMatch(/^Download d1: report\.pdf is running, 25% of 2\.0 KB.*id d1.*Do not click again\.$/u)
    expect(log.news()).toEqual({ began: false, lines: [] })
    progress('G', 'completed', 2000, join('folder', 'report (1).pdf'))
    expect(log.news()).toEqual({ began: false, lines: [`Download d1: report (1).pdf finished, 2.0 KB, saved as ${join('folder', 'report (1).pdf')}.`] })
  })

  it('takes a download from a frame, a new tab or a tool\'s own action, and leaves the person\'s own unseen', async () => {
    const log = new DownloadLog()
    const { connection, persons, begin } = await browser(log)
    begin('PRIVATE', 'PERSON')
    begin('UNKNOWN', 'NOWHERE')
    expect(log.records).toEqual([])
    begin('G1', 'INNER')
    connection.emit('Target.targetCreated', { targetInfo: { targetId: 'NEW', openerId: 'MINE' } })
    begin('G2', 'NEW')
    await log.during(persons, async () => { begin('G3', 'PERSON') })
    expect(log.records.map(({ id }) => id)).toEqual(['d1', 'd2', 'd3'])
  })

  it('says what is known of a download that did not arrive, and of one that waits for the person', async () => {
    let now = 0
    const log = new DownloadLog(() => now)
    const { sent, begin, progress } = await browser(log)
    const describeLast = () => log.describe(log.records.at(-1)!)
    begin('G1')
    progress('G1', 'inProgress', 500)
    progress('G1', 'canceled', 500)
    expect(describeLast()).toContain('the connection broke after 500 bytes of 2.0 KB')
    begin('G2')
    progress('G2', 'canceled', 0)
    expect(describeLast()).toContain('without giving a reason')
    begin('G3')
    progress('G3', 'inProgress', 2000)
    now += 11_000
    expect(describeLast()).toContain('Chrome is probably waiting for the person')
    begin('G4', 'MINE', 'setup.exe')
    now += 11_000
    expect(describeLast()).toContain('nothing came for 11 s')
    progress('G4', 'completed', 2000, 'setup.exe')
    expect(describeLast()).toContain('it was not opened or run')
    begin('G5')
    const cancelled = log.cancel(log.records.at(-1)!)
    progress('G5', 'canceled', 0)
    await cancelled
    expect(sent.at(-1)).toEqual({ method: 'Browser.cancelDownload', params: { guid: 'G5' } })
    expect(describeLast()).toBe('Download d5: report.pdf was cancelled.')
  })

  it('keeps its records when the connection ends, without claiming how a running one went', async () => {
    const log = new DownloadLog()
    const first = await browser(log)
    first.begin('G1')
    first.progress('G1', 'completed', 2000, 'report.pdf')
    first.begin('G2')
    log.news()
    const second = await browser(log)
    expect(log.records.map(({ state }) => state)).toEqual(['finished', 'unknown'])
    expect(log.news().lines).toEqual([expect.stringContaining('look there before starting it again')])
    // The old connection says nothing any more.
    first.begin('G3')
    expect(log.records).toHaveLength(2)
    second.begin('G4')
    expect(log.records.at(-1)?.id).toBe('d3')
  })

  it('waits for the next download of one page, and for running ones to end', async () => {
    const log = new DownloadLog()
    const { mine, persons, begin, progress } = await browser(log)
    const none = log.expect(persons.pptrPage), some = log.expect(mine.pptrPage)
    begin('G1')
    expect((await some.within(1_000))?.id).toBe('d1')
    expect(await none.within(20)).toBeUndefined()
    await log.settled(log.records, 20)
    expect(log.records[0]?.state).toBe('running')
    const ended = log.settled(log.records, 10_000)
    progress('G1', 'completed', 2000, 'report.pdf')
    await ended
    expect(log.records[0]?.state).toBe('finished')
  })

  it('moves a finished file beside what is there, never over it', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'hackdev-copy-'))
    onTestFinished(() => { rmSync(folder, { recursive: true, force: true }) })
    const path = join(folder, 'report.pdf'), target = join(folder, 'project')
    writeFileSync(path, 'new')
    mkdirSync(target)
    writeFileSync(join(target, 'report.pdf'), 'old')
    const record = { id: 'd1', state: 'finished', name: 'report.pdf', path }
    // A new folder is made when the path ends like one.
    expect(await moveDownload(record, join(target, 'sub') + '/')).toBe(join(target, 'sub', 'report.pdf'))
    expect(existsSync(path)).toBe(false)
    expect(await moveDownload(record, target)).toBe(join(target, 'report (1).pdf'))
    expect(record).toMatchObject({ path: join(target, 'report (1).pdf'), name: 'report (1).pdf' })
    expect(readFileSync(join(target, 'report.pdf'), 'utf8')).toBe('old')
    expect(readFileSync(record.path, 'utf8')).toBe('new')
    await expect(moveDownload({ id: 'd2', state: 'finished', name: 'x' }, target)).rejects.toThrow('does not tell where')
  })

  it('shows an address without what may hold a key', () => {
    expect(shownAddress('https://me:pw@a.example/f.pdf?token=x#y')).toBe('https://a.example/f.pdf')
    expect(shownAddress('data:text/plain;base64,c2VjcmV0')).toBe('data:text/plain\u2026')
    expect([0, 999, 1500, 430_000_000, 1_400_000_000].map(sizeText)).toEqual(['0 bytes', '999 bytes', '1.5 KB', '430 MB', '1.4 GB'])
  })
})
