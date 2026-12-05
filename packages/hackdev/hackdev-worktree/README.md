---
description: "Git worktrees for Hack Dev Code builders handled in host code: create from the workspace's current state, merge back three ways with git merge-tree, and remove."
kind: "package-library"
---

# @hackdevcode/dsh-hackdev-worktree

## Summary

When a Hack Dev Code mission or swarm isolates its builders (`builderIsolation: worktree`), each builder works in its own git worktree. This library does that work in host code, so no agent spends a turn typing git commands. It is a library, not a Cordis plugin; [`dsh-tool-hackdev`](../tool-hackdev/README.md) passes its operations to the workflow engine as host functions, and the mission scripts call them as `host('worktree.add' | 'worktree.merge' | 'worktree.remove', { path })`.

## Use this package

- **`addWorktree(root, path)`** creates a detached worktree at `path`, which must be inside `.hackdev/worktrees/`. It holds HEAD plus the workspace's tracked changes (staged or not) and its untracked, not ignored files, except `.hackdev/`. That state is committed inside the worktree as its base. A workspace that is not a git repository with a commit answers `created: false` with the reason; a partial worktree is removed.
- **`mergeWorktree(root, path)`** commits the task's result in the worktree, snapshots the main workspace as it is now through a temporary index, and runs `git merge-tree --write-tree` with the worktree's base as the merge base. A clean result is written into the main working tree file by file (through a temporary index, so line-ending and other checkout filters apply), files the task deleted are deleted, and the worktree is removed. A conflict, or a merge that fails, changes nothing in the main workspace and keeps the worktree, answering `merged: false` with the conflicting files.
- **`removeWorktree(root, path)`** removes the worktree, by git or by deleting the folder and pruning.
- **`worktreeHostFunctions(workspace)`** wraps the three as workflow host functions.

The main workspace's index, HEAD and branches are never changed. The worktree's own bookkeeping commits are on no branch and are collected by git's garbage collection.

## Model Experience

None directly: no tool, prompt or result text. Members are told where their worktree is by the mission scripts, and a merge resolver agent starts only when a merge does not finish.

## Known Limitations and Deferred Work

- Ignored files a builder creates in its worktree (build output, installed packages) are not merged, like any other change git ignores.
- Merges are serialized by the mission scripts; two callers merging into one workspace at once are not coordinated here.
- Requires git 2.40 or later for `merge-tree --merge-base`.
