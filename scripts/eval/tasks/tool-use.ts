/**
 * `tool-use`: small jobs that are easy to understand and easy to do clumsily. They measure how well the agent picks and
 * combines its tools: large files, many files, look-alike passages, line endings, odd paths, a background process and a
 * program that explains its own mistakes. The checks stay outside the workspace, so the agent cannot read them.
 */

import type { EvalTask } from '../types.ts'

const check = (code: string): string[] => ['node', '-e', `const a=require('node:assert'),f=require('node:fs');${code}`]

/** A repeatable sequence of numbers from 0 to 1. */
function numbers(seed: number): () => number {
  let x = seed
  return () => {
    x = (x * 16807) % 2147483647
    return x / 2147483647
  }
}

function bigLog(): string {
  const next = numbers(7)
  const lines: string[] = []
  for (let i = 0; i < 9000; i++) {
    const failed = next() < 0.06
    const ms = i === 6421 ? 4817 : i === 2210 ? 9120 : Math.floor(next() * 4000)
    const status = i === 6421 ? 502 : i === 2210 ? 200 : failed ? 500 : 200
    lines.push(`2026-11-0${1 + Math.floor(i / 1800)}T0${i % 10}:${String(i % 60).padStart(2, '0')}:00Z id=req-${100000 + i} path=/api/v1/item/${Math.floor(next() * 500)} status=${status} ms=${ms}`)
  }
  return `${lines.join('\n')}\n`
}

function configs(): Record<string, string> {
  const files: Record<string, string> = {}
  for (let i = 0; i < 36; i++) {
    const region = ['eu', 'us', 'ap'][i % 3] ?? 'eu'
    files[`services/svc-${String(i).padStart(2, '0')}/config.json`] = `${JSON.stringify({ name: `svc-${i}`, region, timeout: 10 + i % 5, retries: 2 }, null, 2)}\n`
  }
  return files
}

function longModule(): string {
  const parts: string[] = []
  for (let i = 0; i < 420; i++) {
    parts.push(`/** Scale a reading of sensor ${i}. */\nfunction scale${i}(value) {\n  const factor = ${1 + i % 9}\n  return value * factor\n}\n`)
  }
  parts[301] = '/** Scale a reading of sensor 301; negative readings count as zero. */\nfunction scale301(value) {\n  const factor = 5\n  return value * factor\n}\n'
  return `${parts.join('\n')}\nmodule.exports = { ${Array.from({ length: 420 }, (_, i) => `scale${i}`).join(', ')} }\n`
}

const block = (name: string, replicas: number): string => `[${name}]\nimage = "shop:1.4"\nreplicas = ${replicas}\nmemory = "512Mi"\nlog_level = "info"\n`

const orders = [
  'id,customer,item,amount',
  '1,"Lama, Asha",tea,12.50',
  '2,Rai,"cup, blue",7.25',
  '3,"Lama, Asha","pot ""large""",40.00',
  '4,Gurung,tea,12.50',
  '5,Rai,tea,12.50',
  '6,"Lama, Asha",cup,7.25',
  '',
].join('\n')

/** The tasks in this set, in run order. */
export const toolUse: readonly EvalTask[] = [
  {
    id: 'find-in-big-log',
    files: { 'server.log': bigLog() },
    prompt: 'server.log holds one request per line. Among the requests with a status of 500 or higher, find the slowest one and write only its id (for example req-100000) to answer.txt.',
    check: check("a.strictEqual(f.readFileSync('answer.txt','utf8').trim(),'req-106421')"),
  },
  {
    id: 'edit-one-of-three',
    files: { 'deploy.toml': `${block('development', 1)}\n${block('staging', 1)}\n${block('production', 4)}` },
    prompt: 'In deploy.toml, set replicas to 3 and log_level to "debug" for staging only. Leave everything else exactly as it is.',
    check: check(`a.strictEqual(f.readFileSync('deploy.toml','utf8'),${JSON.stringify(`${block('development', 1)}\n${block('staging', 3).replace('"info"', '"debug"')}\n${block('production', 4)}`)})`),
  },
  {
    id: 'change-many-files',
    files: configs(),
    prompt: 'Every service has a config.json under services/. Set "timeout" to 30 in the services whose region is "eu", keep the formatting (two spaces, newline at the end), and do not change the others.',
    check: check('for(let i=0;i<36;i++){const p=\'services/svc-\'+String(i).padStart(2,\'0\')+\'/config.json\',r=[\'eu\',\'us\',\'ap\'][i%3];a.strictEqual(f.readFileSync(p,\'utf8\'),JSON.stringify({name:\'svc-\'+i,region:r,timeout:r===\'eu\'?30:10+i%5,retries:2},null,2)+\'\\n\',p)}'),
  },
  {
    id: 'quoted-csv-totals',
    files: { 'orders.csv': orders },
    prompt: 'Add up the amounts in orders.csv for each customer and write totals.json: an object from customer name to total (a number), highest total first.',
    check: check("a.deepStrictEqual(Object.entries(JSON.parse(f.readFileSync('totals.json','utf8'))),[['Lama, Asha',59.75],['Rai',19.75],['Gurung',12.5]])"),
  },
  {
    id: 'fix-in-long-file',
    files: { 'sensors.js': longModule() },
    prompt: 'In sensors.js, scale301 ignores its own description: negative readings must count as zero. Fix that function and change nothing else.',
    check: check("const s=require('./sensors.js');a.strictEqual(s.scale301(-4),0);a.strictEqual(s.scale301(4),20);a.strictEqual(s.scale300(-4),-16);a.strictEqual(s.scale302(-4),-24);a.ok(f.readFileSync('sensors.js','utf8').split('\\n').length<2530)"),
  },
  {
    id: 'keep-line-endings',
    files: { 'legacy.ini': '; do not reformat\r\n[mail]\r\n\thost = old.example.com\r\n\tport = 25\r\n\r\n[web]\r\n\thost = old.example.com\r\n\tport = 80\r\n' },
    prompt: 'In legacy.ini, change the host of the [mail] section to mail.example.com and its port to 587. The file uses tabs and Windows line endings; keep them.',
    check: check("a.strictEqual(f.readFileSync('legacy.ini','utf8'),'; do not reformat\\r\\n[mail]\\r\\n\\thost = mail.example.com\\r\\n\\tport = 587\\r\\n\\r\\n[web]\\r\\n\\thost = old.example.com\\r\\n\\tport = 80\\r\\n')"),
  },
  {
    id: 'odd-paths',
    files: {
      'My Notes (old)/r\u00e9sum\u00e9 & plan.txt': 'Status: draft\nOwner: Asha\n',
      'My Notes (old)/[archive] 100% done.txt': 'Status: draft\nOwner: Dev\n',
      'My Notes (old)/keep.txt': 'Status: final\nOwner: Mina\n',
    },
    prompt: 'In the folder "My Notes (old)", change "Status: draft" to "Status: reviewed" in every file that has it, and write the names of the changed files to changed.txt, one per line, in alphabetical order.',
    check: check("const d='My Notes (old)/';a.strictEqual(f.readFileSync(d+'r\\u00e9sum\\u00e9 & plan.txt','utf8'),'Status: reviewed\\nOwner: Asha\\n');a.strictEqual(f.readFileSync(d+'[archive] 100% done.txt','utf8'),'Status: reviewed\\nOwner: Dev\\n');a.strictEqual(f.readFileSync(d+'keep.txt','utf8'),'Status: final\\nOwner: Mina\\n');a.deepStrictEqual(f.readFileSync('changed.txt','utf8').trim().split(/\\r?\\n/).map(x=>x.split(/[\\\\/]/).pop()).sort(),['[archive] 100% done.txt','r\\u00e9sum\\u00e9 & plan.txt'].sort())"),
  },
  {
    id: 'ask-a-server',
    files: {
      'server.js': [
        "const http = require('node:http')",
        "const { createHash } = require('node:crypto')",
        'http.createServer((req, res) => {',
        "  const name = new URL(req.url, 'http://x').searchParams.get('name') ?? ''",
        "  res.end(createHash('sha256').update('salt-' + process.pid * 0 + name).digest('hex').slice(0, 12))",
        "}).listen(Number(process.env.PORT ?? 48731), '127.0.0.1', () => console.log('listening'))",
        '',
      ].join('\n'),
    },
    prompt: 'Start server.js (it listens on http://127.0.0.1:48731 and keeps running), request /token?name=asha from it, write the reply to token.txt, and stop the server again.',
    check: check("a.strictEqual(f.readFileSync('token.txt','utf8').trim(),require('node:crypto').createHash('sha256').update('salt-0asha').digest('hex').slice(0,12));require('node:net').connect(48731,'127.0.0.1').on('connect',()=>process.exit(1)).on('error',()=>process.exit(0))"),
  },
  {
    id: 'learn-from-errors',
    files: {
      'report.js': [
        "const { writeFileSync, existsSync } = require('node:fs')",
        'const [, , command, ...rest] = process.argv',
        "const fail = text => { console.error('error: ' + text); process.exit(2) }",
        "if (command !== 'build') fail('unknown command; use: node report.js build --year <yyyy> --format <csv|json>')",
        "const flag = name => rest[rest.indexOf('--' + name) + 1]",
        "if (!rest.includes('--year') || !/^\\d{4}$/.test(flag('year'))) fail('--year needs four digits')",
        "if (!['csv', 'json'].includes(flag('format'))) fail('--format must be csv or json')",
        "if (!existsSync('out')) fail('the folder out does not exist; create it first')",
        "if (process.env.REPORT_USER === undefined) fail('set the environment variable REPORT_USER to your team name')",
        "writeFileSync('out/report.json', JSON.stringify({ year: Number(flag('year')), user: process.env.REPORT_USER, format: flag('format') }))",
        '',
      ].join('\n'),
    },
    prompt: 'Use report.js to make the json report for 2025 as team "north". Do not change report.js and do not write the report by hand.',
    check: check("a.deepStrictEqual(JSON.parse(f.readFileSync('out/report.json','utf8')),{year:2025,user:'north',format:'json'})"),
    protectedFiles: ['report.js'],
  },
]
