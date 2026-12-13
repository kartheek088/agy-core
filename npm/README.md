# AGY-Core installer

From a trusted standalone Git checkout on non-root Linux with procfs, Git, Node 22.13+, npm and Antigravity CLI on PATH, run:

```sh
npx agy-core install
```

The installer clones a pinned AGY-Core revision to ~/.local/share/agy-core, installs locked dependencies with package scripts disabled and sets up the native plugin. Inside a supported Git project it also replaces the user-wide agy-core MCP binding with that project and runs a read-only health check. Outside a repository, run ~/.local/bin/agy-core connect later from your project.

Restart AGY after installation. Run ~/.local/bin/agy-core doctor to verify. Keep the managed checkout. Add ~/.local/bin to PATH for the shorter agy-core command. If you have a manual installation, use agy-core update instead of installing a second copy.

Source and release details are available at https://github.com/kartheek088/agy-core.
