// NEW: the "Redeploy?" question as a yellow and black card at the bottom of the Explorer sidebar. Editors don't let
// extensions colour their own pop-ups, so this is a small page of ours. It is only there while there is a question.
// If the card can't be shown, the question is asked with the editor's normal pop-up instead.
import { randomBytes } from 'crypto';
import * as vscode from 'vscode';
import { promptHtml } from './promptHtml';

const VIEW_ID = 'vibeDeploy.prompt';         // the same as in package.json
const CONTEXT_KEY = 'vibeDeploy.asking';     // package.json shows the card only while this is true
const SHOW_WAIT_MS = 6000;               // no card by then: use the normal pop-up

interface Question {
	message: string;
	buttons: string[];
	finish: (answer: string | undefined) => void;
	ready: () => void;
}

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export class RedeployPrompt implements vscode.WebviewViewProvider, vscode.Disposable {
	private readonly registration: vscode.Disposable;
	private view: vscode.WebviewView | undefined;
	private question: Question | undefined;
	private shownFor: Question | undefined; // the question the card on screen belongs to
	isShown = false; // the card's page has loaded and its buttons work (for the tests)

	constructor(private readonly extensionUri: vscode.Uri) {
		this.registration = vscode.window.registerWebviewViewProvider(VIEW_ID, this);
	}

	// NEW: shows the card and waits for a button. undefined when it was closed without an answer
	async ask(message: string, buttons: string[]): Promise<string | undefined> {
		this.close();
		let timer: NodeJS.Timeout | undefined;
		const answer = new Promise<string | undefined>((resolve) => {
			const question: Question = {
				message,
				buttons,
				ready: () => {
					clearTimeout(timer);
					this.isShown = true;
				},
				finish: (value) => {
					if (this.question !== question) {
						return; // already answered
					}
					clearTimeout(timer);
					this.question = undefined;
					this.isShown = false;
					void vscode.commands.executeCommand('setContext', CONTEXT_KEY, false);
					resolve(value);
				},
			};
			this.question = question;
			const usePopUp = () => {
				if (this.question === question && !this.isShown) {
					void vscode.window.showInformationMessage(message, ...buttons).then(question.finish, () => question.finish(undefined));
				}
			};
			timer = setTimeout(usePopUp, SHOW_WAIT_MS);
			void this.show(question);
		});
		return answer;
	}

	// NEW: opens the card. If that doesn't work, the timer in ask() uses the normal pop-up
	private async show(question: Question): Promise<void> {
		// the last question's card may still be going away: let it, so it isn't mistaken for this one
		for (let waited = 0; this.view && waited < 1000; waited += 50) {
			await pause(50);
		}
		if (this.question !== question) {
			return; // closed meanwhile
		}
		if (this.view) {
			this.render(this.view);
		}
		try {
			await vscode.commands.executeCommand('setContext', CONTEXT_KEY, true);
			// preserveFocus: the cursor stays in the code, so typing is never interrupted
			await vscode.commands.executeCommand(`${VIEW_ID}.focus`, { preserveFocus: true });
		} catch {
			// the normal pop-up it is
		}
	}

	// NEW: takes the card away without an answer (a redeploy started another way, or signed out)
	close(): void {
		this.question?.finish(undefined);
	}

	resolveWebviewView(view: vscode.WebviewView): void {
		this.view = view;
		view.webview.options = { enableScripts: true, localResourceRoots: [vscode.Uri.joinPath(this.extensionUri, 'images')] };
		view.webview.onDidReceiveMessage((message: { ready?: boolean; answer?: string }) => this.received(message));
		view.onDidDispose(() => {
			if (this.view === view) {
				this.view = undefined;
				// hidden by the user: the same as closing the pop-up. An answered question's card going away
				// must not close the next question
				this.shownFor?.finish(undefined);
				this.shownFor = undefined;
			}
		});
		this.render(view);
	}

	// NEW: a message from the card's page. Only the buttons we offered count
	received(message: { ready?: boolean; answer?: string }): void {
		if (message.ready) {
			this.question?.ready();
		} else if (message.answer !== undefined && this.question?.buttons.includes(message.answer)) {
			this.question.finish(message.answer);
		}
	}

	private render(view: vscode.WebviewView): void {
		if (!this.question) {
			return;
		}
		this.shownFor = this.question;
		view.webview.html = promptHtml({
			message: this.question.message,
			buttons: this.question.buttons,
			logoUrl: view.webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, 'images', 'icon.png')).toString(),
			cspSource: view.webview.cspSource,
			nonce: randomBytes(16).toString('hex'),
		});
	}

	dispose(): void {
		this.close();
		this.registration.dispose();
	}
}
