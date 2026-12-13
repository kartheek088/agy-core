# AGY-Core installer

From a trusted standalone Git checkout on non-root Linux with procfs, Git, Node 22.13+, npm and Antigravity CLI on PATH, run:

```sh
npx agy-core install
```

The installer clones a pinned AGY-Core revision to ~/.local/share/agy-core, installs locked dependencies with package scripts disabled and sets up the native plugin. It registers automatic read-only MCP discovery once. Each new AGY session uses the nearest supported Git repository from the server launch directory. Outside Git, only health is available. Start AGY in a trusted project and run ~/.local/bin/agy-core doctor to check that directory.

Restart AGY after installation. Run ~/.local/bin/agy-core doctor to verify. Keep the managed checkout. Add ~/.local/bin to PATH for the shorter agy-core command. If you have a manual installation, use agy-core update instead of installing a second copy.

Source and release details are available at https://github.com/kartheek088/agy-core.
