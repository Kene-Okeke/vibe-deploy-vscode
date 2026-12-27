# Change log

## 0.1.3

- **Put a new app online from the editor.** When the app in your folder looks ready (it runs on your computer, nothing shows an error, and you've worked on it for a while), a card asks *"Your app looks ready to go live. Put it online?"* One click uploads it, puts it live and links the folder. No ZIP, no website.
- **Vibe Deploy: Put this folder online** does the same whenever you like.
- A folder that's already one of your apps is linked instead, so it's never uploaded twice.
- Asks at most twice per folder, a few days apart, and never again after **Don't ask for this folder**.

## 0.1.2

- When Vibe Deploy fixed something to make your app work (a fix you approved on the website), the extension offers to put the same fix in your own files: **Apply**, **See the change** (side by side) or **No thanks**. Apply is one edit you can undo with Cmd/Ctrl+Z, and it never overwrites other changes you made to that file.
- The website's **Apply in VS Code** button opens the offer straight away.

## 0.1.1

- The "Redeploy?" question is now a yellow and black Vibe Deploy card in the Explorer sidebar.

## 0.1.0

First version.

- Sign in through the browser (click Allow on vibedeploy.org), with no copying or pasting.
- Link a folder to one of your Vibe Deploy projects.
- After you save, asks "N files changed. Redeploy?" (or redeploys automatically if you turn that on).
- Sends only the files that changed. Secrets, databases and installed packages never leave your computer.
- Shows deploying, live and failed in the bottom bar. Click it to open the right page on the website.
