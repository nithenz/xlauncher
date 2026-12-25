/**
 * Chapters the AI in Studio reads when a request calls for one: what a machine, a recipe type or a
 * mob is made of, in which order to make the parts, which of the game's own classes to read first,
 * and what to test.
 *
 * A chapter holds no code to copy. Minecraft's classes change from version to version, so each one
 * says what to read in the game the mod is built against, and names what has tripped mods up. The
 * names of classes are Mojang's own, as the game has them since 26.1. One that has moved is found
 * with search_game by its last name.
 */

export interface Chapter {
  /** What it is about, in a line, for the list of chapters. */
  about: string;
  text: string;
}

const READ_FIRST = 'Names and signatures below are where to look, not what to type. Read each class in this version with read_game or read_game_code before you use it.';

export const CHAPTERS: Record<string, Chapter> = {
  item: {
    about: 'An item, and every file it needs to look and read right',
    text: `# An item

${READ_FIRST}

An item is one registration in code and five files. Leaving one out doesn't crash anything: the item is just a purple and black square, or goes by a name like item.ruby.ruby.

1. Code. Read how net.minecraft.world.item.Items registers a plain item such as the stick, and do the same with Registry.register on BuiltInRegistries.ITEM. Recent versions want the item's id set on its Item.Properties before the item is made, and crash with "Item id not set" without it. Register from the mod's initializer, not from a static field of a class nothing loads.
2. assets/<mod id>/items/<name>.json, the item's definition. It names the model. Copy the shape of assets/minecraft/items/stick.json.
3. assets/<mod id>/models/item/<name>.json. For a flat item the parent is minecraft:item/generated and layer0 is the texture. A tool held like a sword uses minecraft:item/handheld.
4. assets/<mod id>/textures/item/<name>.png, 16 by 16, drawn with draw_texture.
5. "item.<mod id>.<name>" in assets/<mod id>/lang/en_us.json.
6. A way to get it: a recipe under data/<mod id>/recipe/, copied in shape from one of the game's under data/minecraft/recipe/, and a place in a creative tab. With Fabric API that is ItemGroupEvents.modifyEntriesEvent for one of the game's tabs. Without Fabric API the item is still there with /give.

A build remarks on files 2 to 5 when they are missing or point at nothing. test_in_world lists what the mod registered and has no files for.`,
  },

  block: {
    about: 'A block with its item, its drops and the tool that mines it',
    text: `# A block

${READ_FIRST}

A block is two registrations and eight files.

1. Code. Read how net.minecraft.world.level.block.Blocks registers a plain block such as the block of iron: the BlockBehaviour.Properties it starts from, and that the block's id is set on them before the block is made. Then register a BlockItem for it the way net.minecraft.world.item.Items does for a block, so the player can hold and place it.
2. assets/<mod id>/blockstates/<name>.json: which model each state shows. A block without states has one variant, "".
3. assets/<mod id>/models/block/<name>.json. A cube with one texture has the parent minecraft:block/cube_all.
4. assets/<mod id>/textures/block/<name>.png.
5. assets/<mod id>/items/<name>.json, the definition of the block's item, whose model is the block's model.
6. "block.<mod id>.<name>" in lang/en_us.json. The item uses the same name.
7. data/<mod id>/loot_table/blocks/<name>.json. Without it the block drops nothing. Copy data/minecraft/loot_table/blocks/iron_block.json for a block that drops itself.
8. Tags, in data/minecraft/tags/block/: mineable/pickaxe (or axe, shovel, hoe) so the right tool is fast, and needs_stone_tool, needs_iron_tool or needs_diamond_tool when Properties say requiresCorrectToolForDrops. A block with that property and no mineable tag never drops anything.

A block that isn't a full cube, such as a lamp or a pipe, needs its shape in code (getShape) and, when parts of its texture are see-through, a render layer set from the client entry point. Read how the game does it for glass or a lantern.

Test in a world: place the block with the helper, break it as the game would, and check that the item lies there.`,
  },

  machine: {
    about: 'A block that holds items and works on them over time, with a screen: furnace, crusher, generator',
    text: `# A machine with a screen

${READ_FIRST}

A machine is about a dozen parts that have to name each other correctly. The game's furnace is the model for all of them, so read it before you write anything: AbstractFurnaceBlock, AbstractFurnaceBlockEntity, AbstractFurnaceMenu, and on the window's side AbstractFurnaceScreen. Read the code, not only the outline. Most of what goes wrong in a machine is in how these four talk to each other.

Make the parts in this order, and build after each:

1. The block. It extends BaseEntityBlock. It makes its block entity (newBlockEntity), hands the game a ticker for the server side only (getTicker), opens the menu when used, and drops its contents when broken. Check what getRenderShape answers in BaseEntityBlock in this version: where it says invisible, the block needs it overridden to show its model.
2. The block entity. It holds the slots, the progress and what is saved. Read how the furnace saves and loads, because the methods for that have changed more than once. Call setChanged whenever something that is saved changes, or the world forgets it. The ticking method is static and takes the level, position, state and the block entity.
3. The block entity type, registered on BuiltInRegistries.BLOCK_ENTITY_TYPE. The game's own way of making one isn't open to mods in recent versions. Fabric API has a builder for it: find it with search_game "block entity type builder".
4. The menu. It extends AbstractContainerMenu, and adds the machine's slots and the player's 36. Numbers the screen shows, such as progress, travel through a ContainerData with addDataSlots: read how the furnace does it. quickMoveStack decides what shift-click does. Write it after the furnace's, and make sure it returns an empty stack when nothing moved, or the game loops forever.
5. The menu type, registered on BuiltInRegistries.MENU. Read how MenuType registers the furnace's.
6. The screen, in src/client/java. It extends AbstractContainerScreen and draws the background texture and the progress arrow. Read AbstractFurnaceScreen for how drawing is done in this version, which has changed often. Tie the screen to the menu type from the client entry point with MenuScreens.register.
7. The files of a block (read the chapter "block"), and the background texture, 256 by 256, under assets/<mod id>/textures/gui/container/.
8. What it makes. For fixed recipes of its own, read the chapter "recipe_type". To reuse the game's smelting recipes, look them up the way the furnace does.

Sides: the block entity, the menu and the recipes run on the server. Only the screen is the window's. Code under src/main/java can't name a class of the window, and a server crashes when it does.

Test in a world, before the try in the game: place the machine, put the input into the block entity's slot, let enough ticks pass with the helper, and check the output slot. A second test: put items in, break the block, check that they lie there. A third: fill the output slot and check that the machine stops instead of destroying items.

Say at the end that the screen's look is for the player to check, because nothing here can see it.`,
  },

  recipe_type: {
    about: 'A kind of recipe of the mod\'s own, read from data files, for a machine to look up',
    text: `# A recipe type of your own

${READ_FIRST}

A recipe type lets a machine's recipes be data files, so a pack or another mod can add more. The game's smelting is the model: read AbstractCookingRecipe, SmeltingRecipe and the serializer they use, and data/minecraft/recipe/iron_ingot_from_smelting_iron_ore.json for what a file looks like.

1. The input: a small class that implements RecipeInput and holds what the machine offers the recipe, usually one or two item stacks.
2. The recipe: a class that implements Recipe of that input. It answers whether it matches an input, and what it makes. Recent versions also ask for its serializer, its type, how it is placed (placementInfo) and where the recipe book lists it. Read what SmeltingRecipe answers for each, and answer the same way.
3. The serializer: how the recipe is read from JSON and sent, as a MapCodec and a StreamCodec. Read the one for cooking recipes. Register it on BuiltInRegistries.RECIPE_SERIALIZER.
4. The type, registered on BuiltInRegistries.RECIPE_TYPE. It is little more than a name.
5. The files: data/<mod id>/recipe/<name>.json with "type": "<mod id>:<type name>". An ingredient is written the way the game's own files write one in this version.
6. The lookup, in the machine: read how AbstractFurnaceBlockEntity finds its recipe, including the object it keeps to remember the last match (RecipeManager.createCheck), and do the same with your type.

Recipes live on the server. In recent versions the window isn't sent them, so a screen can't look one up. What the screen needs to know, such as how far the work is, goes through the menu.

A recipe file the game can't read is left out with an error in the log, and nothing crashes. test_in_world shows those lines. Test in a world: put the input of each recipe into the machine and check for its output.`,
  },

  fluid: {
    about: 'A liquid with its block and bucket',
    text: `# A liquid

${READ_FIRST}

A liquid is five things registered together, and the game's water shows all of them: read WaterFluid, FlowingFluid, the registrations of water in Fluids, the water block in Blocks (a LiquidBlock) and the water bucket in Items (a BucketItem).

1. Two fluids, a still one and a flowing one, both subclasses of your own subclass of FlowingFluid. They name each other, the block and the bucket. Register both on BuiltInRegistries.FLUID.
2. The block: a LiquidBlock made with the still fluid. It needs block states, but no model of its own.
3. The bucket: a BucketItem made with the still fluid, with the empty bucket as what remains after crafting, and with the files of an item.
4. How it looks: textures for still and flowing, under assets/<mod id>/textures/block/, and a registration from the client entry point that tells the game to draw the fluid with them. That registration is Fabric API's: search_game "fluid render handler". The flowing texture is animated, which needs a .png.mcmeta beside it: copy assets/minecraft/textures/block/water_flow.png.mcmeta.
5. Tags: data/minecraft/tags/fluid/water.json makes it behave like water for swimming and drowning. Leave it out for something that shouldn't.

The names for the block and the bucket go into lang/en_us.json. Whether it flows and looks right is for the player to see. Test in a world: place the source block, let ticks pass, and check that the block next to it holds the flowing fluid.

For machines and pipes that hold a liquid, Fabric API has a transfer API with tanks and transactions: search_game "fluid storage" and read what it offers before you write a tank of your own.`,
  },

  armor_and_tools: {
    about: 'A material with its armor set and tools',
    text: `# Armor and tools

${READ_FIRST}

Recent versions make armor and tools out of plain items with the right properties, not out of classes of their own. Read how Items registers the diamond sword, pickaxe and chestplate, and follow each call into Item.Properties.

Tools:
1. A ToolMaterial of your own: read ToolMaterial for what it holds, which is durability, speed, damage, how well it enchants, the tag of blocks it can't mine and the tag of items that repair it.
2. Each tool is an item whose properties were given the material: read Item.Properties for the methods that make a sword, a pickaxe, an axe, a shovel and a hoe.
3. The tags that make them work: the repair tag under data/<mod id>/tags/item/, and the game's own item tags for swords, pickaxes and the rest under data/minecraft/tags/item/, which enchanting goes by.
4. Models with the parent minecraft:item/handheld, so they are held like tools.

Armor:
1. An ArmorMaterial of your own: read ArmorMaterial and ArmorMaterials. It names an equipment asset, which is how the game finds what the armor looks like when worn.
2. assets/<mod id>/equipment/<name>.json for that asset: copy assets/minecraft/equipment/diamond.json. It names two textures: textures/entity/equipment/humanoid/<name>.png for helmet, chestplate and boots, and textures/entity/equipment/humanoid_leggings/<name>.png. Both are 64 by 32 and laid out like the game's own, so read one of the game's with read_game before you draw.
3. Four items, each with properties that were given the material and the piece it is.
4. Item tags under data/minecraft/tags/item/ for head, chest, leg and foot armor, and trimmable_armor if it should take trims.

Each item also needs the files of an item (read the chapter "item"). How armor looks when worn is for the player to check.`,
  },

  ore: {
    about: 'An ore that generates in the world, with its drops',
    text: `# An ore in the world

${READ_FIRST}

The ore is a block. Where it generates is data, plus one line of code that adds it to biomes.

1. The blocks: the ore, and a deepslate one if it reaches below zero. Read the chapter "block". Give them requiresCorrectToolForDrops, and the tags mineable/pickaxe and the needs_..._tool tag that fits.
2. Drops: copy data/minecraft/loot_table/blocks/iron_ore.json, which drops the raw item, more with Fortune, and the block itself with Silk Touch.
3. data/<mod id>/worldgen/configured_feature/<name>.json: what is placed. Copy the shape of data/minecraft/worldgen/configured_feature/ore_iron.json. It lists which block replaces stone and which replaces deepslate, and how big a vein is.
4. data/<mod id>/worldgen/placed_feature/<name>.json: how many veins per chunk and at which heights. Copy data/minecraft/worldgen/placed_feature/ore_iron_middle.json.
5. Adding it to biomes. With Fabric API this is one call from the mod's initializer: search_game "biome modifications", and add the placed feature to the overworld's biomes at the step for underground ores. Without Fabric API it takes a file for every biome, which isn't worth it: say that Fabric API is needed.
6. Smelting and blasting recipes for the raw item and the ore, copied in shape from iron's.

A mistake in the worldgen files keeps a world from being made, and the log names the file. Test in a world: break the ore with the right tool and check for the raw item, and with the wrong tool and check for nothing. Whether veins turn up where they should is for the player to see in a new world.`,
  },

  mob: {
    about: 'A creature: its type, attributes, behavior, spawning and how it is drawn',
    text: `# A creature

${READ_FIRST}

Read one of the game's that is close to what is asked for, all the way through: the pig for a tame animal, the zombie for a monster. Make the new one a small change of it.

1. The entity class, extending the closest class of the game. It sets up its goals, which are what it does.
2. The entity type, registered on BuiltInRegistries.ENTITY_TYPE. Read how EntityType registers the pig: the builder, the size, and that recent versions want the type's id when it is built.
3. Its attributes, such as health and speed. The game crashes when a creature without them is spawned. Fabric API registers them: search_game "default attribute registry".
4. How it is drawn, in src/client/java, registered from the client entry point. You can't make a model in a modelling program. Use one of the game's models with a texture of your own: read the game's renderer for the creature you started from, and how recent versions split drawing into a render state that is filled first and drawn after.
5. The texture, under assets/<mod id>/textures/entity/, laid out exactly like the game's for that model. Read the game's texture with read_game before you draw.
6. A spawn egg, which is an item: read how Items makes one.
7. Where it spawns: Fabric API's biome modifications add it to biomes, as for an ore.
8. What it drops: data/<mod id>/loot_table/entities/<name>.json.
9. Its name: "entity.<mod id>.<name>" in lang/en_us.json.

Test in a world: spawn it with the helper and check that it is there, then that it is gone and its drop lies there after it was killed. How it looks and moves is for the player to see.`,
  },

  messages: {
    about: 'Sending something between the window and the server, such as a button press in a screen',
    text: `# Messages between the window and the server

${READ_FIRST}

The window and the server are two programs, even in a single-player world. A button in a screen can't change the world: it sends a message, and the server changes it. Most of what a screen shows doesn't need a message of its own. Slots and the numbers of a menu already travel by themselves (read the chapter "machine"). Write a message for what is left: a button, a mode switch, a text field.

With Fabric API:
1. The message: a record that implements CustomPacketPayload, with a type that carries its id and a StreamCodec that writes and reads it. Read one of the game's small payloads for the shape.
2. Say that it exists, on both sides, from the mod's initializer: search_game "payload type registry". There is one list for messages to the server and one for messages to the window.
3. Receive it. On the server: search_game "server play networking" and register a receiver from the mod's initializer. In the window, from the client entry point, with the client's counterpart.
4. Send it, from the screen to the server with the client's send, or from the server to one player.

On the server, never trust what arrives. The player may be far from the machine or not have its screen open: check that the menu they have open is the one the message is about before you act.

Everything in this chapter that belongs to the window goes under src/client/java. A try in the game shows that it loads. That a button does its work needs a player, so say so at the end.`,
  },

  world_test: {
    about: 'How to write a test that test_in_world runs',
    text: `# A test in a world

${READ_FIRST}

A test is a public method that takes a GameTestHelper and is marked @GameTest, in a class under src/test/java. The server gives each test an empty space of its own, 8 blocks each way, runs it, and waits for it to succeed or run out of ticks. Read net.minecraft.gametest.framework.GameTestHelper with read_game first: everything a test does goes through it, and its methods differ between versions.

What a test does:
1. Set the scene: place blocks, put items into a block entity, spawn an item or a creature. Positions are counted from the corner of the test's own space, not of the world.
2. Let time pass. The method itself returns at once. What is to happen later is handed to the helper: something to run after a number of ticks, or a check the helper repeats every tick until it holds.
3. Say what has to be true, with the helper's assert methods, and call succeed. A check that fails ends the test with its message. A test that never succeeds fails when its ticks run out.

The annotation: maxTicks is how long the test may take, 20 when left out, which is one second. A machine that works for 200 ticks needs more. required = false marks a test that is told about and doesn't count.

Good tests for a mod:
- Each machine: input in, wait, output there. Then the full-output and the break-and-drop cases.
- Each block that holds something: put it in, read it back.
- Each recipe of a type of the mod's own, by running it through the machine.
- Each block: break it with the right tool, and the drop lies there.

Keep each test to one thing, and name the method after it, because the name is what a failure is reported under. Tests are built into a mod of their own: they can use the mod's classes, and the mod can't use theirs. Write no fabric.mod.json for them.

What a test can't show is anything the window draws. Say so at the end for screens, models and textures.`,
  },
};

/** The chapters as a list for the AI to pick from. */
export const chapterList = () => Object.entries(CHAPTERS).map(([name, chapter]) => `${name}: ${chapter.about}`).join('\n');
