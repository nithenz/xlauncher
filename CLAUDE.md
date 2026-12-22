# XLauncher

Commands, versioning and the project layout are in [README.md](README.md).

## Worktrees

Use these two skills by default, without being asked:

- **`wt`**: load it before changing code or doing anything with worktrees. Code changes are made in a worktree, not in the main checkout.
- **`wt-optimize-disk-usage`**: load it before creating a worktree, and for anything about dependencies or disk space.

Create, list, inspect and remove worktrees only with the `worktree` CLI those skills describe (`wt` is its shell function, for interactive shells). Don't use `git worktree add` or `git worktree remove`, the `EnterWorktree` tool, or `isolation: "worktree"` on agents: they don't set up `.env` or the shared `node_modules`.

New worktrees should link `node_modules`, not copy it. Link only from an install made for the same operating system, because Electron and the build tools install files for one system only.

Using the skills by default doesn't approve anything destructive. Removing worktrees, discarding changes and purging dependencies still need an explicit request each time.
