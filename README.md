# SpecForge OpenAPI Diff Gate

Zero-dependency GitHub Action that catches breaking **OpenAPI 3.x**, **Swagger 2.0**, and **JSON Schema** changes on every pull request — no Docker pulls, no JVM startup, no spec uploads.

Posts a clean, idempotent Markdown summary comment directly on your pull request with an optional zero-server **`https://specforge.dev/#diff=...`** share link (stored strictly in the URL fragment, never sent to a server) so reviewers can inspect the diff and deterministic mock payload in their browser.

## Quickstart

```yaml
name: OpenAPI Contract Check

on:
  pull_request:

permissions:
  contents: read
  pull-requests: write

jobs:
  contract-diff:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0

      - uses: specforge-dev/openapi-diff-action@v1
        with:
          before: origin/${{ github.base_ref }}:openapi.yaml
          after: openapi.yaml
          fail-on-breaking: "true"
          post-pr-comment: "true"
```

## Features

- **Zero dependencies & sub-second startup:** Runs directly on GitHub's built-in Node 20 runtime — zero `npm install`, zero Docker image pulls.
- **Git ref support built in:** Pass `before: origin/main:openapi.yaml` or any local file path.
- **Idempotent PR comments:** Re-running on new commits updates the existing comment (`<!-- specforge-openapi-diff-action -->`) instead of spamming the PR.
- **Zero-server `#diff=` links:** Generates a browser-local `https://specforge.dev/#diff=...` URL when combined specs fit under 12,000 characters.
- **Asymmetric compatibility rules:** Distinguishes request vs. response breaking changes (`REQUIRED_PARAM_ADDED`, `REQUEST_ENUM_NARROWED`, `RESPONSE_PROP_REMOVED`, `RESPONSE_MADE_NULLABLE`, circular `$ref` chains, and more).

## Inputs

| Input | Required | Default | Description |
| :--- | :--- | :--- | :--- |
| `before` | Yes | — | Baseline spec path or git ref (`origin/main:openapi.yaml`) |
| `after` | No | `openapi.yaml` | Updated OpenAPI 3.x, Swagger 2.0, or JSON Schema path |
| `fail-on-breaking` | No | `"true"` | Exit non-zero when breaking changes are detected |
| `post-pr-comment` | No | `"true"` | Create or update an idempotent PR summary comment |
| `write-step-summary` | No | `"true"` | Append the Markdown report to the job step summary |
| `github-token` | No | `${{ github.token }}` | Token with `pull-requests: write` for PR comments |

## Outputs

| Output | Description |
| :--- | :--- |
| `has-breaking-changes` | `"true"` or `"false"` |
| `breaking-count` | Number of breaking changes |
| `warning-count` | Number of warning-level changes |
| `non-breaking-count` | Number of non-breaking changes |
| `share-url` | Zero-server `https://specforge.dev/#diff=...` link (empty if payload > 12,000 chars) |
| `report-markdown` | Formatted Markdown contract diff table |

## SpecForge Ecosystem

- **Browser Diff Studio (Free, Zero Uploads):** https://specforge.dev/
- **Browser HMAC Webhook Verifier (Polar, Stripe, GitHub, Lemon Squeezy):** https://specforge.dev/tools/hmac-verifier
- **VS Code Extension:** https://marketplace.visualstudio.com/items?itemName=specforge.specforge-openapi-diff
- **Open VSX (Cursor / Windsurf / VSCodium):** https://open-vsx.org/extension/specforge/specforge-openapi-diff
- **SpecForge Pro Pass ($39 one-time — Git HEAD diffs & PR Markdown in IDE):** https://specforge.dev/#pricing
- **Webhook Replay SaaS (Standard Webhooks / Stripe / GitHub):** https://replay.specforge.dev/
- **Standalone CLI (MIT):** https://github.com/specforge-dev/specforge-openapi-cli

## Local Development

```bash
npm test
```

## License

MIT © SpecForge
