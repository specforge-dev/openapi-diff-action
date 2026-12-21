import { appendFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
import { runCli } from './cli.mjs';

const execFileAsync = promisify(execFile);

export const COMMENT_MARKER = '<!-- specforge-openapi-diff-action -->';
export const MAX_SHARE_PAYLOAD_CHARS = 12000;

export function encodeShareUrl(beforeRaw, afterRaw) {
  const json = JSON.stringify({ b: beforeRaw, a: afterRaw });
  if (json.length > MAX_SHARE_PAYLOAD_CHARS) return '';
  const b64url = Buffer.from(json, 'utf8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
  return `https://specforge.dev/#diff=${b64url}`;
}

export function isGitRefSpec(specArg) {
  if (!specArg || typeof specArg !== 'string') return false;
  // Avoid mistaking Windows drive paths (C:\foo or C:/foo) for git ref:path
  if (/^[A-Za-z]:[\\/]/.test(specArg)) return false;
  const idx = specArg.indexOf(':');
  return idx > 0 && idx < specArg.length - 1;
}

export async function resolveSpecPath(specArg, tempDir, label) {
  if (!isGitRefSpec(specArg)) {
    return { filePath: specArg, raw: await readFile(specArg, 'utf8') };
  }
  const { stdout } = await execFileAsync('git', ['show', specArg], {
    maxBuffer: 10 * 1024 * 1024,
  });
  const ext = path.extname(specArg.slice(specArg.indexOf(':') + 1)) || '.yaml';
  const filePath = path.join(tempDir, `${label}${ext}`);
  await writeFile(filePath, stdout, 'utf8');
  return { filePath, raw: stdout };
}

export function buildPrCommentMarkdown({ beforeArg, afterArg, report, markdown, shareUrl }) {
  const statusLine = report.summary.hasBreakingChanges
    ? `**Status:** \`BREAKING\` (${report.summary.breaking} breaking, ${report.summary.warning} warning, ${report.summary.nonBreaking} non-breaking)`
    : `**Status:** \`COMPATIBLE\` (0 breaking, ${report.summary.warning} warning, ${report.summary.nonBreaking} non-breaking)`;

  const shareBlock = shareUrl
    ? `[Open interactive diff & deterministic mock in browser (zero uploads)](${shareUrl})`
    : `Paste both specs into [specforge.dev](https://specforge.dev/) (100% browser-local, zero uploads)`;

  return [
    COMMENT_MARKER,
    `### SpecForge OpenAPI Contract Diff (\`${beforeArg}\` -> \`${afterArg}\`)`,
    '',
    statusLine,
    '',
    markdown.trim(),
    '',
    shareBlock,
    '',
    '---',
    'Powered by [specforge-dev/openapi-diff-action](https://github.com/specforge-dev/openapi-diff-action) (MIT) · [VS Code / Cursor Pro Pass ($39)](https://specforge.dev/#pricing) · [Webhook Replay SaaS](https://replay.specforge.dev/)',
  ].join('\n');
}

export async function setOutput(name, value) {
  const outputPath = process.env.GITHUB_OUTPUT;
  const text = String(value ?? '');
  if (!outputPath) return;
  if (text.includes('\n')) {
    const delim = `EOF_SPECFORGE_${Date.now()}`;
    await appendFile(outputPath, `${name}<<${delim}\n${text}\n${delim}\n`, 'utf8');
  } else {
    await appendFile(outputPath, `${name}=${text}\n`, 'utf8');
  }
}

export async function upsertPrComment({ repository, prNumber, token, body }) {
  if (!repository || !prNumber || !token) return { posted: false, reason: 'missing context or token' };
  const apiBase = process.env.GITHUB_API_URL || 'https://api.github.com';
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'Content-Type': 'application/json',
    'User-Agent': 'specforge-openapi-diff-action',
  };

  const listUrl = `${apiBase}/repos/${repository}/issues/${prNumber}/comments?per_page=100`;
  const listRes = await fetch(listUrl, { headers });
  if (!listRes.ok) {
    throw new Error(`Failed to list PR comments (HTTP ${listRes.status})`);
  }
  const comments = await listRes.json();
  const existing = Array.isArray(comments)
    ? comments.find((c) => typeof c.body === 'string' && c.body.includes(COMMENT_MARKER))
    : null;

  const targetUrl = existing
    ? `${apiBase}/repos/${repository}/issues/comments/${existing.id}`
    : `${apiBase}/repos/${repository}/issues/${prNumber}/comments`;
  const method = existing ? 'PATCH' : 'POST';

  const saveRes = await fetch(targetUrl, {
    method,
    headers,
    body: JSON.stringify({ body }),
  });
  if (!saveRes.ok) {
    throw new Error(`Failed to ${method} PR comment (HTTP ${saveRes.status})`);
  }
  return { posted: true, updated: Boolean(existing) };
}

function getInput(name, fallback = '') {
  const hyphenKey = `INPUT_${name.toUpperCase()}`;
  const underscoreKey = `INPUT_${name.toUpperCase().replace(/-/g, '_')}`;
  const val = process.env[hyphenKey] ?? process.env[underscoreKey];
  return (val === undefined || val === '' ? fallback : val).trim();
}

export async function runAction() {
  const beforeArg = getInput('before');
  const afterArg = getInput('after', 'openapi.yaml');
  const failOnBreaking = getInput('fail-on-breaking', 'true').toLowerCase() !== 'false';
  const postPrComment = getInput('post-pr-comment', 'true').toLowerCase() !== 'false';
  const writeStepSummary = getInput('write-step-summary', 'true').toLowerCase() !== 'false';
  const token = getInput('github-token', process.env.GITHUB_TOKEN || '');

  if (!beforeArg) {
    console.error('::error::Missing required input: before');
    return 1;
  }

  const tempDir = await mkdtemp(path.join(tmpdir(), 'specforge-diff-'));
  try {
    const before = await resolveSpecPath(beforeArg, tempDir, 'before');
    const after = await resolveSpecPath(afterArg, tempDir, 'after');

    const jsonRes = await runCli(['diff', before.filePath, after.filePath, '--format', 'json']);
    if (jsonRes.exitCode !== 0) {
      console.error(`::error::${jsonRes.stderr.trim() || 'SpecForge diff failed'}`);
      return 1;
    }

    const mdRes = await runCli(['diff', before.filePath, after.filePath, '--format', 'md']);
    if (mdRes.exitCode !== 0) {
      console.error(`::error::${mdRes.stderr.trim() || 'SpecForge markdown generation failed'}`);
      return 1;
    }

    const report = JSON.parse(jsonRes.stdout);
    const shareUrl = encodeShareUrl(before.raw, after.raw);
    const commentBody = buildPrCommentMarkdown({
      beforeArg,
      afterArg,
      report,
      markdown: mdRes.stdout,
      shareUrl,
    });

    await setOutput('has-breaking-changes', String(report.summary.hasBreakingChanges));
    await setOutput('breaking-count', String(report.summary.breaking));
    await setOutput('warning-count', String(report.summary.warning));
    await setOutput('non-breaking-count', String(report.summary.nonBreaking));
    await setOutput('share-url', shareUrl);
    await setOutput('report-markdown', mdRes.stdout.trim());

    if (writeStepSummary && process.env.GITHUB_STEP_SUMMARY) {
      await appendFile(process.env.GITHUB_STEP_SUMMARY, commentBody + '\n', 'utf8');
    }

    if (postPrComment && process.env.GITHUB_EVENT_PATH) {
      try {
        const eventRaw = await readFile(process.env.GITHUB_EVENT_PATH, 'utf8');
        const eventData = JSON.parse(eventRaw);
        const prNumber = eventData?.pull_request?.number;
        if (prNumber && process.env.GITHUB_REPOSITORY) {
          const result = await upsertPrComment({
            repository: process.env.GITHUB_REPOSITORY,
            prNumber,
            token,
            body: commentBody,
          });
          console.log(
            result.posted
              ? `${result.updated ? 'Updated' : 'Posted'} SpecForge diff comment on PR #${prNumber}.`
              : `Skipped PR comment: ${result.reason}`
          );
        }
      } catch (err) {
        console.warn(`::warning::Could not post PR comment: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    console.log(
      `SpecForge Diff: ${report.summary.breaking} breaking, ${report.summary.warning} warning, ${report.summary.nonBreaking} non-breaking`
    );
    if (shareUrl) {
      console.log(`Interactive diff: ${shareUrl}`);
    }

    if (failOnBreaking && report.summary.hasBreakingChanges) {
      console.error(`::error::SpecForge detected ${report.summary.breaking} breaking API contract change(s).`);
      return 1;
    }
    return 0;
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

const isDirect = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isDirect) {
  runAction()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err) => {
      console.error(`::error::${err instanceof Error ? err.message : String(err)}`);
      process.exitCode = 1;
    });
}
