/**
 * `deep`: five jobs whose obvious first solution fails. Each prompt states every rule its hidden check uses; the checks
 * stay outside the workspace and test edge cases, scale and rules that interact. Use this set when `coding-hard` is
 * always solved and so cannot show progress.
 */

import type { EvalTask } from '../types.ts'

const check = (code: string): string[] => ['node', '-e', `const a=require('node:assert/strict');${code}`]

const packageJson = '{ "name": "job", "version": "1.0.0", "type": "commonjs" }\n'

/** The five tasks. */
export const deep: readonly EvalTask[] = [
  {
    id: 'sheet-formulas',
    files: { 'package.json': packageJson },
    prompt: [
      'Write sheet.js (CommonJS, no dependencies) exporting evaluate(cells). `cells` maps names such as "A1" or "BC12" to a number or a string.',
      'It returns an object with the same keys and the computed values. Rules:',
      '- A string that starts with "=" is a formula; any other string is text and stays as it is. A name that is not in `cells` is an empty cell: 0 in arithmetic, skipped by functions over ranges.',
      '- Operators, tightest first: unary minus and unary plus; ^ (right to left); * and /; + and -; & (joins as text); = <> < <= > >= (give true or false). So =-2^2 is 4 and =2^3^2 is 512.',
      '- Literals: numbers such as 1, .5, 2.50; texts in double quotes, where "" inside means one quote; TRUE and FALSE. Function and cell names ignore case. Spaces do not matter outside texts.',
      '- Functions: SUM, MIN, MAX, COUNT, AVERAGE take numbers, cells and ranges such as A1:B3 (corners in any order) and use only numbers from ranges, ignoring text and true/false there; IF(condition, then, else) works out only the branch it needs, and a missing else gives false; ROUND(x, digits) rounds halves away from zero, going by the digits the number is written with (ROUND(1.005, 2) is 1.01), digits may be negative; LEN(text).',
      '- Text used in arithmetic counts as a number when it looks like one ("3" + 1 is 4), otherwise the result is the error "#VALUE!". true counts as 1 and false as 0. Numbers joined with & are written as JavaScript writes them; true and false as TRUE and FALSE. Values of different kinds are never equal: (1&2)=12 is false.',
      '- Errors are the strings "#DIV/0!", "#VALUE!", "#NAME?" (unknown function), "#CYCLE!" and "#ERROR!" (cannot be read). An operator or function that uses an error gives that error, the leftmost one first. MIN, MAX of nothing are 0; AVERAGE of nothing is "#DIV/0!".',
      '- Every cell on a cycle, and every cell that needs one, is "#CYCLE!". A cell in the branch an IF does not take is not needed.',
      '- Chains of 20,000 cells, each using the one before, must work without running out of stack.',
    ].join('\n'),
    check: check(String.raw`const {evaluate:e}=require('./sheet.js');const v=(f,o={})=>e({...o,Z99:f}).Z99;
a.equal(v('=-2^2'),4);a.equal(v('=2^3^2'),512);a.equal(v('=1+2*3-4/2'),5);a.equal(v('= ( 1 + 2 ) * 3'),9);a.equal(v('=2^-1'),0.5);a.equal(v('=1+2&3+4'),'37');a.equal(v('=1&2=12'),false);a.equal(v('="a""b"&TRUE'),'a"bTRUE');a.equal(v('=.5+2.50'),3);
a.equal(v('=a1+B2',{A1:3}),3);a.equal(v('=SUM(B2:A1,5)',{A1:1,A2:'x',B1:true,B2:4}),10);a.equal(v('=COUNT(A1:C3)',{A1:1,A2:'2',B1:0}),2);a.equal(v('=average(A1:A3)',{A1:1,A3:4}),2.5);a.equal(v('=AVERAGE(A1:A3)'),'#DIV/0!');a.equal(v('=MAX(A1:A3)'),0);a.equal(v('=MIN(A1:A2,-7)',{A1:-3}),-7);
a.equal(v('=IF(1<2,"y",1/0)'),'y');a.equal(v('=IF(FALSE,1)'),false);a.equal(v('=IF(1/0,1,2)'),'#DIV/0!');a.equal(v('=ROUND(2.5,0)'),3);a.equal(v('=ROUND(-2.5,0)'),-3);a.equal(v('=ROUND(1234,-2)'),1200);a.equal(v('=ROUND(1.005,2)'),1.01);a.equal(v('=LEN("abc"&12)'),5);
a.equal(v('="3"+1'),4);a.equal(v('="x"+1'),'#VALUE!');a.equal(v('=TRUE+1'),2);a.equal(v('=1/0+"x"'),'#DIV/0!');a.equal(v('="x"*1+1/0'),'#VALUE!');a.equal(v('=NOPE(1)'),'#NAME?');a.equal(v('=1+'),'#ERROR!');a.equal(v('=(1'),'#ERROR!');a.equal(v('=1 2'),'#ERROR!');a.equal(v('=SUM(A1:A2)',{A1:'=1/0',A2:'=NOPE()'}),'#DIV/0!');a.equal(v('hello'),'hello');a.equal(v('=1<>2'),true);
a.deepEqual(e({A1:'=B1',B1:'=C1+1',C1:'=B1',D1:'=A1',E1:'=IF(TRUE,1,A1)',F1:'=F1'}),{A1:'#CYCLE!',B1:'#CYCLE!',C1:'#CYCLE!',D1:'#CYCLE!',E1:1,F1:'#CYCLE!'});a.equal(v('=AA10+1',{AA10:'=ab3',AB3:6}),7);
const big={A1:1};for(let i=2;i<=20000;i++)big['A'+i]='=A'+(i-1)+'+1';const r={};for(const k of Object.keys(big).reverse())r[k]=big[k];const t=Date.now();a.equal(e(r).A20000,20000);a.ok(Date.now()-t<4000);`),
  },
  {
    id: 'merge-three',
    files: { 'package.json': packageJson },
    prompt: [
      'Write merge3.js (CommonJS, no dependencies) exporting merge3(base, ours, theirs): each argument is an array of lines; the result is { lines, conflicts }.',
      '- Changes that only one side made are taken. A change both sides made in the same way is taken once.',
      '- Changes of both sides that overlap or touch the same place in different ways are one conflict, written as the lines "<<<<<<< ours", our lines, "||||||| base", the base lines, "=======", their lines, ">>>>>>> theirs". `conflicts` counts them.',
      '- Changes that merely lie next to each other, with no unchanged line between them, but change different base lines, are not a conflict: both are taken. Two different insertions at the same place are a conflict, and so is an insertion of one side exactly at the edge of a changed region of the other side.',
      '- Lines both sides added identically at the start or end of a conflict are moved out of it, before or after the conflict; the base lines stay inside.',
      '- merge3(b, x, b) must give x, merge3(b, b, x) must give x, and merge3(b, x, x) must give x, without conflicts, for all inputs.',
      '- Files of 6,000 lines with a few hundred changes must merge in less than three seconds.',
    ].join('\n'),
    check: check(String.raw`const {merge3:m}=require('./merge3.js');const s=x=>x.split('');const j=r=>r.lines.join('');
a.deepEqual(m(s('abcde'),s('aBcde'),s('abcdE')),{lines:s('aBcdE'),conflicts:0});a.equal(j(m(s('abcde'),s('aXcde'),s('abYde'))),'aXYde');a.equal(m(s('abcde'),s('aXcde'),s('abYde')).conflicts,0);a.equal(j(m(s('abc'),s('ac'),s('abcd'))),'acd');
a.deepEqual(m(s('abc'),s('aXc'),s('aYc')),{lines:['a','<<<<<<< ours','X','||||||| base','b','=======','Y','>>>>>>> theirs','c'],conflicts:1});
a.deepEqual(m(s('ab'),s('aXb'),s('aYb')),{lines:['a','<<<<<<< ours','X','||||||| base','=======','Y','>>>>>>> theirs','b'],conflicts:1});
a.deepEqual(m(s('abc'),s('a1X2c'),s('a1Y2c')),{lines:['a','1','<<<<<<< ours','X','||||||| base','b','=======','Y','>>>>>>> theirs','2','c'],conflicts:1});
a.deepEqual(m(s('abc'),s('aXc'),s('aXc')),{lines:s('aXc'),conflicts:0});a.equal(m(s('abc'),s('aXc'),s('abYc')).conflicts,1);a.deepEqual(m([],['x'],[]),{lines:['x'],conflicts:0});a.equal(m(['q'],[],['r']).conflicts,1);
let x=12345;const n=k=>(x=(x*16807)%2147483647)%k;for(let i=0;i<400;i++){const g=()=>Array.from({length:n(9)},()=>'abc'[n(3)]);const b=g(),y=g();for(const r of [m(b,y,b),m(b,b,y),m(b,y,y)])a.deepEqual(r,{lines:y,conflicts:0});}
const B=Array.from({length:6000},(_,i)=>'line '+i%900),O=B.slice(),T=B.slice();for(let i=0;i<300;i++){O[i*20+3]='o'+i;T[i*20+11]='t'+i;}const E=B.slice();for(let i=0;i<300;i++){E[i*20+3]='o'+i;E[i*20+11]='t'+i;}const t=Date.now();a.deepEqual(m(B,O,T),{lines:E,conflicts:0});a.ok(Date.now()-t<3000);`),
  },
  {
    id: 'bookings-at-scale',
    files: {
      'package.json': packageJson,
      'bookings.js': `// Bookings are { room, from, to } with whole minutes; a booking covers from <= t < to.

/** For every booking: how many OTHER bookings of the same room overlap it. */
function overlaps(bookings) {
  return bookings.map((a, i) => bookings.filter((b, k) => k !== i && a.room === b.room && a.from < b.to && b.from < a.to).length)
}

/** The busiest minute of each room: { room: { at, count } }, the earliest minute when several are equally busy. */
function busiest(bookings) {
  const result = {}
  for (const { room } of bookings) {
    if (result[room]) continue
    const mine = bookings.filter(b => b.room === room && b.from < b.to)
    let best = { at: 0, count: 0 }
    for (const at of mine.map(b => b.from).sort((x, y) => x - y)) {
      const count = mine.filter(b => b.from <= at && at < b.to).length
      if (count > best.count) best = { at, count }
    }
    result[room] = best
  }
  return result
}

module.exports = { overlaps, busiest }
`,
    },
    prompt: 'bookings.js is correct but far too slow. Make overlaps() and busiest() handle 200,000 bookings within one second each, also when they are all in one room, all start in the same minute, or are nested in each other. The results must stay exactly the same for every input the current code handles, including empty bookings (from equal to to), bookings whose to lies before from, any room name, and the order of the keys. Do not change the input.',
    check: check(String.raw`const {overlaps:o,busiest:b}=require('./bookings.js');const so=l=>l.map((p,i)=>l.filter((q,k)=>k!==i&&p.room===q.room&&p.from<q.to&&q.from<p.to).length);const sb=l=>{const r={};for(const{room}of l){if(Object.hasOwn(r,room))continue;const m=l.filter(q=>q.room===room&&q.from<q.to);let w={at:0,count:0};for(const at of m.map(q=>q.from).sort((x,y)=>x-y)){const c=m.filter(q=>q.from<=at&&at<q.to).length;if(c>w.count)w={at,count:c}}r[room]=w}return r};
let x=99;const n=k=>(x=(x*16807)%2147483647)%k;for(let i=0;i<600;i++){const l=Array.from({length:n(14)},()=>{const f=n(12)-3;return{room:['a','b','7','room x'][n(4)],from:f,to:f+n(8)-2}});const c=JSON.stringify(l);a.deepEqual(o(l),so(l),c);a.deepEqual(b(l),sb(l),c);a.deepEqual(Object.keys(b(l)),Object.keys(sb(l)));a.equal(JSON.stringify(l),c)}
for(const g of [i=>({room:'r',from:n(1e6),to:0}),i=>({room:'r',from:5,to:6+i}),i=>({room:'r',from:i,to:400000-i}),i=>({room:'r'+n(5e4),from:n(1e4),to:0})]){const l=Array.from({length:200000},(_,i)=>{const q=g(i);if(!q.to)q.to=q.from+1+n(5000);return q});let t=Date.now();const p=o(l);a.ok(Date.now()-t<1500,'overlaps '+(Date.now()-t));t=Date.now();b(l);a.ok(Date.now()-t<1500,'busiest '+(Date.now()-t));for(let k=0;k<3;k++){const i=n(l.length),q=l[i];let c=0;for(const w of l)if(w!==q&&w.room===q.room&&w.from<q.to&&q.from<w.to)c++;a.equal(p[i],c)}}`),
  },
  {
    id: 'reminders-across-zones',
    files: {
      'package.json': packageJson,
      'reminders.js': `/** Next time a daily reminder rings, in epoch milliseconds. rule = { time: 'HH:MM', zone, days?: [0-6] }, 0 is Sunday. */
function nextRing(rule, after) {
  const [hour, minute] = rule.time.split(':').map(Number)
  const next = new Date(after)
  next.setUTCHours(hour, minute, 0, 0)
  while (next.getTime() <= after || (rule.days && !rule.days.includes(next.getUTCDay()))) next.setUTCDate(next.getUTCDate() + 1)
  return next.getTime()
}

module.exports = { nextRing }
`,
      'README.md': 'People in Kathmandu say their 07:00 reminder rings at 12:45, and people in New York say it moves by an hour twice a year.\n',
    },
    prompt: [
      'Fix nextRing(rule, after) in reminders.js, without dependencies. The time and the days are meant in the rule\'s IANA zone (for example Asia/Kathmandu), not in UTC.',
      '- It returns the first moment strictly later than `after` at which the wall clock of that zone shows the time, on one of the days if days are given.',
      '- When the clocks jump forward over the time, the reminder rings at the moment of the jump on that day. When the clocks go back and the time occurs twice, only the first one counts.',
      '- An empty list of days means every day. An unknown zone or a time that is not HH:MM between 00:00 and 23:59 throws a RangeError.',
      '- It must be right whatever time zone the computer itself uses, also for zones whose clocks change at midnight or by half an hour, and for a zone that skipped a whole date: that date does not exist there, so nothing rings for it.',
    ].join('\n'),
    check: check(String.raw`const {nextRing:r}=require('./reminders.js');const u=(...p)=>Date.UTC(...p);const q=(time,zone,after,days)=>new Date(r({time,zone,...days?{days}:{}},after)).toISOString();
a.equal(q('07:00','Asia/Kathmandu',u(2026,11,24,0)),'2026-12-24T01:15:00.000Z');a.equal(q('07:00','Asia/Kathmandu',u(2026,11,24,1,15)),'2026-12-25T01:15:00.000Z');a.equal(q('00:30','Asia/Kathmandu',u(2026,11,24,18,0),[5]),'2026-12-24T18:45:00.000Z');
a.equal(q('07:00','America/New_York',u(2026,2,7,13)),'2026-03-08T11:00:00.000Z');a.equal(q('07:00','America/New_York',u(2026,9,31,12)),'2026-11-01T12:00:00.000Z');a.equal(q('02:30','America/New_York',u(2026,2,8,5)),'2026-03-08T07:00:00.000Z');a.equal(q('02:30','America/New_York',u(2026,2,8,7)),'2026-03-09T06:30:00.000Z');
a.equal(q('01:30','America/New_York',u(2026,10,1,4)),'2026-11-01T05:30:00.000Z');a.equal(q('01:30','America/New_York',u(2026,10,1,5,30)),'2026-11-02T06:30:00.000Z');a.equal(q('01:30','America/New_York',u(2026,10,1,5,45)),'2026-11-02T06:30:00.000Z');
a.equal(q('02:15','Australia/Lord_Howe',u(2026,9,3,12)),'2026-10-03T15:30:00.000Z');a.equal(q('00:00','America/Havana',u(2026,2,7,12)),'2026-03-08T05:00:00.000Z');a.equal(q('12:00','Pacific/Apia',u(2011,11,29,23)),'2011-12-30T22:00:00.000Z');a.equal(q('12:00','Pacific/Apia',u(2011,11,29,23),[5]),'2012-01-05T22:00:00.000Z');
a.equal(q('23:59','Pacific/Kiritimati',u(2026,0,1,0),[]),'2026-01-01T09:59:00.000Z');for(const t of ['24:00','7:00','07:60','x','07:00:00',''])a.throws(()=>r({time:t,zone:'UTC'},0),RangeError);a.throws(()=>r({time:'07:00',zone:'Mars/Base'},0),RangeError);
const c=require('node:child_process');for(const TZ of ['America/New_York','Asia/Kathmandu','UTC']){const o=c.execFileSync(process.execPath,['-e',"process.stdout.write(String(require('./reminders.js').nextRing({time:'02:30',zone:'America/New_York'},Date.UTC(2026,2,8,5))))"],{env:{...process.env,TZ}});a.equal(Number(o),u(2026,2,8,7),TZ)}`),
  },
  {
    id: 'path-patterns',
    files: { 'package.json': packageJson },
    prompt: [
      'Write match.js (CommonJS, no dependencies) exporting match(pattern, path), which says whether a whole path with forward slashes fits a pattern.',
      '- * stands for any run of characters inside one path part, also none; ? for exactly one character; neither fits a slash.',
      '- ** standing alone as a whole part stands for any number of parts, also none: "a/**/b" fits "a/b" and "a/x/y/b"; "**/b" fits "b"; "a/**" fits "a/b" and "a/b/c" but not "a". Two stars that are not a whole part mean the same as one.',
      '- [abc], [a-z] and [!a-z] stand for one character of (or not of) the set, never a slash. A ] directly after [ or [! belongs to the set. A [ without its ] is an ordinary character.',
      '- {a,b/c,} stands for any of the texts, which may hold patterns, slashes, further braces, or nothing. Braces without a comma at their own level, or without their partner, are ordinary characters.',
      '- A backslash makes the next character ordinary, everywhere; at the very end it is an ordinary backslash.',
      '- Names that begin with a dot: *, ? and [ ] at the start of a part do not fit the dot, and ** does not pass through parts that begin with one; a dot written in the pattern does. "." and ".." have no special meaning.',
      '- Upper and lower case differ. ? and sets stand for one whole Unicode character, such as an emoji.',
      '- It must stay fast for bad cases such as "a*a*a*a*a*a*a*a*a*a*b" against 5,000 letters a, or thirty "**/" in a row.',
    ].join('\n'),
    check: check(String.raw`const {match:m}=require('./match.js');const y=(p,...s)=>s.forEach(x=>a.equal(m(p,x),true,p+' should fit '+x)),n=(p,...s)=>s.forEach(x=>a.equal(m(p,x),false,p+' should not fit '+x));
y('*.js','a.js','ab.c.js');n('*.js','a/b.js','.js','.a.js','a.jsx');y('a*','a','abc');n('?','','ab','/','.');y('a/**/b','a/b','a/x/b','a/x/y/b');n('a/**/b','a/xb','ab','a/.x/b');y('**/b','b','x/b','x/y/b');n('**/b','xb','.x/b');y('a/**','a/b','a/b/c');n('a/**','a','a/.b','ab');y('**','a','a/b');y('a**b','ab','axxb');n('a**b','a/b');
y('[abc]x','ax');y('[!a-c]x','dx');n('[!a-c]x','ax','/x','.x');y('[]a]','a',']');y('[!]a]','b');n('[!]a]',']');y('[ab','[ab');y('a[','a[');y('[a-]','-','a');n('a[/]b','a/b');
y('{a,b/c,}','a','b/c','');y('x{,.*}','x','x.y');y('{a,b}{1,2}','a2','b1');y('{a,{b,c}d}','a','bd','cd');n('{a,{b,c}d}','b');y('{a}','{a}');y('{a','{a');y('a}','a}');y('{a{b,c}}','{ab}','{ac}');y('src/{**/,}*.ts','src/a.ts','src/x/y/a.ts');y('{*,.*}','.a','a');
y('\\*','*');n('\\*','a');y('a\\','a\\');y('\\{a,b}','{a,b}');y('{a\\,b,c}','a,b','c');y('[\\]]',']');y('\\.a','.a');
y('.*','.a','..');n('*','.a');y('a/.*/b','a/.x/b');n('*/b','.x/b');n('A','a');y('?','😀');y('[😀-😂]','😁');n('[!😀]','😀');y('😀*','😀a');y('**/.git/**','.git/a','x/.git/a');n('**/.git/**','.x/.git/a');
let t=Date.now();n('a*'.repeat(10)+'b','a'.repeat(5000));n('**/'.repeat(30)+'z',Array(60).fill('a').join('/'));n('{a,aa}'.repeat(14)+'b','a'.repeat(30));a.ok(Date.now()-t<3000,'slow '+(Date.now()-t));`),
  },
]
