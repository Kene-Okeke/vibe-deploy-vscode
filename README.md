# Vibe Deploy for VS Code and Cursor

Change your app, save, and it's live. No terminal, no Git, no ZIP files.

This extension puts the folder you're working in online with [Vibe Deploy](https://vibedeploy.org), and keeps it up to date. When you save changes, it asks if you want to redeploy. Click **Redeploy** and your new version goes live a minute or two later. Every version is kept on Vibe Deploy, so you can always go back to an earlier one on the website.

It works in **VS Code**, **Cursor** and **Windsurf**.

## Before you start

You need a Vibe Deploy account. You can make one for free on [vibedeploy.org](https://vibedeploy.org).

## Put a new app online

When your app is ready, a yellow Vibe Deploy card asks *"Your app looks ready to go live. Put my-app online with Vibe Deploy?"* Click **Put it online**. A minute or two later it's live, and the folder is linked, so every save after that offers to update it.

The card only shows up when your app looks ready, so you're not asked too early:

- the folder holds an app we can host (a website, or a Node, Python or PHP app)
- it has run or built on your computer without crashing (for example `npm run dev`, `npm run build` or `python app.py`)
- nothing shows as an error in the Problems panel
- you've been working on it for at least half an hour

It asks at most twice per folder, a few days apart. **Don't ask for this folder** stops it for good. You can also put any folder online yourself with **Vibe Deploy: Put this folder online**.

If the folder is an app you already uploaded on the website, the card offers to **link** it instead, so you never end up with the same app twice.

## Already on Vibe Deploy? Link your app (about 1 minute)

1. **Open your app's folder.** Use *File → Open Folder…* and pick the folder you zipped and uploaded.
2. **Sign in.** Click **Vibe Deploy: Sign in** in the bar at the bottom of the window. Your browser opens. Click **Allow**, and the browser sends you back to the editor. You never copy or paste anything.
3. **Link your project.** Click **Vibe Deploy: Link project** at the bottom and pick your app from the list. The extension checks that the folder really looks like that app, so you can't overwrite the wrong one by accident.

That's it. The bottom bar now shows your app's name.

## Every day

- **Edit and save as usual.** About 15 seconds after you stop saving, a yellow Vibe Deploy card appears in the Explorer sidebar, something like *"3 files changed. Redeploy to my-app?"*
  - **Redeploy** sends your changes now.
  - **Not now** keeps working. You'll be asked again the next time you save something new.
  - **Always redeploy automatically** skips the question from now on.
- **Watch it go live.** The bottom bar shows *Vibe Deploy: deploying…*, then *✓ Live* (click it to see your app) or *✗ Failed, click to see why* (click it to see what went wrong and how to fix it).
- **Redeploy any time.** Click your app's name in the bottom bar, or run **Vibe Deploy: Redeploy now**.
- **Get our fixes in your files.** When Vibe Deploy fixed something to make your app work, a message asks *"Vibe Deploy fixed api.php so your app works. Put the fix in your files too?"* **See the change** shows it side by side, **Apply** puts it in your file (undo with Cmd/Ctrl+Z). It's optional: your app keeps working either way.

To find any command, press **Ctrl+Shift+P** (**Cmd+Shift+P** on a Mac) and type *Vibe Deploy*.

| Command | What it does |
| --- | --- |
| Vibe Deploy: Sign in | Connects this editor to your Vibe Deploy account through your browser |
| Vibe Deploy: Sign out | Disconnects this editor |
| Vibe Deploy: Link project | Chooses which of your apps this folder is |
| Vibe Deploy: Redeploy now | Sends your changes and deploys them right away |
| Vibe Deploy: Open project in browser | Opens your app's page on vibedeploy.org |

## What gets uploaded (and what never does)

Only files that **changed since your last version** are sent, so redeploys are quick.

These never leave your computer:

- **Secrets:** `.env` files (`.env.example` is fine), keys and certificates (`.pem`, `.key`, `id_rsa`…)
- **Databases:** `.sql`, `.sqlite`, `.db` files
- **Installed packages and build leftovers:** `node_modules`, `venv`, `.venv`, `__pycache__`, `vendor`, `.next`
- **Editor and system files:** `.git`, `.vscode`, `.idea`, `.DS_Store`, log files

Put secret values (like API keys) in **Environment variables** on your project's page on vibedeploy.org instead.

The extension never adds files to your project folder.

## Settings

Open *Settings* and search for **Vibe Deploy**.

- **Auto Redeploy:** redeploy without asking first. Off by default.
- **Api Url** and **Website Url:** leave these as they are. They're only for people developing Vibe Deploy itself.

## Your account is safe

- Signing in happens on vibedeploy.org, in your browser. The extension never sees your password.
- The editor gets its own key, kept in your computer's secure password store (Keychain on a Mac, Credential Manager on Windows).
- You can see every connected editor, and disconnect any of them, under **Account → Connected editors** on vibedeploy.org. **Vibe Deploy: Sign out** disconnects this one.
- Changing your Vibe Deploy password disconnects all editors. Just sign in again.

## Something not working?

- **"This sign-in link has expired or was already used":** run **Vibe Deploy: Sign in** again. Sign-in links work once, for 5 minutes.
- **"Too many sign-in attempts":** wait the number of minutes it says (at most 10), then run **Vibe Deploy: Sign in** again.
- **"This folder doesn't look like my-app":** you may have opened a different folder, or the folder that's *inside* your app's folder. Open the folder you originally zipped.
- **"Your project has a newer version":** someone (or you, on the website) updated the app since you last deployed. Click **Redeploy now** to put your folder's files on top of it.
- **"…is over 25 MB" / "More than 500 files changed":** upload a ZIP of your project on the website instead.
- **Still stuck?** Open *View → Output* and pick **Vibe Deploy** in the list to see what happened. Nothing secret is ever written there.
