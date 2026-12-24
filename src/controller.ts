// NEW: everything the extension does, in one place: sign in through the browser, link this folder to a project,
// watch for saves, ask (or redeploy automatically) after 15 quiet seconds, send only the changed files,
// and show the progress in the status bar. extension.ts only creates this and registers the commands.
import * as nodePath from 'path';
import * as vscode from 'vscode';
import { promises as fs } from 'fs';
import { Api, ApiError, Deployment, Manifest, Project } from './api';
import { FixedFile, fileOnDisk, listWords, planFile } from './fixes';
import { isIgnored } from './ignore';
import { buildPatchForm } from './patch';
import { challengeOf, makeState, makeVerifier } from './pkce';
import { RedeployPrompt } from './prompt';
import { QuietTimer, QUIET_MS } from './quiet';
import { Changes, compareWithManifest, countWords, LocalFile, looksLikeProject, scanFolder, signatureOf } from './scan';

// NEW: where things are kept. The token lives only in SecretStorage (the computer's password store);
// the link lives in this window's workspace state, so nothing is ever written into the user's project
const TOKEN_KEY = 'vibeDeploy.token:';          // + API address, so a token is only sent to the server that made it
const PENDING_KEY = 'vibeDeploy.pendingSignIn';  // the sign-in in progress (state + verifier), for 10 minutes
const USERNAME_KEY = 'vibeDeploy.username:';     // + API address, just for the "Signed in as" message
const LINK_KEY = 'vibeDeploy.link';              // { projectId, projectName, folder }
const FIXES_KEY = 'vibeDeploy.fixesHandled';     // NEW (fixes to your files): deployments whose fixes the user answered
const FIX_SCHEME = 'vibedeploy-fix';             // NEW: the read-only "with our fix" side of See the change
const FIX_LOOK_EVERY_MS = 60 * 1000;             // NEW: when the window comes back, look for new fixes at most once a minute
const SIGN_IN_MINUTES = 10;
const POLL_MS = 3000;
const POLL_GIVE_UP_MS = 45 * 60 * 1000;

export interface Link {
	projectId: number;
	projectName: string;
	folder: string; // the workspace folder's path on disk
}

interface PendingSignIn {
	state: string;
	verifier: string;
	apiUrl: string;
	startedAt: number;
}

// NEW: the three answers to "3 files changed. Redeploy to my-app?"
export const REDEPLOY = 'Redeploy';
export const NOT_NOW = 'Not now';
export const ALWAYS = 'Always redeploy automatically';

// NEW (fixes to your files): the answers to "Vibe Deploy fixed api.php so your app works. Put the fix in your files too?"
export const APPLY_FIX = 'Apply';
export const SEE_FIX = 'See the change';
export const SKIP_FIX = 'No thanks';

type StatusState =
	| { kind: 'signedOut' }
	| { kind: 'notLinked' }
	| { kind: 'idle' }
	| { kind: 'deploying'; deploymentId?: number }
	| { kind: 'live'; deploymentId: number; version: number }
	| { kind: 'failed'; deploymentId?: number; version?: number; reason?: string };

export class Controller implements vscode.Disposable {
	private readonly status: vscode.StatusBarItem;
	private readonly log: vscode.LogOutputChannel;
	readonly prompt: RedeployPrompt; // the yellow and black "Redeploy?" card
	private readonly disposables: vscode.Disposable[] = [];
	private watcher: vscode.Disposable | undefined;
	private quiet: QuietTimer;
	private cache = new Map<string, LocalFile>();
	private state: StatusState = { kind: 'signedOut' };
	private dismissed = '';     // the changes the user said "Not now" to, so they aren't asked about again
	private checking = false;   // a scan is running
	private asking = false;     // the "Redeploy?" question is on screen
	private deploying = false;  // a redeploy is being sent or built
	private checkAgain = false; // something was saved while busy: look again afterwards
	private appliedFixPaths = new Set<string>(); // NEW: files we just put a fix in: that alone isn't worth a "Redeploy?"
	private fixPreviews = new Map<string, string>(); // NEW: the text shown on the "with our fix" side
	private offeringFixes = false; // NEW: the fix question is on screen
	private lastFixLook = 0;

	// NEW: these can be swapped by the tests (the question, the browser, the waits)
	ask: (message: string) => Thenable<string | undefined> = (message) =>
		this.prompt.ask(message, [REDEPLOY, NOT_NOW, ALWAYS]);
	openBrowser: (url: string) => Thenable<boolean> = (url) => vscode.env.openExternal(vscode.Uri.parse(url));
	pollMs = POLL_MS;
	// NEW (fixes to your files): the question, swapped by the tests
	askFix: (message: string, buttons: string[]) => Thenable<string | undefined> = (message, buttons) =>
		vscode.window.showInformationMessage(message, ...buttons);

	constructor(private readonly context: vscode.ExtensionContext, quietMs: number = QUIET_MS) {
		this.log = vscode.window.createOutputChannel('Vibe Deploy', { log: true });
		this.status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
		this.quiet = new QuietTimer(() => void this.checkForChanges(), quietMs);
		this.prompt = new RedeployPrompt(context.extensionUri);
		this.disposables.push(
			this.prompt,
			this.log,
			this.status,
			// another window signed in or out: follow it
			context.secrets.onDidChange((event) => {
				if (event.key.startsWith(TOKEN_KEY)) {
					void this.refresh();
				}
			}),
			// the API address or the automatic redeploy setting changed
			vscode.workspace.onDidChangeConfiguration((event) => {
				if (event.affectsConfiguration('vibeDeploy')) {
					void this.refresh();
				}
			}),
			// folders added to or removed from the window
			vscode.workspace.onDidChangeWorkspaceFolders(() => void this.refresh()),
			// NEW (fixes to your files): the read-only "with our fix" side of See the change
			vscode.workspace.registerTextDocumentContentProvider(FIX_SCHEME, {
				provideTextDocumentContent: (uri) => this.fixPreviews.get(uri.query) ?? '',
			}),
			// NEW: back in the window (maybe after approving a fix on the website): any fix to offer?
			vscode.window.onDidChangeWindowState((state) => {
				if (state.focused) {
					void this.lookForFixes();
				}
			}),
		);
	}

	// NEW: the tests use a much shorter wait than 15 seconds
	useQuietMs(quietMs: number): void {
		this.quiet.dispose();
		this.quiet = new QuietTimer(() => void this.checkForChanges(), quietMs);
	}

	// ---------- settings ----------

	// NEW: the API address, e.g. https://vibedeploy.org or http://localhost:8000 (no trailing slash)
	get apiUrl(): string {
		return (vscode.workspace.getConfiguration('vibeDeploy').get<string>('apiUrl') || 'https://vibedeploy.org').replace(/\/+$/, '');
	}

	// NEW: the website, e.g. https://vibedeploy.org or http://localhost:5173 (where the Allow page and project pages are)
	get websiteUrl(): string {
		return (vscode.workspace.getConfiguration('vibeDeploy').get<string>('websiteUrl') || 'https://vibedeploy.org').replace(/\/+$/, '');
	}

	get autoRedeploy(): boolean {
		return vscode.workspace.getConfiguration('vibeDeploy').get<boolean>('autoRedeploy') === true;
	}

	// ---------- sign in / sign out ----------

	private async token(): Promise<string | undefined> {
		return this.context.secrets.get(TOKEN_KEY + this.apiUrl);
	}

	private async api(): Promise<Api> {
		return new Api(this.apiUrl, await this.token());
	}

	// NEW: "Vibe Deploy: Sign in". Opens the website's Allow page with our challenge (never the secret itself).
	// Returns the address opened, for the tests
	async signIn(): Promise<string> {
		const verifier = makeVerifier();
		const pending: PendingSignIn = { state: makeState(), verifier, apiUrl: this.apiUrl, startedAt: Date.now() };
		await this.context.secrets.store(PENDING_KEY, JSON.stringify(pending));
		const query = new URLSearchParams({
			scheme: vscode.env.uriScheme,            // "vscode", "cursor", "windsurf"...: the website sends the code back to this editor
			state: pending.state,
			challenge: challengeOf(verifier),
			editor: vscode.env.appName.slice(0, 40), // shown on the Allow page and under Connected editors
		});
		const url = `${this.websiteUrl}/connect/vscode?${query.toString()}`;
		this.log.info('Opening the website to sign in');
		await this.openBrowser(url);
		void vscode.window.showInformationMessage('Finish signing in to Vibe Deploy in your browser: click Allow.');
		return url;
	}

	// NEW: the website sent us back here with a one-time code: <editor>://<publisher>.vibe-deploy/auth?code=...&state=...
	async handleUri(uri: vscode.Uri): Promise<void> {
		// NEW (fixes to your files): the website's "Apply in VS Code" button opens <editor>://<extension>/fixes?deployment=..
		if (uri.path === '/fixes') {
			await this.openFixesLink(new URLSearchParams(uri.query));
			return;
		}
		if (uri.path !== '/auth') {
			return;
		}
		const query = new URLSearchParams(uri.query);
		const code = query.get('code') || '';
		const state = query.get('state') || '';
		const saved = await this.context.secrets.get(PENDING_KEY);
		// a sign-in can only be finished once, by the window that started it (or another window of this editor)
		await this.context.secrets.delete(PENDING_KEY);
		let pending: PendingSignIn | undefined;
		try {
			pending = saved ? (JSON.parse(saved) as PendingSignIn) : undefined;
		} catch {
			pending = undefined;
		}
		if (!pending || !code || state !== pending.state) {
			void vscode.window.showErrorMessage('This sign-in link wasn\'t started from this editor. Run "Vibe Deploy: Sign in" again.');
			return;
		}
		if (Date.now() - pending.startedAt > SIGN_IN_MINUTES * 60 * 1000) {
			void vscode.window.showErrorMessage('This sign-in took too long. Run "Vibe Deploy: Sign in" again.');
			return;
		}
		try {
			const answer = await new Api(pending.apiUrl).exchangeCode(code, pending.verifier);
			await this.context.globalState.update(USERNAME_KEY + pending.apiUrl, answer.username);
			await this.context.secrets.store(TOKEN_KEY + pending.apiUrl, answer.access_token);
			this.log.info(`Signed in as ${answer.username}`);
			await this.refresh();
			if (this.link()) {
				void vscode.window.showInformationMessage(`Signed in to Vibe Deploy as ${answer.username}.`);
			} else {
				// not waited for: the sign-in is finished whether or not the button is clicked
				void vscode.window.showInformationMessage(
					`Signed in to Vibe Deploy as ${answer.username}. Which project is this folder?`, 'Link project').then((choice) => {
					if (choice === 'Link project') {
						void vscode.commands.executeCommand('vibeDeploy.linkProject');
					}
				});
			}
		} catch (error) {
			void vscode.window.showErrorMessage(messageOf(error));
		}
	}

	// NEW: "Vibe Deploy: Sign out". The server forgets the token too, so it stops working everywhere
	async signOut(): Promise<void> {
		const token = await this.token();
		if (!token) {
			void vscode.window.showInformationMessage('You are not signed in to Vibe Deploy.');
			return;
		}
		try {
			await new Api(this.apiUrl, token).signOut();
		} catch (error) {
			this.log.warn(`The server couldn't be told about the sign out: ${messageOf(error)}`);
		}
		await this.forgetToken();
		void vscode.window.showInformationMessage('Signed out of Vibe Deploy.');
	}

	private async forgetToken(): Promise<void> {
		await this.context.secrets.delete(TOKEN_KEY + this.apiUrl);
		await this.context.globalState.update(USERNAME_KEY + this.apiUrl, undefined);
		await this.refresh();
	}

	// NEW: the token stopped working (disconnected on the website, or the password changed)
	private async signedOutByServer(): Promise<void> {
		await this.forgetToken();
		// not waited for, so a redeploy or a check isn't left hanging until the message is closed
		void vscode.window.showWarningMessage(
			'You were signed out of Vibe Deploy (this editor was disconnected on the website).', 'Sign in').then((choice) => {
			if (choice === 'Sign in') {
				void this.signIn();
			}
		});
	}

	// ---------- link ----------

	link(): Link | undefined {
		return this.context.workspaceState.get<Link>(LINK_KEY);
	}

	// NEW: "Vibe Deploy: Link project". Asks which project this folder is
	async linkProject(): Promise<void> {
		if (!(await this.token())) {
			const choice = await vscode.window.showInformationMessage('Sign in to Vibe Deploy first.', 'Sign in');
			if (choice === 'Sign in') {
				await this.signIn();
			}
			return;
		}
		const folder = await this.pickFolder();
		if (!folder) {
			return;
		}
		let projects: Project[];
		try {
			projects = await (await this.api()).projects();
		} catch (error) {
			await this.showError(error);
			return;
		}
		if (projects.length === 0) {
			const choice = await vscode.window.showInformationMessage(
				'You have no Vibe Deploy projects yet. Deploy your app once on the website, then link it here.', 'Open website');
			if (choice === 'Open website') {
				await this.openBrowser(`${this.websiteUrl}/projects/new`);
			}
			return;
		}
		const items = projects.map((project) => ({ label: project.name, description: project.subdomain ?? '', project }));
		const picked = await vscode.window.showQuickPick(items, { placeHolder: 'Which Vibe Deploy project is this folder?' });
		if (!picked) {
			return;
		}
		await this.linkTo(picked.project, folder.uri.fsPath);
	}

	// NEW: checks the folder looks like the project (so a wrong pick doesn't replace the app with other files), then saves the link
	async linkTo(project: Project, folder: string, confirm = true): Promise<boolean> {
		try {
			const manifest = await this.latestManifest(project.id);
			if (manifest) {
				const local = await scanFolder(folder, this.cache);
				this.cache = local;
				const check = looksLikeProject(manifest.files, local);
				if (!check.matches && confirm) {
					const percent = Math.round(check.share * 100);
					const choice = await vscode.window.showWarningMessage(
						`This folder doesn't look like ${project.name}: only ${percent}% of its files are here. Link anyway?`,
						{ modal: true, detail: 'If you redeploy, this folder\'s files become the new version of the app.' },
						'Link anyway');
					if (choice !== 'Link anyway') {
						return false;
					}
				}
			}
		} catch (error) {
			await this.showError(error);
			return false;
		}
		const link: Link = { projectId: project.id, projectName: project.name, folder };
		await this.context.workspaceState.update(LINK_KEY, link);
		this.dismissed = '';
		this.log.info(`Linked ${folder} to ${project.name} (#${project.id})`);
		await this.refresh();
		void vscode.window.showInformationMessage(
			`This folder is linked to ${project.name}. When you save, Vibe Deploy will offer to redeploy.`);
		return true;
	}

	// NEW: the folder to link: the only one open, or the user's pick when several are open
	private async pickFolder(): Promise<vscode.WorkspaceFolder | undefined> {
		const folders = vscode.workspace.workspaceFolders ?? [];
		if (folders.length === 0) {
			void vscode.window.showInformationMessage('Open your project folder first (File > Open Folder), then link it.');
			return undefined;
		}
		if (folders.length === 1) {
			return folders[0];
		}
		return vscode.window.showWorkspaceFolderPick({ placeHolder: 'Which folder is your app?' });
	}

	// NEW: the latest version's file list, or undefined when the project has no versions yet
	private async latestManifest(projectId: number): Promise<Manifest | undefined> {
		const api = await this.api();
		try {
			return await api.latestManifest(projectId);
		} catch (error) {
			if (error instanceof ApiError && error.status === 404) {
				await api.project(projectId); // throws "Not found" when the project itself is gone
				return undefined;
			}
			throw error;
		}
	}

	// ---------- watch ----------

	// NEW: start or stop watching to match the current state (signed in + linked + folder open)
	async refresh(): Promise<void> {
		const signedIn = Boolean(await this.token());
		const link = this.link();
		const folderOpen = Boolean(link && (vscode.workspace.workspaceFolders ?? []).some((folder) => folder.uri.fsPath === link.folder));
		if (signedIn && link && folderOpen) {
			this.startWatching(link);
			if (this.state.kind === 'signedOut' || this.state.kind === 'notLinked') {
				this.setStatus({ kind: 'idle' });
			} else {
				this.setStatus(this.state);
			}
		} else {
			this.stopWatching();
			this.setStatus({ kind: signedIn ? 'notLinked' : 'signedOut' });
		}
	}

	private startWatching(link: Link): void {
		if (this.watcher) {
			return;
		}
		const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(link.folder), '**/*'));
		const onEvent = (uri: vscode.Uri) => this.noticed(uri);
		this.watcher = vscode.Disposable.from(watcher, watcher.onDidChange(onEvent), watcher.onDidCreate(onEvent), watcher.onDidDelete(onEvent));
		this.log.info(`Watching ${link.folder}`);
		void this.lookForFixes(true); // NEW (fixes to your files): a fix approved while VS Code was closed
	}

	private stopWatching(): void {
		this.watcher?.dispose();
		this.watcher = undefined;
		this.prompt.close(); // signed out or not linked any more: nothing to ask
		this.quiet.dispose();
	}

	// NEW: a file was saved, created or deleted. Skip ignored files (node_modules, .env...); otherwise wait for quiet
	noticed(uri: vscode.Uri): void {
		const link = this.link();
		if (!link) {
			return;
		}
		// relative to the linked folder, so saves in other open folders don't count
		const relative = nodePath.relative(link.folder, uri.fsPath).split(nodePath.sep).join('/');
		if (!relative || relative.startsWith('..') || nodePath.isAbsolute(relative) || isIgnored(relative)) {
			return;
		}
		this.quiet.poke();
	}

	// NEW: 15 seconds after the last save: anything different from the latest version? Then ask (or just redeploy)
	async checkForChanges(): Promise<void> {
		const link = this.link();
		if (!link || !(await this.token())) {
			return;
		}
		if (this.checking || this.asking || this.deploying) {
			this.checkAgain = true;
			return;
		}
		this.checking = true;
		let changes: Changes;
		let signature: string;
		try {
			const manifest = await this.latestManifest(link.projectId);
			if (!manifest) {
				return; // no version yet: the first upload happens on the website
			}
			const local = await scanFolder(link.folder, this.cache);
			this.cache = local;
			changes = compareWithManifest(manifest.files, local);
			signature = signatureOf(changes, local);
		} catch (error) {
			this.log.warn(`Couldn't check for changes: ${messageOf(error)}`);
			if (error instanceof ApiError && error.status === 401) {
				await this.signedOutByServer();
			}
			return;
		} finally {
			this.checking = false;
		}
		if (changes.total === 0 || signature === this.dismissed) {
			this.afterBusy();
			return;
		}
		// NEW (fixes to your files): the only changes are the fix we just put in: don't ask to redeploy for that alone.
		// It goes along with the next real change
		const changedPaths = [...changes.added, ...changes.changed, ...changes.deleted];
		if (this.appliedFixPaths.size > 0 && changedPaths.every((changed) => this.appliedFixPaths.has(changed))) {
			this.dismissed = signature;
			this.afterBusy();
			return;
		}
		if (this.autoRedeploy) {
			await this.redeploy();
			return;
		}
		this.asking = true;
		let answer: string | undefined;
		try {
			answer = await this.ask(`${countWords(changes.total)}. Redeploy to ${link.projectName}?`);
		} finally {
			this.asking = false;
		}
		if (answer === REDEPLOY) {
			await this.redeploy();
		} else if (answer === ALWAYS) {
			// a user setting (all projects), never written into the project folder
			await vscode.workspace.getConfiguration('vibeDeploy').update('autoRedeploy', true, vscode.ConfigurationTarget.Global);
			void vscode.window.showInformationMessage(
				'Automatic redeploy is on. Turn it off any time in Settings > Vibe Deploy > Auto Redeploy.');
			await this.redeploy();
		} else {
			this.dismissed = signature; // "Not now" (or closed): don't ask again until something else changes
			this.afterBusy();
		}
	}

	private afterBusy(): void {
		if (this.checkAgain) {
			this.checkAgain = false;
			this.quiet.poke();
		}
	}

	// ---------- redeploy ----------

	// NEW: "Vibe Deploy: Redeploy now" (and the Redeploy button). Sends only what changed since the latest version
	async redeploy(): Promise<Deployment | undefined> {
		const link = this.link();
		if (!(await this.token())) {
			const choice = await vscode.window.showInformationMessage('Sign in to Vibe Deploy first.', 'Sign in');
			if (choice === 'Sign in') {
				await this.signIn();
			}
			return undefined;
		}
		if (!link) {
			const choice = await vscode.window.showInformationMessage('Link this folder to a Vibe Deploy project first.', 'Link project');
			if (choice === 'Link project') {
				await this.linkProject();
			}
			return undefined;
		}
		if (this.deploying) {
			void vscode.window.showInformationMessage(`${link.projectName} is already deploying. Wait for it to finish.`);
			return undefined;
		}
		this.deploying = true;
		this.prompt.close(); // started from the bottom bar or a command while the card was open
		const before = this.state;
		this.setStatus({ kind: 'deploying' });
		try {
			const api = await this.api();
			const manifest = await this.latestManifest(link.projectId);
			if (!manifest) {
				this.setStatus(before);
				void vscode.window.showInformationMessage(`${link.projectName} has no versions yet. Upload a ZIP on the website first.`);
				return undefined;
			}
			const local = await scanFolder(link.folder, this.cache);
			this.cache = local;
			const changes = compareWithManifest(manifest.files, local);
			if (changes.total === 0) {
				this.setStatus(before.kind === 'deploying' ? { kind: 'idle' } : before);
				void vscode.window.showInformationMessage(`Nothing changed since version ${manifest.number}.`);
				return undefined;
			}
			const built = await buildPatchForm(link.folder, manifest.number, changes);
			if (built.error !== undefined) {
				this.setStatus({ kind: 'failed', reason: built.error });
				void vscode.window.showErrorMessage(built.error);
				return undefined;
			}
			const started = await api.sendChanges(link.projectId, built.form);
			this.dismissed = '';
			this.appliedFixPaths.clear(); // NEW: they are in this version now
			this.log.info(`Sent ${countWords(changes.total)} as version ${started.version} (deployment #${started.deployment_id})`);
			this.setStatus({ kind: 'deploying', deploymentId: started.deployment_id });
			return await this.follow(api, link, started.deployment_id, started.version);
		} catch (error) {
			if (error instanceof ApiError && error.status === 401) {
				await this.signedOutByServer();
			} else if (error instanceof ApiError && error.status === 409) {
				// someone made a newer version (the website, another computer): send again on top of it
				// not waited for: an ignored message mustn't leave the extension stuck in "deploying"
				this.setStatus({ kind: 'idle' });
				void vscode.window.showWarningMessage(messageOf(error), 'Redeploy now').then((choice) => {
					if (choice === 'Redeploy now') {
						void this.redeploy();
					}
				});
			} else {
				this.setStatus({ kind: 'failed', reason: messageOf(error) });
				void vscode.window.showErrorMessage(messageOf(error));
			}
			return undefined;
		} finally {
			this.deploying = false;
			this.afterBusy();
		}
	}

	// NEW: asks every few seconds how the deployment is going, until it is live or failed
	private async follow(api: Api, link: Link, deploymentId: number, version: number): Promise<Deployment | undefined> {
		const started = Date.now();
		while (Date.now() - started < POLL_GIVE_UP_MS) {
			await new Promise((resolve) => setTimeout(resolve, this.pollMs));
			if (!(await this.token()) || this.link()?.projectId !== link.projectId) {
				return undefined; // signed out or linked elsewhere meanwhile: stop asking
			}
			let deployment: Deployment;
			try {
				deployment = await api.deployment(deploymentId);
			} catch (error) {
				if (error instanceof ApiError && error.status === 401) {
					throw error;
				}
				this.log.warn(`Couldn't get the deployment's progress: ${messageOf(error)}`);
				continue; // a hiccup: try again next time
			}
			if (deployment.status === 'live') {
				this.setStatus({ kind: 'live', deploymentId, version });
				void this.offerFixes(deploymentId); // NEW (fixes to your files)
				void vscode.window.showInformationMessage(`Version ${version} of ${link.projectName} is live.`, 'Open app').then((choice) => {
					if (choice === 'Open app' && deployment.url) {
						void this.openBrowser(deployment.url);
					}
				});
				return deployment;
			}
			if (deployment.status === 'failed') {
				this.setStatus({ kind: 'failed', deploymentId, version, reason: deployment.reason ?? undefined });
				void vscode.window.showErrorMessage(`Version ${version} of ${link.projectName} failed to deploy.`, 'See why').then((choice) => {
					if (choice === 'See why') {
						void this.openStatusPage();
					}
				});
				return deployment;
			}
		}
		return undefined; // still building after 45 minutes: the status bar keeps linking to the progress page
	}

	// ---------- browser pages ----------

	// NEW: "Vibe Deploy: Open project in browser"
	async openProject(): Promise<void> {
		const link = this.link();
		if (!link) {
			const choice = await vscode.window.showInformationMessage('Link this folder to a Vibe Deploy project first.', 'Link project');
			if (choice === 'Link project') {
				await this.linkProject();
			}
			return;
		}
		await this.openBrowser(`${this.websiteUrl}/projects/${link.projectId}`);
	}

	// ---------- fixes to your files ----------

	// NEW: the deployments whose fixes the user already answered (Apply, No thanks, or their files had it)
	private handledFixes(): number[] {
		return this.context.globalState.get<number[]>(FIXES_KEY, []);
	}

	private async markFixesHandled(deploymentId: number): Promise<void> {
		const handled = this.handledFixes().filter((id) => id !== deploymentId);
		handled.push(deploymentId);
		await this.context.globalState.update(FIXES_KEY, handled.slice(-200));
	}

	// NEW: the project's newest live deployment: did it use a fix the user hasn't answered yet?
	// first = when watching starts; otherwise (the window came back) at most once a minute
	async lookForFixes(first = false): Promise<void> {
		const link = this.link();
		if (!link || !this.watcher || !(await this.token())) {
			return;
		}
		if (!first && Date.now() - this.lastFixLook < FIX_LOOK_EVERY_MS) {
			return;
		}
		this.lastFixLook = Date.now();
		try {
			const deployments = await (await this.api()).projectDeployments(link.projectId);
			const live = deployments.find((deployment) => deployment.status === 'live');
			if (live && !this.handledFixes().includes(live.id)) {
				await this.offerFixes(live.id);
			}
		} catch (error) {
			this.log.warn(`Couldn't look for fixes: ${messageOf(error)}`);
		}
	}

	// NEW: from the website's "Apply in VS Code" button
	private async openFixesLink(query: URLSearchParams): Promise<void> {
		const deploymentId = Number(query.get('deployment'));
		const projectId = Number(query.get('project'));
		if (!Number.isInteger(deploymentId) || deploymentId <= 0) {
			return;
		}
		if (!(await this.token())) {
			void vscode.window.showInformationMessage('Sign in to Vibe Deploy first, then click Apply in VS Code again.', 'Sign in').then((choice) => {
				if (choice === 'Sign in') {
					void this.signIn();
				}
			});
			return;
		}
		const link = this.link();
		if (!link || (projectId && link.projectId !== projectId)) {
			void vscode.window.showInformationMessage(
				'Open the folder of that project in this window (and link it), then click Apply in VS Code again.');
			return;
		}
		await this.offerFixes(deploymentId, true);
	}

	// NEW: "Vibe Deploy fixed api.php so your app works. Put the fix in your files too?"
	// asked = the user clicked Apply in VS Code, so also say when there is nothing to do
	async offerFixes(deploymentId: number, asked = false): Promise<void> {
		const link = this.link();
		if (!link || this.offeringFixes || (!asked && this.handledFixes().includes(deploymentId))) {
			return;
		}
		this.offeringFixes = true;
		try {
			const fixes = await (await this.api()).fixes(deploymentId);
			if (fixes.project_id !== link.projectId || fixes.files.length === 0) {
				if (asked) {
					void vscode.window.showInformationMessage('That deployment has no fixes of ours to apply.');
				}
				return;
			}
			if (fixes.status !== 'live' && !asked) {
				return;
			}
			const plans: { file: FixedFile; uri: vscode.Uri; text: string }[] = [];
			const missing: string[] = [];
			const conflicts: string[] = [];
			for (const file of fixes.files) {
				const full = fileOnDisk(link.folder, file.local_path);
				let current: string | undefined;
				if (full) {
					try {
						current = await fs.readFile(full, 'utf8');
					} catch {
						current = undefined;
					}
				}
				if (!full || current === undefined) {
					missing.push(file.local_path);
					continue;
				}
				const next = planFile(current, file);
				if (next === null) {
					conflicts.push(file.local_path);
				} else if (next !== 'same') {
					plans.push({ file, uri: vscode.Uri.file(full), text: next });
				}
			}
			if (plans.length === 0 && missing.length === 0 && conflicts.length === 0) {
				await this.markFixesHandled(deploymentId);
				if (asked) {
					void vscode.window.showInformationMessage('Your files already have this fix. Nothing to change.');
				}
				return;
			}
			if (missing.length > 0 || conflicts.length > 0) {
				const parts: string[] = [];
				if (missing.length > 0) {
					parts.push(`${listWords(missing)} isn't in this folder`);
				}
				if (conflicts.length > 0) {
					parts.push(`${listWords(conflicts)} changed where we fixed it`);
				}
				const choice = await this.askFix(
					`Vibe Deploy fixed your app, but we didn't change your files: ${parts.join(', and ')}. Download the fixed file from the website and compare.`,
					['Open the website']);
				if (choice === 'Open the website') {
					await this.openBrowser(`${this.websiteUrl}/projects/${link.projectId}/deployments/${deploymentId}/success`);
				}
				return;
			}
			const names = listWords(plans.map((plan) => plan.file.local_path));
			const why = plans[0].file.explanation ? ` ${plans[0].file.explanation}` : '';
			let answer = await this.askFix(`Vibe Deploy fixed ${names} so your app works.${why} Put the fix in your files too?`, [APPLY_FIX, SEE_FIX, SKIP_FIX]);
			if (answer === SEE_FIX) {
				await this.showFixes(deploymentId, plans);
				answer = await this.askFix(`Put the fix to ${names} in your files?`, [APPLY_FIX, SKIP_FIX]);
			}
			if (answer === APPLY_FIX) {
				await this.applyFixes(plans);
				await this.markFixesHandled(deploymentId);
				void vscode.window.showInformationMessage(
					`Done: ${names} ${plans.length > 1 ? 'have' : 'has'} the fix. Undo with Cmd/Ctrl+Z if you change your mind. Your next redeploy includes it.`);
			} else if (answer === SKIP_FIX) {
				await this.markFixesHandled(deploymentId); // closed without answering: asked again another time
			}
		} catch (error) {
			if (error instanceof ApiError && error.status === 401) {
				await this.signedOutByServer();
			} else if (asked || error instanceof FixError) {
				void vscode.window.showErrorMessage(messageOf(error));
			} else {
				this.log.warn(`Couldn't check for fixes: ${messageOf(error)}`);
			}
		} finally {
			this.offeringFixes = false;
		}
	}

	// NEW: "See the change": VS Code's side-by-side view, your file on the left, with our fix on the right
	private async showFixes(deploymentId: number, plans: { file: FixedFile; uri: vscode.Uri; text: string }[]): Promise<void> {
		for (const plan of plans) {
			const key = `${deploymentId}:${plan.file.local_path}`;
			this.fixPreviews.set(key, plan.text);
			const fixed = vscode.Uri.from({ scheme: FIX_SCHEME, path: '/' + plan.file.local_path, query: key });
			const name = nodePath.basename(plan.file.local_path);
			await vscode.commands.executeCommand('vscode.diff', plan.uri, fixed, `${name}: your file ↔ with our fix`, { preview: plans.length === 1 });
		}
	}

	// NEW: one edit per file, so Cmd/Ctrl+Z undoes it like any other change; then saved
	private async applyFixes(plans: { file: FixedFile; uri: vscode.Uri; text: string }[]): Promise<void> {
		const edit = new vscode.WorkspaceEdit();
		const documents: vscode.TextDocument[] = [];
		for (const plan of plans) {
			const document = await vscode.workspace.openTextDocument(plan.uri);
			// open with unsaved changes: work from what's in the editor, so those changes aren't lost
			let text = plan.text;
			if (document.isDirty) {
				const next = planFile(document.getText(), plan.file);
				if (next === null) {
					throw new FixError(`${plan.file.local_path} has unsaved changes where we fixed it. Save or undo them, then try again.`);
				}
				if (next === 'same') {
					continue;
				}
				text = next;
			}
			documents.push(document);
			const whole = new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length));
			edit.replace(plan.uri, whole, text);
			this.appliedFixPaths.add(plan.file.local_path);
		}
		if (!(await vscode.workspace.applyEdit(edit))) {
			throw new Error('VS Code refused the change');
		}
		for (const document of documents) {
			await document.save();
		}
	}

	// NEW: clicking the status bar: the page that matches what it says
	async openStatusPage(): Promise<void> {
		const link = this.link();
		const state = this.state;
		if (!link) {
			return;
		}
		const deployments = `${this.websiteUrl}/projects/${link.projectId}/deployments`;
		if (state.kind === 'live') {
			await this.openBrowser(`${deployments}/${state.deploymentId}/success`);
		} else if (state.kind === 'failed' && state.deploymentId) {
			await this.openBrowser(`${deployments}/${state.deploymentId}/failed`);
		} else if (state.kind === 'failed') {
			void vscode.window.showErrorMessage(state.reason ?? 'The last redeploy failed.');
		} else if (state.kind === 'deploying' && state.deploymentId) {
			await this.openBrowser(`${deployments}/${state.deploymentId}`);
		} else {
			await this.openProject();
		}
	}

	// ---------- status bar ----------

	get statusText(): string {
		return this.status.text;
	}

	private setStatus(state: StatusState): void {
		this.state = state;
		const link = this.link();
		const name = link?.projectName ?? '';
		const item = this.status;
		item.backgroundColor = undefined;
		switch (state.kind) {
			case 'signedOut':
				item.text = '$(cloud-upload) Vibe Deploy: Sign in';
				item.tooltip = 'Sign in to Vibe Deploy to redeploy from here';
				item.command = 'vibeDeploy.signIn';
				break;
			case 'notLinked':
				item.text = '$(link) Vibe Deploy: Link project';
				item.tooltip = 'Choose which Vibe Deploy project this folder is';
				item.command = 'vibeDeploy.linkProject';
				break;
			case 'idle':
				item.text = `$(cloud-upload) ${name}`;
				item.tooltip = `Vibe Deploy: linked to ${name}. Click to redeploy now`;
				item.command = 'vibeDeploy.redeployNow';
				break;
			case 'deploying':
				item.text = '$(sync~spin) Vibe Deploy: deploying…';
				item.tooltip = `Deploying ${name}. Click to watch it on the website`;
				item.command = 'vibeDeploy.openStatusPage';
				break;
			case 'live':
				item.text = 'Vibe Deploy: ✓ Live';
				item.tooltip = `Version ${state.version} of ${name} is live. Click to see it`;
				item.command = 'vibeDeploy.openStatusPage';
				break;
			case 'failed':
				item.text = 'Vibe Deploy: ✗ Failed, click to see why';
				item.tooltip = state.reason ?? `The last redeploy of ${name} failed`;
				item.command = 'vibeDeploy.openStatusPage';
				item.backgroundColor = new vscode.ThemeColor('statusBarItem.errorBackground');
				break;
		}
		// nothing to show when no folder is open
		if ((vscode.workspace.workspaceFolders ?? []).length === 0) {
			item.hide();
		} else {
			item.show();
		}
	}

	private async showError(error: unknown): Promise<void> {
		if (error instanceof ApiError && error.status === 401) {
			await this.signedOutByServer();
			return;
		}
		void vscode.window.showErrorMessage(messageOf(error));
	}

	dispose(): void {
		this.stopWatching();
		for (const disposable of this.disposables) {
			disposable.dispose();
		}
	}
}

// NEW (fixes to your files): a reason in plain words, shown as it is
export class FixError extends Error {}

// NEW: plain words for any error (ApiError already has them)
export function messageOf(error: unknown): string {
	if (error instanceof ApiError || error instanceof FixError) {
		return error.message;
	}
	if (error instanceof Error && 'code' in error && (error as NodeJS.ErrnoException).code === 'ENOENT') {
		return 'The project folder couldn\'t be found. Was it moved or renamed? Link the project again.';
	}
	return 'Something went wrong. Try again, or open "Output > Vibe Deploy" to see what happened.';
}
