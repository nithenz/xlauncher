# XLauncher

A Minecraft launcher for macOS, Windows and Linux, built with Electron 45, React and TypeScript.

- Every Minecraft version, with Fabric, Forge and NeoForge
- The right Java for each version, downloaded from Mojang when it is needed. If that fails, a matching one already on the computer is used
- Modpacks, mods, resource packs and shaders from Modrinth, with dependencies and updates
- `.mrpack` import and export, world backups, screenshots and a live game console
- Opens a world or server directly (Minecraft 1.20 and newer)
- Hosts servers on your own computer: vanilla, Fabric and Forge, from Minecraft 1.2.5 on, also from a server pack

## Run it

You need Node 24 or newer. With nvm, `nvm install` picks the right one from `.nvmrc`.

```bash
npm install
npm run dev
```

The first start also downloads Electron. Development builds keep their data in `XLauncher Dev`, apart from the installed app.

| Command | What it does |
| --- | --- |
| `npm run dev` | Starts the app and reloads it as you edit |
| `npm test` | Runs the unit tests |
| `npm run dist:mac` | Builds a `.dmg` and `.zip` for Apple silicon and Intel into `release/` |
| `npm run dist:win`, `npm run dist:linux` | Builds the installer, or the AppImage and `.tar.gz` |

Build for macOS on a Mac. Without an Apple developer certificate the app is only signed for local use, so another Mac will warn before opening it.

## Versions

Versions follow `0.1.0-alpha.1`, `0.1.0-alpha.2` and so on until `0.1.0` is ready. Ordinary commits don't change the version. To cut the next alpha, commit everything on `main` and run:

```bash
npm run release:alpha
```

It runs the type check and tests, raises the number in `package.json` and the lockfile, commits that as `Release 0.1.0-alpha.2` and adds the git tag `v0.1.0-alpha.2`. Nothing is pushed. To share it:

```bash
git push --follow-tags
```

When the alphas are done, `npm version 0.1.0 -m "Release %s"` makes the final release, and `npm version 0.2.0-alpha.1 -m "Release %s"` starts the next round.

Settings shows what you are running, and so does the bottom bar if you turn it on there:

| Shown | Meaning |
| --- | --- |
| `0.1.0-alpha.2` | Built from exactly that tag |
| `0.1.0-alpha.2 (ba3a865)` | Built from a later commit |
| `0.1.0-alpha.2 (ba3a865+)` | …with uncommitted changes |

The About window has the full details for a bug report, with a button to copy them. Open it from the app menu, or by clicking the version in the bottom bar.

The commit is read whenever the main process or preload is built. Development builds also show a **native build** ID there. It is made from the built main process and preload, so it changes exactly when that code does, committed or not. The packaged app doesn't need it, because its native code always belongs to its version.

## Code in a devcontainer, window on your computer

The devcontainer does all the building. Your computer only runs Electron, and gets the code through one forwarded port. It works with any branch or worktree, because nothing has to be synced.

1. In the devcontainer, in the worktree you want to run:

   ```bash
   npm run dev:remote
   ```

2. On your computer, forward the port:

   ```bash
   ssh -N -L 5173:127.0.0.1:5173 <devcontainer>
   ```

3. On your computer, in any checkout of this repository (run `npm install` there once):

   ```bash
   npm run dev:native
   ```

Interface changes show up live. When the main process or preload changes, the window restarts by itself. Downloads, Java and Minecraft all run on your computer.

To use another port, set it on both sides: `XL_PORT=5180 npm run dev:remote` and `npm run dev:native -- 5180`.

Both sides print the native build ID, so you can see whether the window runs the latest code. The two scripts can come from different checkouts. If they no longer understand each other, `dev:native` stops and says which side to update.

`dev:native` runs the code it receives, so it only ever connects to `localhost`.

Don't share one `node_modules` folder between the devcontainer and your computer. Electron and the build tools install files for one system only.

## Microsoft sign-in

Without an account Minecraft runs in its own demo mode. To sign in, the launcher needs an Azure client ID that Mojang has approved:

1. In the [Azure portal](https://portal.azure.com), open **Microsoft Entra ID → App registrations → New registration** and choose **Personal Microsoft accounts only**. No redirect address is needed.
2. Under **Authentication**, turn on **Allow public client flows**. In the new view it is on the **Settings** tab. Leave the redirect addresses empty.
3. Ask Mojang to approve the **Application (client) ID** at <https://aka.ms/mce-reviewappid>. Until they do, sign-in stops at the last step with a message saying so.
4. Copy `.env.example` to `.env`, fill in the ID and restart:

   ```bash
   cp .env.example .env
   ```

With `dev:remote`, `.env` belongs in the devcontainer. The ID is built into the app and isn't a secret. Sign-in tokens are encrypted with the system keychain.

## Where things are

```
src/main/core/   Launcher logic without Electron: versions, downloads, Java, loaders, sign-in, mods
src/main/        Window, menus, tray and the service the interface talks to
src/preload/     The bridge between the two
src/renderer/    The interface
src/shared/      Types both sides use
scripts/         The devcontainer server and its native client
```

The game folder mirrors `.minecraft` (`versions`, `libraries`, `assets`), so Forge's own installer works in it. Each instance has its own folder under `instances/`, and each server under `servers/`.

Servers share downloads and Java with the instances. Quitting the launcher stops them, after they have saved their world.

## Not supported yet

- CurseForge, which needs an API key from them
- The Quilt loader
- Servers with NeoForge, and joining a server from outside your network without port forwarding
- Minecraft on ARM Linux, because Mojang publishes no native libraries for it

## Old versions on Apple silicon

Minecraft before 1.6 shows red and blue mixed up on Macs with an Apple chip. For those versions the launcher adds [LegacyFix](https://github.com/betacraftuk/legacyfix) by BetaCraft (GPL-3.0) to the game. It is downloaded from their releases on the first start. If that fails, the game still starts, with the wrong colors.

LegacyFix can do more than that. Its handling of web requests, its changes to autosave and controllers, and its clean-up of the game folder are turned off (`src/main/core/legacyfix.ts`). To turn off the color fix as well, add `-Dlf.deawt.disable` to the instance's JVM arguments.

Not affiliated with Mojang or Microsoft.
