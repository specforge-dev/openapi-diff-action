import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  COMMENT_MARKER,
  buildPrCommentMarkdown,
  encodeShareUrl,
  isGitRefSpec,
  runAction,
} from '../dist/index.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

test('isGitRefSpec distinguishes git refs from Windows drive paths and local files', () => {
  assert.equal(isGitRefSpec('origin/main:openapi.yaml'), true);
  assert.equal(isGitRefSpec('HEAD~1:docs/api.json'), true);
  assert.equal(isGitRefSpec('C:\\repo\\openapi.yaml'), false);
  assert.equal(isGitRefSpec('C:/repo/openapi.yaml'), false);
  assert.equal(isGitRefSpec('./openapi.yaml'), false);
});

test('encodeShareUrl round-trips base64url payloads and caps at 12,000 chars', () => {
  const url = encodeShareUrl('before: 1', 'after: 2');
  assert.ok(url.startsWith('https://specforge.dev/#diff='));
  const raw = url.split('#diff=')[1].replace(/-/g, '+').replace(/_/g, '/');
  const padded = raw + '='.repeat((4 - (raw.length % 4)) % 4);
  const decoded = JSON.parse(Buffer.from(padded, 'base64').toString('utf8'));
  assert.deepEqual(decoded, { b: 'before: 1', a: 'after: 2' });
  assert.equal(encodeShareUrl('a'.repeat(13000), 'b'), '');
});

test('runAction detects breaking changes, emits outputs, writes step summary, and respects fail-on-breaking', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'sf-action-test-'));
  const outputsFile = path.join(dir, 'outputs.txt');
  const summaryFile = path.join(dir, 'summary.md');

  const prevEnv = { ...process.env };
  try {
    process.env.INPUT_BEFORE = path.join(repoRoot, 'examples/before.yaml');
    process.env.INPUT_AFTER = path.join(repoRoot, 'examples/after.yaml');
    process.env.INPUT_FAIL_ON_BREAKING = 'true';
    process.env.INPUT_POST_PR_COMMENT = 'false';
    process.env.INPUT_WRITE_STEP_SUMMARY = 'true';
    process.env.GITHUB_OUTPUT = outputsFile;
    process.env.GITHUB_STEP_SUMMARY = summaryFile;

    const failCode = await runAction();
    assert.equal(failCode, 1, 'Expected exit code 1 when breaking changes exist and fail-on-breaking=true');

    const outputs = await readFile(outputsFile, 'utf8');
    assert.match(outputs, /has-breaking-changes=true/);
    assert.match(outputs, /breaking-count=1/);
    assert.match(outputs, /share-url=https:\/\/specforge\.dev\/#diff=/);

    const summary = await readFile(summaryFile, 'utf8');
    assert.ok(summary.includes(COMMENT_MARKER));
    assert.ok(summary.includes('Open interactive diff & deterministic mock in browser'));
    assert.ok(summary.includes('https://specforge.dev/#pricing'));
    assert.ok(summary.includes('https://replay.specforge.dev/'));

    process.env['INPUT_FAIL-ON-BREAKING'] = 'false';
    const warnOnlyCode = await runAction();
    assert.equal(warnOnlyCode, 0, 'Expected exit code 0 when fail-on-breaking=false (hyphenated GitHub Actions env key)');

    const identical = path.join(dir, 'same.yaml');
    await writeFile(identical, await readFile(path.join(repoRoot, 'examples/before.yaml'), 'utf8'));
    process.env.INPUT_BEFORE = identical;
    process.env.INPUT_AFTER = identical;
    process.env['INPUT_FAIL-ON-BREAKING'] = 'true';
    const passCode = await runAction();
    assert.equal(passCode, 0, 'Expected exit code 0 when specs are identical');
  } finally {
    process.env = prevEnv;
    await rm(dir, { recursive: true, force: true });
  }
});

test('buildPrCommentMarkdown falls back cleanly when shareUrl is empty', () => {
  const md = buildPrCommentMarkdown({
    beforeArg: 'main.yaml',
    afterArg: 'pr.yaml',
    report: { summary: { hasBreakingChanges: false, breaking: 0, warning: 0, nonBreaking: 1 } },
    markdown: '| Severity | Code |\n| --- | --- |',
    shareUrl: '',
  });
  assert.ok(md.includes('COMPATIBLE'));
  assert.ok(md.includes('Paste both specs into [specforge.dev](https://specforge.dev/)'));
});
