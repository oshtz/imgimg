# imgimg v0.3.0

This release makes the canvas the home of imgimg: one infinite board for images, video, audio and 3D models, with a redesigned prompt bar, an agent that can see what you select, a library of everything you make, and an optional local MCP server and command line client.

## Canvas

- The canvas is now the home screen. The earlier Generate, Gallery, Compare, Iterate, Audio Desk and Prompts views are still available under *More views* in the sidebar.
- A redesigned prompt bar at the bottom of the board generates images, video, audio and 3D models. Selected images become references, and each result lands next to its source.
- Variable grids: write `[NAME]` in a prompt, list values, and get a labelled grid inside a frame.
- Compare runs one prompt on several models side by side.
- Tools for a selected image: relight, new angles, close-ups, reframe to social sizes, image to video, extend a video and upscale. A sequence of tools can be saved as a reusable chain.
- Video and audio play in place on the board.
- A simpler selection bar, board menu and toolbar. Menus and floating panels stay inside the window near its edges, and the prompt bar keeps clear of the corner buttons.

## 3D models

- Drop a `.glb`, `.gltf`, `.obj`, `.fbx` or `.stl` file on a board, or use *Add a 3D model* in the command palette.
- Models are shown through the board's fixed isometric camera. Double-click one to orbit it, pick a lens and move the light. *Render view* puts a picture of that view beside it, ready to use as a reference.
- New image-to-3D generation: select an image and choose **3D** in the prompt bar. It runs on Replicate or FAL, and the model chooser lists their 3D models.
- Files a model refers to outside itself are never loaded.

## Agent

- The canvas agent can see the images you select, if you allow it, and can edit them, run tools and lay out a whole brief as a board.
- It asks before each generation unless you turn that off.
- Its message box now matches the prompt bar, and Send turns into Stop while the agent is working.

## Library

- Everything you generate or import, with thumbnails, search, tags, favourites, collections, the cost of each item and the full recipe that made it.
- Drag items from the library onto any board.
- Costs are exact where the provider reports them (OpenRouter). For other providers you can enter a price per run, and those figures are shown as estimates.

## Sharing and navigation

- Export a selection, a frame or a whole board as a self-contained web page, a PDF or a PNG.
- The command palette (`Cmd/Ctrl+K`) jumps to any board, view, workflow or setting.

## MCP server and command line

- imgimg can run a local [Model Context Protocol](https://modelcontextprotocol.io) server, so agents, editors and scripts on the same computer can list models, generate into your library and search it. It is **off by default**; turn it on under Settings → Connect.
- The server listens on `127.0.0.1` only and requires a random access token. It refuses requests from web pages and from other host names, and does not expose API keys, settings, deletion or arbitrary files. See [SECURITY.md](SECURITY.md).
- A dependency-free command line client lives in `cli/` (`node cli/imgimg.mjs --help`, or `npm link` to install it as `imgimg`). The app has to be running.
- Anything holding the token can start generations on your provider accounts, which can cost money. Give it only to tools you trust.

## Upgrade

- First launch upgrades the local database to schema v4, which adds tables for library tags, favourites, collections and costs. A pre-migration backup is kept in the app data directory, as in v0.2.0.
- Windows is distributed as an unsigned x64 `imgimg-Portable.exe`; verify the published SHA-256 checksum before running it. macOS is distributed as a signed and notarized Apple Silicon DMG.
- There is still no automatic update. Download new versions from GitHub Releases.
