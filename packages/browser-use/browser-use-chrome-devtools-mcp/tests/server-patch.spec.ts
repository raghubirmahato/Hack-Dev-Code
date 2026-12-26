/** What `patches/chrome-devtools-mcp@1.9.0.patch` adds to the browser server, without a browser. */
import { EventEmitter } from 'node:events'
import { describe, expect, it } from 'vitest'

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
