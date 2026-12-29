[简体中文](README.md) · [Release notes](CHANGELOG.md) · [Downloads](https://github.com/HarleenDance/argus-ai/releases/latest)

# Argus AI

Self-hosted code review and delivery tracking for developers and small teams. Paste a Git diff, inspect line-level findings, and export a Markdown report. Teams can connect requirements to test results, review decisions and GitHub Actions runs. The interface and detailed guides are primarily in Chinese.

![A local review of the built-in SQL example with one finding and zero model tokens](docs/guide-images/review.png)

## Review a local project

[Windows x64 installer (v0.60.1)](https://github.com/HarleenDance/argus-ai/releases/download/v0.60.1/Argus-AI-Setup-0.60.1-x64.exe) · [1080p Walkthrough Video (zh-CN)](https://github.com/HarleenDance/argus-ai/releases/download/v0.60.1/Argus-AI-Tutorial-zh-CN-0.60.1.mp4) · [SHA-256 checksums](https://github.com/HarleenDance/argus-ai/releases/download/v0.60.1/SHA256SUMS.txt) · [Install guide in Chinese](docs/windows-install.md)

Windows v0.60.1 adds a visual Git merge conflict resolver inside the AI workspace (branch merge, auto-detected conflict files, Monaco colored conflict highlights, one-click Accept Current / Incoming / Both / AI Smart Merge, and one-click stage + complete merge), alongside grouped agents, sandbox approval modes, zero-setup embedded terminal, 30-day DPAPI cached login, and neural voice transcription.

The unsigned Windows build includes Python and SQLite. Register locally, then choose **Quality workspace → Code graph → Local folder**. Select up to 20 source files (500 KB total), load a patch from the same root and inspect callers. Review submission is separate and may incur model charges. The desktop build disables sandbox execution and WebSocket terminals. Uninstalling preserves the local profile.

[Public benchmark](benchmarks/README.md) · [Results](benchmarks/baseline.json). Static rules flagged 9 of 16 risky changes and 4 of 16 controls. Eight additional probes replay caller analysis on a frozen public source snapshot. These small development fixtures measure regression behavior only. No model calls were made.

## Try the boundary case

[Download the offline demo](https://github.com/HarleenDance/argus-ai/releases/download/v0.59.0/Argus-AI-Demo-0.59.0.html) and open it in a browser. Switch to English, test age 18, then apply the sample patch. Both reviewers are simulated. The example computes the test results in your browser without sending code or calling a model.

In a running instance, visit **/try** or choose **English** at sign-in. Open **Quality workspace → Validation lab** to import selected GitHub files at a pinned commit, test boundary cases, check mutations and API changes, verify multi-file Python patches or compare review configurations. Experiments can resume from saved steps. [Setup and limitations](docs/validation-lab.md) are available in Chinese. The sign-in page, navigation and quality workspace are bilingual. Other detail pages and server messages are primarily Chinese.

## What should I retest after a one-line change?

Open the quality workspace and load the [order example](examples/verification). Follow the caller from the changed function to its HTTP endpoint and a proposed regression test. Static analysis labels name matches and reports snapshot mismatches. The requirements matrix places candidate implementation and test snippets side by side for inspection before an optional model call.

![A local order example with a caller, an endpoint and a test](docs/guide-images/engineering.png)

For a single Python file, reproduce the failure and check the patch in Docker or a separate runner. Existing tests must pass on both versions before an approved patch can automatically close the issue. You can also opt into personal defect recall, price-aware routing and dual reviews for selected GitHub repositories. Replay a report without a model call or run the same diff through another provider in a separate report. [Setup, limits and examples in Chinese](docs/engineering.md).

## What if both reviewers missed the same issue?

With no findings to compare, agreement is undefined. Opt into evidence review to sample reports with no detected disagreement, including empty reports. The default sample rate is 10%. Confirmed misses tighten checks for the same account and repository for 30 days. [Download the interactive walkthrough in Chinese](https://github.com/HarleenDance/argus-ai/releases/download/v0.35.0/Argus-AI-Consensus-0.35.0.html).

## Why did the reviewer withdraw a finding?

The diff calls `average(orders)`. A second reviewer disagrees about the empty-list risk. With optional verification enabled, Argus looks up the function in a selected workspace folder and cites the guard in `stats.py`. You can inspect the code, the decision and the added usage.

![A local demonstration with two simulated reviewers and a real workspace lookup](docs/guide-images/review-verification.png)

*The screenshot uses scripted model responses and illustrative usage. Verification is opt-in. Only enable it for code you can share with both model providers.*

[Verification guide (Chinese)](docs/verification.md) · [Sample project](examples/verification/orders) · [Example diff](examples/verification/changes.diff)

## Run locally

Install Git, Python 3.10+ and Docker with Compose v2. From a clean checkout, run the following commands.

```sh
git clone https://github.com/HarleenDance/argus-ai.git
cd argus-ai
python3 scripts/init_env.py
docker compose up --build -d
docker compose ps
```

On Windows, use `python` instead of `python3`. The setup script creates a local `.env` with unique secrets and refuses to overwrite existing settings. Keep it with your database backup. Open [the app](http://127.0.0.1:8080) once [the health endpoint](http://127.0.0.1:8080/api/health) returns `"db":"connected"`. The first registered account becomes an administrator. Access is bound to loopback by default.

## Try a review without a key

1. Register with **注册**. Open **审查报告** (reports) and click **新建审查** (new review).
2. Choose **SQL 注入示例** and click **开始 AI 审查**. The built-in rules flag a query in `app/db/users.py` for human review. Compare the result with **干净代码示例**, the pagination example.
3. To review your own changes, inspect and sanitize the output of `git diff --cached` before submitting it. Check the report for ignored files and truncation.

## Optional integrations

- Configure an OpenAI-compatible provider for model-assisted reviews, test drafts and multi-file proposals. Selected code and context may be sent to the provider. Check retention and costs before connecting a private repository.
- Use [project settings](docs/team-integrations.md) to bind a branch and workflow, collect evidence and request another review when the run changes.
- Python execution is disabled in Compose. Configure an isolated runner before using generated tests. SSH commands can affect real hosts. The deployment view provides a rehearsal or manifest check. Use your release system for production changes.

See [development instructions](CONTRIBUTING.md), [configuration and API reference](docs/reference.md) and [third-party notices](docs/third-party.md). Please keep credentials and proprietary source out of public issues.
