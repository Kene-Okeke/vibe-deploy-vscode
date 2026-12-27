// CHANGED: was the starter's "Hello World". Now starts Vibe Deploy: the five commands, the sign-in link
// handler (the website sends the one-time code back to <editor>://<publisher>.vibe-deploy/auth) and the watcher.
import * as vscode from 'vscode';
import { Controller } from './controller';

// NEW: VS Code calls this once, when the window opens (or a Vibe Deploy command is first used)
export function activate(context: vscode.ExtensionContext): { controller: Controller } | undefined {
	const controller = new Controller(context);
	context.subscriptions.push(
		controller,
		vscode.commands.registerCommand('vibeDeploy.signIn', () => controller.signIn()),
		vscode.commands.registerCommand('vibeDeploy.signOut', () => controller.signOut()),
		vscode.commands.registerCommand('vibeDeploy.linkProject', () => controller.linkProject()),
		vscode.commands.registerCommand('vibeDeploy.redeployNow', () => controller.redeploy()),
		vscode.commands.registerCommand('vibeDeploy.openProject', () => controller.openProject()),
		vscode.commands.registerCommand('vibeDeploy.openStatusPage', () => controller.openStatusPage()),
		vscode.commands.registerCommand('vibeDeploy.putOnline', () => controller.putOnline()), // NEW (first deploy)
		vscode.window.registerUriHandler({ handleUri: (uri) => controller.handleUri(uri) }),
	);
	void controller.refresh();
	// the tests drive the controller directly; other extensions get nothing
	if (context.extensionMode === vscode.ExtensionMode.Test) {
		return { controller };
	}
	return undefined;
}

// NEW: nothing to clean up by hand: everything above is in context.subscriptions
export function deactivate() {}
