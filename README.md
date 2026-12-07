# imgimg

Tauri 2 desktop app for AI image, video, and audio generation. Local ComfyUI workflows plus cloud providers, with a built-in gallery, canvas, and prompt enhancement.

## What it does

The **canvas** is the home screen: an infinite board where images, video, audio and 3D models sit side by side.

- **Prompt bar** — describe what you want at the bottom of the board. Selected images become references, so each edit lands next to its source and the board keeps the chain of how you got there.
- **Variable grids** — write `[COLOR]` (or any `[NAME]`) in a prompt, list values, and get a labelled grid in a frame.
- **Compare** — run one prompt on several models side by side.
- **Tools** — on a selected image: relight, new angles, close-ups, reframe to social sizes, image to video, extend a video, upscale. Save a sequence of tools as a reusable chain. Tools use the edit and video models you choose in the Tools menu.
- **Agent** — a chat that can see the images you select, edit them, run tools and lay out a whole brief as a board. It asks before generating unless you turn that off.
- **3D models** — drop a `.glb`, `.gltf`, `.obj`, `.fbx` or `.stl` on a board (or use *Add a 3D model* in the command palette). Every model is seen through the board's fixed isometric camera. Double-click one to orbit it in place, pick a lens and move the light; *Render view* puts a picture of that view beside it as an ordinary image, ready to use as a reference. Files a model points to outside itself are never loaded. To make one, select an image and pick **3D** in the prompt bar: it runs an image-to-3D model on Replicate or FAL and puts the result on the board.
- **Library** — everything you generate or import, with thumbnails, search, tags, favourites, collections, what each item cost, and the full recipe that made it. Drag items onto any board.
- **Share** — export a selection, a frame or a whole board as a self-contained web page, a PDF or a PNG.
- **Command palette** — `Cmd/Ctrl+K` jumps to any board, view, workflow or setting.

The earlier Generate, Gallery, Compare, Iterate, Audio Desk and Prompts views are still in the sidebar, under *More views*.

Cost tracking is exact only where the provider reports it (OpenRouter). For other providers you can enter a price per run in an item's details; those figures are shown as estimates.

## Stack

- **Desktop shell**: Tauri 2
- **Backend**: Rust (`src-tauri/`) - all generation, storage, and provider logic
- **Frontend**: React + Vite + Tailwind (`web/`)
- **Data**: SQLite, stored in the app's per-user data directory

## Providers

- **ComfyUI** - local GPU generation via a running ComfyUI instance
- **OpenRouter** - cloud image generation + prompt enhancement
- **Replicate** - cloud image / video / audio
- **FAL** - cloud image / video / audio
- **Kie** - cloud generation

API keys are configured in-app under Settings → API Keys and stored in the native OS credential vault (Windows Credential Manager or macOS Keychain).

## Prerequisites

- [Node.js](https://nodejs.org/) 24+
- [Rust](https://www.rust-lang.org/tools/install) toolchain + [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for your platform
- *(Optional)* [ComfyUI](https://github.com/comfyanonymous/ComfyUI) running locally if you want local generation

## Quick Start

```bash
# Install root and web dependencies (Rust crates fetch on first cargo build)
npm run install:all

# Run the desktop app in dev mode
npm run tauri:dev

# Produce a release bundle for the current platform
npm run tauri:build
```

## Tests

```bash
npm run test        # web (vitest)
npm run test:coverage # web coverage with enforced thresholds
npm run test:rust   # src-tauri (cargo test)
npm run test:cli    # command line client (node --test)
npm run test:all    # all three
npm run check:versions # package/Cargo/Tauri version alignment
```

## Command line and MCP

imgimg can act as a [Model Context Protocol](https://modelcontextprotocol.io) server so an AI agent, an editor or a script on the same computer can generate into your library. It is **off by default**. Turn it on under Settings → Connect.

The server offers four tools: `list_models`, `generate`, `get_generation` and `search_library`. Settings → Connect shows the address and access token and has a "Copy configuration" button for MCP clients:

```json
{
  "mcpServers": {
    "imgimg": {
      "type": "http",
      "url": "http://127.0.0.1:47821/mcp",
      "headers": { "Authorization": "Bearer <token from Settings>" }
    }
  }
}
```

The `imgimg` command in `cli/` uses the same server and needs only Node.js. Once the server is on it finds the address and token by itself:

```bash
node cli/imgimg.mjs models
node cli/imgimg.mjs generate "a red bicycle, studio light" -m <model id>   # prints the saved file paths
node cli/imgimg.mjs generate "make it night" -m <edit model id> --from <generation id>
node cli/imgimg.mjs library bicycle --limit 5
node cli/imgimg.mjs --help
```

Run `npm link` in the repository root to install it as `imgimg`. The app has to be running.

Anything that holds the token can start generations with your provider accounts, which can cost money. See [SECURITY.md](SECURITY.md) for how the server is locked down.

## Security and Local Data

imgimg stores settings, generation metadata, workflows, canvas state, Iterate threads, and Audio Desk metadata in the app's per-user SQLite database. Provider API keys are stored separately in the native OS credential vault; Tauri commands return only presence flags and masked hints.

Generated assets use immutable UUID filenames and atomic `.part` writes. SQLite migrations are versioned and create a consistent database backup before upgrading an existing schema. Treat the app data directory, exported archives, backups, and logs as private user data.

Generated media stays local unless you send a generation request to a configured cloud provider. Cloud provider requests are governed by that provider's own terms and data handling.

## Project Structure

```
src-tauri/    Rust backend (Tauri commands, SQLite, provider clients)
web/          React + Vite frontend
cli/          Command line client for the local MCP server (no dependencies)
workflows/    Bundled generic workflow templates (see below)
scripts/      Dev helper scripts
```

## Workflows

Generic workflow templates bundled with the app (copied into the Tauri bundle as resources):

- `replicate-image.json`, `replicate-video.json`, `replicate-audio.json`
- `fal-image.json`, `fal-video.json`, `fal-audio.json`
- `openrouter-image.json`

User-authored and ComfyUI workflows are managed at runtime from the app's data directory. See [`workflows/README.md`](workflows/README.md) for template format, injection tokens, and metadata.

## Packaging and releases

The npm packages are marked `private` to prevent accidental npm publication. Desktop artifacts are built only from `v*` tags or an explicit manual workflow run. Windows releases are unsigned x64 portable executables and may trigger SmartScreen or antivirus warnings; verify them against the published SHA-256 manifest. macOS releases are signed and notarized Apple Silicon DMGs. Release CI also verifies tests, coverage, dependency audits, version alignment, checksums, and SBOM generation. The workflow never creates or moves Git tags.

The app does not self-replace or execute downloaded updates. Download newer builds manually from [GitHub Releases](https://github.com/oshtz/imgimg/releases).

macOS release secrets:

- `APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`, `APPLE_ID`, `APPLE_PASSWORD`, `APPLE_TEAM_ID`

## License

imgimg is released under the [MIT License](LICENSE).
