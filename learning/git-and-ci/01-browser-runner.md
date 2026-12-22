# Browser test runner selection

Previous: [CI lesson index](README.md) | Next: [Worktree reconciliation](02-worktree-reconciliation.md).

Source: [CI workflow](../../.github/workflows/ci.yml).

## Before and after

Before: `event-delivery` used `[self-hosted, Linux, X64]`. These labels select
the team's own Linux machine. Its browser installation waited for a sudo
password and failed with `sudo: timed out`.

After: every CI job, including browser acceptance and gateway transport, uses a fresh GitHub-hosted Ubuntu machine:

```yaml
  event-delivery:
    # Playwright installs OS packages; the local runner requires an interactive sudo password.
    runs-on: ubuntu-latest
    timeout-minutes: 15
```

YAML indentation places `runs-on` inside the `event-delivery` job. The value
`ubuntu-latest` selects a GitHub-managed runner with noninteractive package
installation. The latest workflow revision also selects `ubuntu-latest` for the other CI jobs and the reusable gateway workflow. No self-hosted runner is required.

The job installs project dependencies and runs event and socket tests before
installing Chromium, the browser used by the acceptance tests:

```yaml
      - name: Install disposable browser runtime
        run: pnpm exec playwright-core install --with-deps chromium
```

`pnpm exec` runs the project's installed Playwright command. `--with-deps`
installs Linux libraries as well as Chromium. Browser tests come afterward
because they cannot launch Chromium before its runtime is installed. The
PostgreSQL and Valkey services remain disposable CI fixtures, not production data.

## Verification and troubleshooting

Use `gh run view RUN_ID` to check the job result. Success requires both browser
installation and the later acceptance steps to pass; a queued job proves neither.
The original failure was verified from the self-hosted job logs. The replacement
passed full CI on head `9b4d9cd` in run 51001436604. Integration with the latest release is checked again before merge.

This setup depends on hosted runner availability and the account Actions allowance. If moving this job back is needed, first provision
the required browser libraries on that machine and verify unattended browser
installation. Do not remove `--with-deps` until those libraries are confirmed.

Exercise: explain why rerunning an unchanged job cannot fix an interactive sudo
prompt. Which installation step must finish before browser tests can start?
