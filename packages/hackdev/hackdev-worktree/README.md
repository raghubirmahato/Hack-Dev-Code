---
description: "Git worktrees for Hack Dev Code builders handled in host code: create from the workspace's current state, merge back three ways with git merge-tree, and remove."
kind: "package-library"
---

# @hackdevcode/dsh-hackdev-worktree

## Summary

When a Hack Dev Code mission or swarm isolates its builders (`builderIsolation: worktree`), each builder works in its own git worktree. This library does that work in host code, so no agent spends a turn typing git commands. It is a library, not a Cordis plugin; [`dsh-tool-hackdev`](../tool-hackdev/README.md) passes its operations to the workflow engine as host functions, and the mission scripts call them as `host(name, input)`.

## Use this package

- **`addWorktree(root, path)`** creates a detached worktree at `path`, which must be inside `.hackdev/worktrees/`. It holds HEAD plus the workspace's tracked changes (staged or not) and its untracked, not ignored files, except `.hackdev/`. That state is committed inside the worktree as its base. A workspace that is not a git repository with a commit answers `created: false` with the reason; a partial worktree is removed.
- **`mergeWorktree(root, path)`** commits the task's result in the worktree, snapshots the main workspace as it is now through a temporary index, and runs `git merge-tree --write-tree` with the worktree's base as the merge base. A clean result is written into the main working tree file by file (through a temporary index, so line-ending and other checkout filters apply), files the task deleted are deleted, and the worktree is removed. A conflict, or a merge that fails, changes nothing in the main workspace and keeps the worktree, answering `merged: false` with the conflicting files.
- **Kept worktrees.** `addWorktree(root, path, { branch })` puts the worktree on a branch under `hackdev/` instead of a detached HEAD. `mergeWorktree(root, path, signal, { keep: true })` leaves the worktree after a clean merge, reset to exactly what the main workspace now holds. `syncWorktree(root, path)` brings the main workspace's current state into a kept worktree with a three-way merge that keeps the worktree's own unmerged changes; a conflict changes nothing and lists the files. Each worktree measures its changes from its own `refs/worktree/hackdev-base` ref, moved by every merge and sync.
- **`removeWorktree(root, path)`** removes the worktree, by git or by deleting the folder and pruning, and deletes its branch when it is under `hackdev/`.
- **`worktreeHostFunctions(workspace)`** wraps them as workflow host functions: `worktree.add` (`{ path, branch? }`), `worktree.merge` (`{ path, keep? }`), `worktree.sync` and `worktree.remove` (`{ path }`).

The main workspace's index, HEAD and checked-out branch are never changed; the only branches created are the `hackdev/` ones kept worktrees ask for, and they are deleted with their worktree. Bookkeeping commits of detached worktrees are on no branch and are collected by git's garbage collection.

## Model Experience

Indirectly, through the mission scripts, which tell each member where its worktree is, and a merge resolver agent that starts only when a merge does not finish.

#### KV Cache effect

Independent: the package registers no prompt or tool content, so it never alters a request prefix.

## Known Limitations and Deferred Work

- Ignored files a builder creates in its worktree (build output, installed packages) are not merged, like any other change git ignores.
- Merges are serialized by the mission scripts; two callers merging into one workspace at once are not coordinated here.
- Requires git 2.40 or later for `merge-tree --merge-base`.
