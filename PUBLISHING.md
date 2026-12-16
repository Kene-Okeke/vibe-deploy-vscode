# Publishing the extension (for the Vibe Deploy team)

Two stores:

- **Visual Studio Marketplace:** where VS Code finds extensions.
- **Open VSX:** where Cursor, Windsurf and VSCodium find extensions.

Publish the same `.vsix` file to both.

## One-time setup

1. **Publisher ID: done.** The publisher is `vibedeploy` on both stores (Marketplace publisher "Vibe Deploy"; Open VSX namespace `vibedeploy`, ownership claim pending in open-vsx.org issue 17403). The ID appears in two places, which must match:
   - `"publisher"` in this repo's `package.json`
   - the website's extension ID in `vibe-deploy/frontend/src/pages/ConnectEditor.jsx`: `vibedeploy.vibe-deploy` (`VITE_VSCODE_EXTENSION_ID` can override it)

   If these two don't match, the browser can't send the sign-in back to the editor.
2. **Deploy the website first.** Users need the `/connect/vscode` page and the new `/api/v1/editor/...` routes before the extension is any use.

## Build the file

```
npm ci
npm test            # runs everything inside a test copy of VS Code
npm run vsix        # makes vibe-deploy-<version>.vsix
```

To try it yourself before publishing: in VS Code or Cursor, open the Extensions view, click `…`, choose **Install from VSIX…** and pick the file.

## Publish (only when the founder says so)

**Recommended: from GitHub, with no tokens at all.**

1. Set up "trusted publishing" for this repo and `.github/workflows/publish.yml` on the Marketplace publisher page, and on Open VSX if it offers it.
2. On GitHub, go to **Actions → Publish → Run workflow**.

Microsoft retires the old personal access tokens on **27 January 2027**. After that date, trusted publishing (or Microsoft Entra ID) is the way to publish to the Marketplace.

**From your own computer.** Put each token in an environment variable in your own terminal. Never put it in a file, a commit or a chat.

```
export VSCE_PAT=...     # Marketplace token (works until 27 January 2027)
npm run publish:marketplace
export OVSX_PAT=...     # Open VSX token
npm run publish:openvsx
```

Before each release, raise `"version"` in `package.json` (for example 0.1.0 → 0.1.1) and add a line to `CHANGELOG.md`.

## Test against the local backend

Start the API on http://localhost:8000, then run:

```
npm run test:local
```

It makes a throwaway account and project on the local database.
