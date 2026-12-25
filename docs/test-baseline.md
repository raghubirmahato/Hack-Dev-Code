# Test baseline

The full Vitest suite (about 62,000 tests on Windows and 64,000 on Linux) should report no failures other than the known ones below. Item 0.1 of the [autonomy plan](autonomy-plan.md) set up this baseline on 2026-12-04. A failure that is not listed here is a regression.

## Run settings

These settings are part of the baseline; without them, environmental failures hide real ones.

**Windows**

```powershell
$env:TEMP = "$env:LOCALAPPDATA\hackdev-test-tmp"; $env:TMP = $env:TEMP
npx vitest run --reporter=json --outputFile=vitest.json
```

- The temporary folder must be one where your account has Full control. The Windows sandbox tests set a Low integrity label on folders they create, which needs the right to change the owner. A folder under a drive root (for example `D:\tmp`) usually grants only Modify, and about 50 sandbox, PTC and workflow tests then fail with `SetNamedSecurityInfoW failed (Win32 5)`.
- Keep the folder outside `%TEMP%` if that folder holds a stray `package.json` or `node_modules`, which breaks module resolution in child-process tests.

**Linux (Kali VM)**

```sh
export PATH="$HOME/.local/node24/bin:$PATH"   # Node built with TypeScript support
export RES_OPTIONS=use-vc                      # VMware NAT DNS drops repeated UDP lookups
export DSH_COVERAGE_TEST_TIMEOUT_MS=60000      # git-heavy specs exceed the 5 s default on a VM
npx vitest run --maxWorkers=4
```

Without `DSH_COVERAGE_TEST_TIMEOUT_MS`, about 150 worktree and forge tests time out under full-suite load; with it, they pass.

## Known failures

| Tests | Platform | Reason | Remedy |
|---|---|---|---|
| `packages/experimental/environment-ssh*/tests/loader-composition.spec.ts` (6) | Linux | The SSH environment refuses Node older than 24.22.3 (`SshEnvironmentError: Node 24.21.0 … is unsupported`). Kali runs an older Node. Windows excludes these packages (`vitest.config.ts`). | Install Node 24.22.3 or newer. |
| `packages/llm/llm-deepseek/tests/files-upload-cancel.spec.ts` (2) | Both | An unhandled `ReadableStream is already closed` when a Files upload is cancelled right after it starts. Seen on Node 24.18 and 24.21, both older than the 24.22.3 the repository requires. | Re-check on Node 24.22.3 or newer; if it still fails, it is a product bug. |
| `packages/fs/tool-fs-search/tests/exec-host.spec.ts` (12) | Linux | `glob` on an exec host also lists ignored files, which the local search leaves out. Windows skips this file. | Filter ignored files on exec hosts too. |
| `packages/sandbox/sandbox-windows-acl/tests/runner.spec.ts`: the two `CIM: PASS` checks | Windows | The test expects CIM to be available in a confined child only when the caller is elevated. On Windows Insider build 26300 a confined, non-elevated child can still query CIM. | None in the repository; depends on the Windows build. |
| `packages/boot/app-boot/tests/profile-resolution.spec.ts` (2), `packages/boot/hmr/tests/watch-config.spec.ts` (2), `packages/skill/skill-filesystem/tests/skill-filesystem-watcher.spec.ts` (1), `packages/spill/spill-local/tests/spill-local.spec.ts` (1): the symlink and alias cases | Windows | Making a folder through a link fails with `EEXIST` or `ENOENT` on Windows Insider build 26300. A plain Node script fails the same way with symlinks and junctions, without any repository code (2026-12-25). | Judge these on Linux or another Windows build. |
| `packages/client/ui-sidebar-documentpreview/tests/document-preview-license-bundle.client.spec.ts` (1) | Windows | From Git Bash, its `tar` takes `C:` for a host name. | Run the tests from PowerShell. |
| `scripts/generate-typert.spec.ts`: "(linked root)" (1) | Windows | The folder links above. | As above. |

## Flaky under full-suite load

These failed in a full Windows run on 2026-12-05 (some in only one of two runs) but passed when their files were run alone. If one fails again, run its file by itself before treating the failure as a regression.

| Tests | Platform | Symptom |
|---|---|---|
| `packages/ptc-runtime/ptc-runtime-node/tests/runtime.spec.ts`: the cancel tests (4) | Windows | `ENOENT … workspace\entered-loop`: the child program has not reached its loop before the poll gives up. |
| `packages/api/gateway/tests/operator-connect.host.spec.ts`: "does not claim or revoke an API Peer for non-mux WebSocket upgrades" | Windows | Expected 401, got 200. |
| `packages/deliverables/workspace-changes/tests/worktree.spec.ts`: "snapshots the worktree the Session entered" | Windows | One turn's snapshot is missing from the list. |
| `packages/deliverables/workspace-changes/tests/plugin.spec.ts`: "lists oversized and binary captured files" | Windows | `Cannot read properties of undefined (reading 'files')`: the change list was read before the capture finished. |

Upstream's `desktop-rollout.yml` and `desktop-publish.yml` workflows are not part of this fork, so the tests that read them are skipped, not failed.
