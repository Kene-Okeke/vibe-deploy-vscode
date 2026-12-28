// NEW: a pretend Vibe Deploy server for the tests, on a random local port. It answers the few routes the
// extension uses, records every request, and checks sign-in the same way the real server does (PKCE)
import * as http from 'http';
import { AddressInfo } from 'net';
import { challengeOf } from '../pkce';

export interface Recorded {
	method: string;
	path: string;
	authorization?: string;
	contentType?: string;
	body: Buffer;
}

export class MockApi {
	readonly requests: Recorded[] = [];
	private server: http.Server | undefined;
	url = '';

	// what the server "knows", changed by the tests
	token = 'editor-token-123';
	codes = new Map<string, string>();       // one-time code -> challenge it was made for
	manifest: { number: number; root: string; files: Record<string, { sha256: string; size: number }> } | undefined;
	projects = [{ id: 7, name: 'my-app', subdomain: 'my-app' }];
	patchAnswer: { status: number; body: unknown } = {
		status: 202,
		body: { project_id: 7, version: 2, source_id: 20, deployment_id: 55, deployment_status: 'queued' },
	};
	deploymentStatuses: string[] = ['building', 'live']; // answered one after the other, the last one repeats
	// NEW (fixes to your files)
	deploymentList: { id: number; project_id: number; status: string }[] = [];
	fixes = new Map<number, unknown>(); // deployment id -> GET .../fixes answer
	// NEW (first deploy from VS Code): POST /api/v1/projects makes project 8 with deployment 56
	createAnswer: { status: number; body: unknown } = {
		status: 202,
		body: { project_id: 8, project_name: 'shop', subdomain: 'shop', source_id: 30, deployment_id: 56, deployment_status: 'queued' },
	};
	newDeploymentStatuses: string[] = ['building', 'live'];

	async start(): Promise<void> {
		this.server = http.createServer((request, response) => {
			const chunks: Buffer[] = [];
			request.on('data', (chunk: Buffer) => chunks.push(chunk));
			request.on('end', () => {
				const recorded: Recorded = {
					method: request.method ?? '',
					path: request.url ?? '',
					authorization: request.headers.authorization,
					contentType: request.headers['content-type'],
					body: Buffer.concat(chunks),
				};
				this.requests.push(recorded);
				const [status, body] = this.answer(recorded);
				response.writeHead(status, { 'Content-Type': 'application/json' });
				response.end(body === undefined ? '' : JSON.stringify(body));
			});
		});
		await new Promise<void>((resolve) => this.server!.listen(0, '127.0.0.1', resolve));
		this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
	}

	stop(): Promise<void> {
		return new Promise((resolve) => (this.server ? this.server.close(() => resolve()) : resolve()));
	}

	// NEW: the requests sent to one route
	sent(method: string, path: string): Recorded[] {
		return this.requests.filter((request) => request.method === method && request.path === path);
	}

	private signedIn(request: Recorded): boolean {
		return request.authorization === `Bearer ${this.token}`;
	}

	private answer(request: Recorded): [number, unknown] {
		const { method, path } = request;
		if (method === 'POST' && path === '/api/v1/editor/token') {
			const { code, verifier } = JSON.parse(request.body.toString()) as { code: string; verifier: string };
			const challenge = this.codes.get(code);
			this.codes.delete(code); // works once
			if (!challenge || challengeOf(verifier) !== challenge) {
				return [400, { detail: 'This sign-in link has expired or was already used.' }];
			}
			return [200, { access_token: this.token, token_type: 'bearer', username: 'tester' }];
		}
		if (!this.signedIn(request)) {
			return [401, { detail: 'Not signed in' }];
		}
		if (method === 'POST' && path === '/api/v1/auth/logout') {
			return [204, undefined];
		}
		if (method === 'GET' && path === '/api/v1/projects') {
			return [200, this.projects];
		}
		if (method === 'GET' && path === '/api/v1/projects/7') {
			return [200, this.projects[0]];
		}
		if (method === 'GET' && path === '/api/v1/projects/7/versions/latest/manifest') {
			return this.manifest ? [200, this.manifest] : [404, { detail: 'This project has no versions yet' }];
		}
		if (method === 'POST' && path === '/api/v1/projects/7/versions/patch') {
			return [this.patchAnswer.status, this.patchAnswer.body];
		}
		if (method === 'GET' && path === '/api/v1/projects/7/deployments') {
			return [200, this.deploymentList];
		}
		const fixes = /^\/api\/v1\/deployments\/(\d+)\/fixes$/.exec(path);
		if (method === 'GET' && fixes) {
			const id = Number(fixes[1]);
			return [200, this.fixes.get(id) ?? { deployment_id: id, project_id: 7, status: 'live', source: 'vscode', root: '', files: [] }];
		}
		if (method === 'POST' && path === '/api/v1/projects') {
			return [this.createAnswer.status, this.createAnswer.body];
		}
		if (method === 'GET' && path === '/api/v1/projects/8') {
			return [200, { id: 8, name: 'shop', subdomain: 'shop' }];
		}
		if (method === 'GET' && path === '/api/v1/projects/8/deployments') {
			return [200, []];
		}
		if (method === 'GET' && path === '/api/v1/deployments/56') {
			const status = this.newDeploymentStatuses.length > 1 ? this.newDeploymentStatuses.shift()! : this.newDeploymentStatuses[0];
			return [200, { id: 56, project_id: 8, status, url: 'https://shop.example.test', reason: status === 'failed' ? 'It broke' : null }];
		}
		if (method === 'GET' && path === '/api/v1/deployments/55') {
			const status = this.deploymentStatuses.length > 1 ? this.deploymentStatuses.shift()! : this.deploymentStatuses[0];
			return [200, { id: 55, project_id: 7, status, url: 'https://my-app.example.test', reason: status === 'failed' ? 'It broke' : null }];
		}
		return [404, { detail: 'Not Found' }];
	}
}

// NEW: reads a multipart request body the same way a server would
export async function formOf(request: Recorded): Promise<FormData> {
	return new Response(new Uint8Array(request.body), { headers: { 'Content-Type': request.contentType ?? '' } }).formData();
}
