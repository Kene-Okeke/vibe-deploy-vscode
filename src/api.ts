// NEW: everything the extension asks the Vibe Deploy server. Plain Node fetch (no VS Code),
// so the tests can point it at a pretend server. The token only ever travels in the Authorization header.
import { DeploymentFixes } from './fixes';
import { ManifestFile } from './scan';

export type DeploymentStatus = 'queued' | 'building' | 'live' | 'failed';

export interface Project {
	id: number;
	name: string;
	subdomain?: string | null;
}

export interface Manifest {
	number: number;
	root: string;
	files: Record<string, ManifestFile>;
}

export interface VersionStarted {
	project_id: number;
	version: number;
	source_id: number;
	deployment_id: number;
	deployment_status: DeploymentStatus;
}

// NEW (first deploy from VS Code): the answer to POST /api/v1/projects
export interface ProjectStarted {
	project_id: number;
	project_name: string;
	subdomain?: string | null;
	source_id: number;
	deployment_id: number;
	deployment_status: DeploymentStatus;
}

export interface Deployment {
	id: number;
	project_id: number;
	status: DeploymentStatus;
	url?: string | null;
	step?: string | null;
	reason?: string | null;
}

export interface SignedIn {
	access_token: string;
	username: string;
}

// NEW: a refusal from the server, with its plain-words reason (status 401 means the token no longer works)
export class ApiError extends Error {
	constructor(readonly status: number, message: string) {
		super(message);
		this.name = 'ApiError';
	}
}

// NEW: the server's reason in plain words. FastAPI sends {"detail": "..."} or a list for bad form fields
async function reasonOf(response: Response): Promise<string> {
	try {
		const body = (await response.json()) as { detail?: unknown };
		if (typeof body.detail === 'string') {
			return body.detail;
		}
	} catch {
		// not JSON: fall through to a general message
	}
	if (response.status === 401) {
		return 'You are signed out. Run "Vibe Deploy: Sign in".';
	}
	if (response.status === 404) {
		return 'Not found. The project may have been deleted.';
	}
	if (response.status >= 500) {
		return 'Vibe Deploy is having trouble right now. Try again in a minute.';
	}
	return `Vibe Deploy refused the request (${response.status}).`;
}

export class Api {
	// baseUrl is the API address, e.g. https://vibedeploy.org or http://localhost:8000 (no trailing slash needed)
	constructor(private readonly baseUrl: string, private readonly token?: string) {}

	private url(path: string): string {
		return this.baseUrl.replace(/\/+$/, '') + path;
	}

	// NEW: one request, turning network failures and refusals into ApiError with plain words
	private async request<T>(method: string, path: string, body?: string | FormData, json = false): Promise<T> {
		const headers: Record<string, string> = {};
		if (this.token) {
			headers.Authorization = `Bearer ${this.token}`;
		}
		if (json) {
			headers['Content-Type'] = 'application/json';
		}
		let response: Response;
		try {
			response = await fetch(this.url(path), { method, headers, body });
		} catch {
			throw new ApiError(0, `Can't reach Vibe Deploy at ${this.baseUrl}. Check your internet connection (or the "Vibe Deploy: Api Url" setting).`);
		}
		if (!response.ok) {
			throw new ApiError(response.status, await reasonOf(response));
		}
		if (response.status === 204) {
			return undefined as T;
		}
		return (await response.json()) as T;
	}

	// NEW: the one-time code (from the website's Allow button) and our secret -> a long-lived token
	exchangeCode(code: string, verifier: string): Promise<SignedIn> {
		return this.request('POST', '/api/v1/editor/token', JSON.stringify({ code, verifier }), true);
	}

	// NEW: sign out: the server forgets this token (it also disappears from the website's Connected editors)
	signOut(): Promise<void> {
		return this.request('POST', '/api/v1/auth/logout');
	}

	me(): Promise<{ username: string }> {
		return this.request('GET', '/api/v1/auth/me');
	}

	projects(): Promise<Project[]> {
		return this.request('GET', '/api/v1/projects');
	}

	project(projectId: number): Promise<Project> {
		return this.request('GET', `/api/v1/projects/${projectId}`);
	}

	// NEW: the latest version's file list (404 when the project has no versions yet)
	latestManifest(projectId: number): Promise<Manifest> {
		return this.request('GET', `/api/v1/projects/${projectId}/versions/latest/manifest`);
	}

	// NEW: send only what changed. 409 means someone made a newer version meanwhile
	sendChanges(projectId: number, form: FormData): Promise<VersionStarted> {
		return this.request('POST', `/api/v1/projects/${projectId}/versions/patch`, form);
	}

	// NEW (first deploy from VS Code): a new project from a ZIP of the folder, deployed straight away.
	// The same request as the website's ZIP upload, marked as coming from VS Code
	createProject(name: string, zip: Buffer): Promise<ProjectStarted> {
		const form = new FormData();
		form.append('project_name', name);
		form.append('source', 'vscode');
		form.append('file', new Blob([new Uint8Array(zip)], { type: 'application/zip' }), 'project.zip');
		return this.request('POST', '/api/v1/projects', form);
	}

	deployment(deploymentId: number): Promise<Deployment> {
		return this.request('GET', `/api/v1/deployments/${deploymentId}`);
	}

	// NEW (fixes to your files): the project's deployments, newest first
	projectDeployments(projectId: number): Promise<Deployment[]> {
		return this.request('GET', `/api/v1/projects/${projectId}/deployments`);
	}

	// NEW (fixes to your files): the fixes a deployment used, file by file, with where each file is in the project
	fixes(deploymentId: number): Promise<DeploymentFixes> {
		return this.request('GET', `/api/v1/deployments/${deploymentId}/fixes`);
	}
}
