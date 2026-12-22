# XLauncher

Commands, versioning and the project layout are in [README.md](README.md).

## Worktrees

Use these two skills by default, without being asked:

- **`wt`**: load it before changing code or doing anything with worktrees. Code changes are made in a worktree, not in the main checkout.
- **`wt-optimize-disk-usage`**: load it before creating a worktree, and for anything about dependencies or disk space.

Create, list, inspect and remove worktrees only with the `worktree` CLI those skills describe (`wt` is its shell function, for interactive shells). Don't use `git worktree add` or `git worktree remove`, the `EnterWorktree` tool, or `isolation: "worktree"` on agents: they don't set up `.env` or the shared `node_modules`.

`main` has a permanent base worktree in `wt`, also named `main`. Create new worktrees from it, unless the user names another branch or worktree to start from:

```bash
worktree base update main    # fast-forward the base to the latest main
worktree status main         # shows the base's path
cd <base-path> && worktree fork -w <new-branch>
```

- The base is only for creating worktrees. Don't work in it or switch its branch.
- The main checkout (the home repo) isn't on `main`. It holds the `main-3` branch, which the user moves to `main`'s commit by hand, so it can be behind. Don't create worktrees from it, and don't update `main-3` unless asked.

New worktrees should link `node_modules`, not copy it. Link only from an install made for the same operating system, because Electron and the build tools install files for one system only.

Keep the user informed about where the work is:

- **When you set up a worktree**, tell them its name and which branch or worktree it was created from.
- **When you finish working in a new worktree**, tell them its name again and give them the command to jump to it, in its own code block with the real name filled in:

  ```bash
  wt ch <worktree>
  ```

Using the skills by default doesn't approve anything destructive. Removing worktrees, discarding changes and purging dependencies still need an explicit request each time.
