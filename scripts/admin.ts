import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { neon } from '@neondatabase/serverless';
import type { Edition } from '../lib/types.ts';

const PORT = Number(process.env.DIFFOFDAY_ADMIN_PORT ?? 4777);
const HOST = '127.0.0.1';
const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const EDITIONS = resolve(process.env.DIFFOFDAY_EDITIONS ?? join(REPO, '..', 'diffofday-editions'));
const SETTINGS = settings(join(homedir(), '.config', 'diffofday', 'neon.env'));
const TOKEN = randomBytes(24).toString('hex');
const MAX_TOP = 7;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

createServer((req, res) => {
  route(req, res).catch((error: unknown) => send(res, 500, { error: error instanceof Error ? error.message : String(error) }));
}).listen(PORT, HOST, () => console.log(`Diff of the Day dashboard: http://${HOST}:${PORT}/`));

async function route(req: IncomingMessage, res: ServerResponse) {
  if (!sameMachine(req)) return send(res, 403, { error: 'This dashboard answers only on this computer.' });
  const url = new URL(req.url ?? '/', `http://${HOST}:${PORT}`);
  const date = url.searchParams.get('date') ?? '';
  if (req.method === 'GET' && url.pathname === '/') return page(res);
  if (req.method === 'GET' && url.pathname === '/api/editions') return send(res, 200, await editions());
  if (req.method === 'GET' && url.pathname === '/api/edition') return send(res, 200, await draft(date));
  if (req.method === 'GET' && url.pathname === '/api/stats') return send(res, 200, await stats());
  if (req.headers['x-dashboard-token'] !== TOKEN) return send(res, 403, { error: 'Open the dashboard page again.' });
  if (req.method === 'PUT' && url.pathname === '/api/edition') return send(res, 200, save(date, await body(req)));
  if (req.method === 'POST' && url.pathname === '/api/publish') return send(res, 200, await publish(date));
  return send(res, 404, { error: 'Not found' });
}

function sameMachine(req: IncomingMessage) {
  const origin = req.headers.origin;
  return req.headers.host === `${HOST}:${PORT}` && (!origin || origin === `http://${HOST}:${PORT}`);
}

function page(res: ServerResponse) {
  const html = readFileSync(join(REPO, 'scripts', 'admin.html'), 'utf8').replace('__PAGE_ID__', TOKEN).replace('__MAX_TOP__', String(MAX_TOP));
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY' });
  res.end(html);
}

async function editions() {
  const live = await liveEditions();
  return dates().map((date) => {
    const edition = read(date);
    return { date, top: edition.top.length, status: status(edition, live.get(date)) };
  });
}

function dates() {
  return readdirSync(EDITIONS).filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f)).map((f) => f.slice(0, 10)).sort().reverse();
}

async function liveEditions() {
  const rows = await sql()`select to_char(date, 'YYYY-MM-DD') as date, payload from editions`;
  return new Map(rows.map((r) => [r.date as string, r.payload as Edition]));
}

function status(local: Edition, live: Edition | undefined) {
  if (!live) return 'draft';
  return canonical(local) === canonical(live) ? 'published' : 'changed';
}

function canonical(edition: Edition) {
  const ideas = (edition.ideas ?? []).map(({ priorArt: _found, ...idea }) => idea);
  return JSON.stringify(sortedKeys({ ...edition, ideas }));
}

function sortedKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortedKeys);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, sortedKeys(v)]));
}

async function draft(date: string) {
  const edition = read(date);
  const live = (await liveEditions()).get(date);
  return { edition, status: status(edition, live), liveTop: live?.top.map((s) => s.id) ?? [] };
}

function read(date: string): Edition {
  if (!DATE.test(date)) throw new Error('Give a date as YYYY-MM-DD.');
  const file = join(EDITIONS, `${date}.json`);
  if (!existsSync(file)) throw new Error(`There is no edition file for ${date}.`);
  return JSON.parse(readFileSync(file, 'utf8')) as Edition;
}

async function stats() {
  const days = await sql()`select to_char(day, 'YYYY-MM-DD') as day, sum(calls)::int as calls from mcp_calls group by day order by day desc limit 14`;
  const tools = await sql()`select tool, sum(calls)::int as calls from mcp_calls where day > current_date - 7 group by tool order by calls desc`;
  const published = await sql()`select count(*)::int as n from editions`;
  return { mcpDays: days, mcpTools: tools, editions: published[0].n };
}

function save(date: string, edition: Edition) {
  if (!DATE.test(date) || edition.edition !== date) throw new Error('The edition date does not match.');
  const problems = shapeProblems(edition);
  if (problems.length) throw new Error(problems.join(' '));
  writeFileSync(join(EDITIONS, `${date}.json`), `${JSON.stringify(edition, null, 1)}\n`, 'utf8');
  return { saved: true };
}

function shapeProblems(edition: Edition) {
  const problems: string[] = [];
  if (!Array.isArray(edition.top) || edition.top.length === 0) problems.push('An edition needs at least one top story.');
  if (edition.top?.some((s) => !s.id || !s.h || !/^https:\/\//.test(s.u))) problems.push('Each top story needs an id, a headline and an https link.');
  if (!Array.isArray(edition.sections) || !Array.isArray(edition.mustread) || !Array.isArray(edition.trends)) problems.push('The edition lost a section.');
  return problems;
}

async function publish(date: string) {
  const edition = read(date);
  if (edition.top.length > MAX_TOP) throw new Error(`There are ${edition.top.length} top stories. The limit is ${MAX_TOP}.`);
  const file = join(EDITIONS, `${date}.json`);
  const steps: { step: string; ok: boolean; output: string }[] = [];
  const run = async (step: string, script: string) => {
    const result = await node(script, file);
    steps.push({ step, ...result });
    return result.ok;
  };
  if (!(await run('guard', 'guard.ts'))) return { published: false, steps };
  if (needsPriorArt(edition) && !(await run('find projects on GitHub', 'prior-art.ts'))) return { published: false, steps };
  if (!(await run('publish', 'publish.ts'))) return { published: false, steps };
  rememberLinks(read(date));
  return { published: true, steps };
}

function needsPriorArt(edition: Edition) {
  return (edition.ideas ?? []).some((idea) => idea.search?.length && !idea.priorArt);
}

function node(script: string, file: string): Promise<{ ok: boolean; output: string }> {
  return new Promise((done) => {
    const child = spawn(process.execPath, [join(REPO, 'scripts', script), file], { cwd: REPO, env: { ...process.env, ...SETTINGS } });
    let output = '';
    child.stdout.on('data', (chunk) => { output += chunk; });
    child.stderr.on('data', (chunk) => { output += chunk; });
    child.on('close', (code) => done({ ok: code === 0, output: output.trim().slice(-1500) }));
  });
}

function rememberLinks(edition: Edition) {
  const file = join(EDITIONS, 'seen-urls.txt');
  const seen = new Set(existsSync(file) ? readFileSync(file, 'utf8').split(/\s+/).filter(Boolean) : []);
  for (const link of links(edition)) seen.add(link);
  writeFileSync(file, `${[...seen].sort().join('\n')}\n`, 'utf8');
}

function links(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(links);
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, v]) =>
    ['u', 'more', 'd'].includes(key) && typeof v === 'string' && v.startsWith('https://') ? [v] : links(v));
}

function sql() {
  const url = SETTINGS.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is missing in ~/.config/diffofday/neon.env.');
  return neon(url);
}

function settings(file: string): Record<string, string> {
  if (!existsSync(file)) throw new Error(`Settings file ${file} is missing.`);
  const pairs = readFileSync(file, 'utf8').split(/\r?\n/).map((line) => /^([A-Z_]+)=(.*)$/.exec(line.trim())).filter((m) => m !== null);
  return Object.fromEntries(pairs.map((m) => [m[1], m[2].replace(/^(['"])(.*)\1$/, '$2')]));
}

function body(req: IncomingMessage): Promise<Edition> {
  return new Promise((done, fail) => {
    let text = '';
    req.on('data', (chunk) => {
      text += chunk;
      if (text.length > 2_000_000) fail(new Error('The edition is too large.'));
    });
    req.on('end', () => {
      try { done(JSON.parse(text) as Edition); } catch { fail(new Error('The edition is not valid JSON.')); }
    });
  });
}

function send(res: ServerResponse, code: number, data: unknown) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}
