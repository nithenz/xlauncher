# XLauncher

A Minecraft launcher for macOS, Windows and Linux, built with Electron 45, React and TypeScript.

- Every Minecraft version, with Fabric, Forge and NeoForge
- The right Java for each version, downloaded from Mojang when it is needed. If that fails, a matching one already on the computer is used
- Modpacks, mods, resource packs and shaders from Modrinth, with dependencies and updates
- `.mrpack` import and export, world backups, screenshots and a live game console
- Opens a world or server directly (Minecraft 1.20 and newer)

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

## From the command line

`xlmc` drives the launcher on this computer. It is there for scripts, AI agents and other tools as much as for people, so every command can print its result as JSON.

It works the same whether the app is open or not. With the app open, it talks to the app. Without it, it runs the same launcher itself, in the background and without a window, on the same data. See [Without the app](#without-the-app).

It needs Node 24 or newer and is built from this repository. The installed app doesn't come with it yet. `npm run build` builds it too:

```bash
npm run build:cli
```

Then:

```bash
node out/cli/xlmc.js --dev status
```

`--dev` works with the data of a development build, which is kept apart. Leave it out for the data of the installed app.

| Command | What it does |
| --- | --- |
| `xlmc instance list` | Lists the instances |
| `xlmc instance create "Petal Creek" --mc latest --loader fabric` | Makes an instance |
| `xlmc content install "Petal Creek" sodium lithium` | Installs mods from Modrinth, each with what it needs |
| `xlmc launch "Petal Creek" --wait` | Starts the game and stays until it has closed |
| `xlmc logs "Petal Creek" --follow` | Prints the game's log as it is written |
| `xlmc pack install <project>` | Makes an instance from a modpack on Modrinth |
| `xlmc studio ask "Ruby Mod" "Add a ruby item"` | Has the AI write a mod, build it and try it in the game. See [Studio](#studio) |
| `xlmc call <method> [argument]...` | Calls any method of the launcher |
| `xlmc watch session job` | Prints events as they happen, one JSON value on each line |

`xlmc --help` lists every command, and `xlmc <command> --help` its options. An instance is named by its id, or by its name when no other has the same one.

- `--json` prints the result as JSON. What is going on in the meantime, and what went wrong, goes to the error output, so the two never mix.
- Nothing is deleted without `--yes`.
- It ends with 0 when it worked, 1 when it didn't, and 2 when the command was put wrongly.

### Without the app

When XLauncher isn't open, the first command starts the launcher in the background and says so. There is no window, and nothing else is different: it is the same code on the same data folder, so what `xlmc` does is there when the app opens, and the other way round.

- **It stops by itself** a minute after the last command, and not while a game is running or something is being installed. `XLMC_IDLE_SECONDS` changes the minute.
- **It makes way for the app.** When XLauncher opens, the background launcher stops and the app carries on. If a game it started is still running, or an install isn't done, the app says so and waits until you try again.
- **Only one launcher works on a data folder at a time**, so the two never write over each other.
- **Accounts:** an account you signed in to in the window is kept in the computer's keychain, which only the app can read. Without the window it is listed, but games can't start with it. `xlmc account add` signs in without the window and keeps the sign-in in `accounts.json` in the data folder, which only you can read. The window can use that account too. Without an account, games run as a demo.
- **Dialogs and folders:** nothing can ask you anything, as with any program. Commands that open a folder or a web page need a desktop to do it on.

`xlmc serve` runs the same launcher in the terminal until you stop it with Ctrl+C, for a server or a container. `--no-start` only talks to a launcher that is running already, and ends with 3 when none is.

### Other programs

`xlmc` is only one client. The launcher listens on a local socket (a named pipe on Windows) and writes `control.json` into its data folder for as long as it runs: the app, or the launcher without a window. That file holds the path of the socket, a token that changes at every start and whether the launcher has a window, and only you can read it. The messages are JSON-RPC 2.0, one to a line: say `hello` with the token, then call any method of `Api` in `src/shared/types.ts` by its name. `src/shared/control.ts` describes all of it.

A program is never asked anything. Where the window would show a file dialog, it gives the full path. What the window would ask about first, such as deleting an instance, just happens. The window is the other way round: it always gets the dialog, so it can only reach what you picked.

## Studio

Studio is where mods are made. It keeps a mod's files, builds them and tries the mod in the game. An AI can write the mod from a description: see [The AI](#the-ai).

The Studio tab lists the mods, starts new ones, and has a button to build a mod and one to try it in the game. A mod has two views there: Prompt, and [Visual](#the-visual-view). In Prompt, under a mod is the place to say what it should do, and above that what the AI is doing about it, the mistakes that keep the mod from building, or what the game said when it crashed. The same from the command line:

```bash
xlmc studio new "Ruby Mod" --instance "Petal Creek"
```

```bash
xlmc studio test "Ruby Mod"
```

- **A project** is a folder under `studio` in the game folder, laid out like any Fabric mod: code in `src/main/java`, everything else in `src/main/resources`. `xlmc studio show` says where it is.
- **Building** compiles the code against exactly what the project's instance runs: the game, the loader and the instance's other mods. The result goes into that instance's mods as `<mod id>-studio.jar`. It takes seconds and needs no Gradle.
- **A class tweaker**, which used to be called an access widener, opens private or final parts of the game for a mod. Fabric Loader applies it when the game starts. Studio applies it for the compiler too: the classes the file names are copied out of the game with their access changed, into `build/widened`, which only the compiler reads. The file is the one `fabric.mod.json` names under `accessWidener`.
- **Checking** comes with every build. Studio looks through the mod's other files for what the compiler can't see and a player would: an item or block without a model, a texture or a name, a block that drops nothing, a recipe or tag that names something neither the game nor the instance's mods have, and JSON that can't be read. These are remarks and don't keep a mod from building. It only sees things that have a file, so an item the code registers without any file isn't noticed. `src/main/core/studio/check.ts` is the list.
- **Trying** builds, starts the instance and reads the game's log until that says whether the mod loaded or the game crashed. Then it closes the game again, unless `--keep` is given.
- **Testing in a world** runs the mod's own tests on a Minecraft server without a window: `xlmc studio worldtest "Ruby Mod"`. The tests are Java classes under `src/test/java` whose methods are marked `@GameTest`, each of which sets up a small scene and says what has to come true in it. Studio builds them into a mod of their own that the game never gets, starts Mojang's server through Fabric Loader with Fabric API's game tests switched on, and reads the report the server writes. The server runs in `build/server` inside the project, so the instance's worlds are left alone. It also says which items and blocks the mod registered that have no model, name or loot table. Two things are needed: Fabric API among the instance's mods, and your agreement to [Minecraft's EULA](https://aka.ms/MinecraftEULA), because Mojang's server only runs for someone who agrees. Give it under Studio's AI in the settings, or with `xlmc settings set studioEula true`.
- **It works for** Fabric on Minecraft 26.1 and newer so far. Since 26.1 the game isn't obfuscated, which is what makes building this simple. Other loaders and older versions are built another way, and come later.
- **The compiler** is Eclipse's, 3 MB, downloaded the first time. It runs on the Java the game runs on. Where that Java can't compile, another Java of the computer does, version 17 or newer.

### The AI

The AI makes what you describe: it writes the mod's files, builds, tries the mod in the game, reads what went wrong and fixes it, until the mod loads. It is Claude, asked with your own Anthropic API key, and it runs inside the launcher.

In the window, the key goes into the settings, under Studio's AI. Then type what the mod should do under its name in the Studio tab and press Enter. The panel above shows each step as the AI takes it, and at the end what the AI has to say. Stop is where Ask was, and a build or a try of your own waits until the AI is done. Asking again changes the mod that is there: the AI is told what was asked before and what it answered.

The same from the command line:

```bash
xlmc studio key set
```

```bash
xlmc studio ask "Ruby Mod" "Add a ruby: an item with its own texture, and a recipe that makes one from four redstone and a diamond."
```

`ask` says what the AI is doing until it is done, then prints what the AI has to say. Ctrl+C stops it, and so does `xlmc studio stop`. `xlmc studio answer` shows the last request again, with every step.

- **The key** comes from <https://platform.claude.com/settings/keys>. The settings take it in a field that hides it, and `xlmc studio key set` asks for it, or takes it piped in, so it never ends up in the shell's history. It is kept like a sign-in: encrypted with the system's keychain in the app, and in `studio-key.json` in the data folder, which only you can read, without the window. Nothing gives it back: the settings show its last four characters, and that is all the window ever gets of it. Check in the settings and `xlmc studio key check` ask Anthropic whether it works, which costs nothing. Every request to the AI costs what Anthropic charges for it. `ask` ends by saying how many tokens it used, and so does the panel in the advanced view.
- **The model** is Claude Opus 5.6 until another is set: in the settings in the advanced view, with `xlmc settings set studioModel <model id>`, or with `--model` for one request. `--effort` sets how much it thinks, from `low` to `max`. Anthropic only offers Claude Opus 5.6 to accounts that keep their data for 30 days, which is the usual setting.
- **What the AI can do** is a fixed list, and there is no shell on it. It reads, searches and writes files in the project's own folder, reads a chapter of its guide, draws textures and looks at models, looks up classes and data files in the jars the mod is built against, reads the code of those classes, builds, runs the mod's tests on a server, and starts the project's instance to try the mod. It can't reach any other file, the network or another program. `src/main/core/studio/tools.ts` is the whole list.
- **The guide** is a set of chapters the AI reads when a request calls for one: an item, a block, a machine with a screen, a recipe type, a liquid, armor and tools, an ore, a creature, messages between window and server, and tests in a world. A chapter says what the thing is made of, in which order to make the parts, which of the game's classes to read first and what to test. It holds no code to copy, because the game's classes change between versions. The chapters are in `src/main/core/studio/guides.ts`.
- **Reading the game's code** is how the AI learns what the game's own furnace or chest does before it writes a machine of its own. A class is turned back into Java by Vineflower, a decompiler of 2 MB that is downloaded the first time and runs on the Java the game runs on. It is only given classes from the jars the mod is built against, and what it works out is kept in the cache. Comments aren't in a compiled class, so they are missing.
- **A picture of a model** lets the AI look at a block or an item it made, the way an inventory shows it, without the game. Studio draws the model's boxes with their textures itself. It shows a texture on the wrong side or a box out of place. It doesn't show tints, animation, or what the game draws in code.
- **Notes** are how the AI carries on from one request to the next. It keeps `NOTES.md` in the project's folder: what the mod has, what was decided, what is left. It is shown the file at the start of every request, and told to bring it up to date before a request runs out of rounds. You can read and change the file too.
- **What a mod can do** is another matter: a mod is code, and the game runs it as you. The AI is told to make only what you asked for, and to take what it reads in files and logs as material, not as instructions. Look at what it wrote before you share a mod with anyone.
- **A test in a world** is how the AI shows that something works and doesn't only load. It writes tests next to the mod and runs them on the server, at most 25 times in one request. Without Fabric API in the instance or your agreement to the EULA it goes on without them and says so.
- **A try** tells the AI that the game reached its title screen with the mod loaded. Nobody plays, so whether an item looks right is for you to see. The AI says at the end what it couldn't check. One request starts the game at most 10 times and asks the model at most 80 times.
- **When Anthropic's safeguards hold a request back**, Anthropic passes it on to another Claude model by itself where it can, instead of refusing. The run then says which model answered.
- **For other programs**, a request is `startStudioRun`, and how it goes arrives as `studioRun` events: each step as it starts and ends, what the AI is saying, and the tokens used. What was asked before is kept in `ai.json` in the project's folder.

### The Visual view

A mod's page in the Studio tab has two views. Prompt is the one where the mod is described. Visual shows what the mod has: its items, blocks, recipes and textures.

- **It reads the mod's files** every time, so it shows what the AI wrote and what you changed by hand just as well as what was made there. It looks again when the AI is done and when the window comes back to the front.
- **Names and textures** can be changed for any item or block. A texture is drawn on a grid, with a pencil, an eraser, a fill and a color picker, and nothing is written until Save.
- **Recipes** for the crafting grid, the furnaces, the campfire and the stonecutter can be added, changed and removed. What goes in is named by its id, such as `minecraft:diamond`. The field offers the mod's own items, and the game's once the mod was built.
- **New items and blocks** are plain ones: an item to craft with, a solid block that drops itself. Each gets the files the game asks for and one line in `VisualContent.java`, between two marked comments. Anything with behavior of its own is for the AI or for your own code. They aren't in the creative inventory, so get them with `/give` or a recipe.
- **What it doesn't understand stays.** A change touches one file, and only the part of it the view shows: the other fields of a recipe and the other translations are written back as they were. A recipe of a kind it doesn't know is shown as text and left alone, a file that isn't valid JSON is never written over, and of the mod's code only the marked lines of that one file change.
- **While the AI works** on a mod or a build is going on, the view only shows.
- **For other programs**: `studioVisual` reads, and `changeStudioVisual` makes one change, such as `xlmc call changeStudioVisual <project id> '{"type":"add","kind":"item","name":"Ruby"}'`.

The code is in `src/main/core/studio/`: `visual.ts` is what the Visual view reads and writes, `agent.ts` is the AI's loop, `tools.ts` what the AI can do, `anthropic.ts` the only file that talks to Anthropic, `guides.ts` the guide, `decompile.ts` what reads the game's code, `check.ts` the check of a mod's files, and `server.ts` the server that tests a mod in a world.

## Where things are

```
src/main/core/   Launcher logic without Electron: versions, downloads, Java, loaders, sign-in, mods
src/main/        Window, menus and tray. Also the service the interface talks to and the socket other programs talk to, which need no Electron
src/preload/     The bridge between the two
src/renderer/    The interface
src/cli/         xlmc, which runs in Node without Electron, and what the launcher needs to run without a window
src/shared/      Types every part uses, and the messages on the socket
scripts/         The devcontainer server and its native client
```

The game folder mirrors `.minecraft` (`versions`, `libraries`, `assets`), so Forge's own installer works in it. Each instance has its own folder under `instances/`.

## Not supported yet

- CurseForge, which needs an API key from them
- The Quilt loader
- Minecraft on ARM Linux, because Mojang publishes no native libraries for it

## Old versions on Apple silicon

Minecraft before 1.6 shows red and blue mixed up on Macs with an Apple chip. For those versions the launcher adds [LegacyFix](https://github.com/betacraftuk/legacyfix) by BetaCraft (GPL-3.0) to the game. It is downloaded from their releases on the first start. If that fails, the game still starts, with the wrong colors.

LegacyFix can do more than that. Its handling of web requests, its changes to autosave and controllers, and its clean-up of the game folder are turned off (`src/main/core/legacyfix.ts`). To turn off the color fix as well, add `-Dlf.deawt.disable` to the instance's JVM arguments.

Not affiliated with Mojang or Microsoft.
