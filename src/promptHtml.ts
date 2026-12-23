// NEW: the page inside the yellow and black "Redeploy?" card. Kept apart from prompt.ts so it has no editor code in it.

export interface PromptPage {
	message: string;    // "3 files changed. Redeploy to my-app?"
	buttons: string[];  // the first one is the main (black) button
	logoUrl: string;
	cspSource: string;  // where the editor lets this page load the logo from
	nonce: string;      // only our own style and script may run
}

// NEW: project names come from the server, so they are never put in the page as HTML
export function escapeHtml(text: string): string {
	return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

export function promptHtml(page: PromptPage): string {
	// "3 files changed" is the title, "Redeploy to my-app?" the line below it
	const split = page.message.indexOf('. ');
	const title = split < 0 ? page.message : page.message.slice(0, split);
	const question = split < 0 ? '' : page.message.slice(split + 2);
	const buttons = page.buttons
		.map((label, index) => `<button type="button" class="${index === 0 ? 'main' : 'other'}" data-answer="${escapeHtml(label)}">${escapeHtml(label)}</button>`)
		.join('\n\t\t');
	return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${page.cspSource}; style-src 'nonce-${page.nonce}'; script-src 'nonce-${page.nonce}';">
<title>Vibe Deploy</title>
<style nonce="${page.nonce}">
	* { box-sizing: border-box; }
	body { margin: 0; padding: 8px; font-family: var(--vscode-font-family, system-ui, sans-serif); font-size: 13px; }
	main { background: #FFD60A; color: #0B0B0B; border-radius: 10px; padding: 12px; }
	header { display: flex; align-items: center; gap: 8px; }
	img { width: 32px; height: 32px; flex: none; }
	h1 { margin: 0; font-size: 14px; font-weight: 700; line-height: 1.3; }
	p { margin: 2px 0 0; line-height: 1.35; overflow-wrap: anywhere; }
	.buttons { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 10px; }
	button { font: inherit; font-weight: 600; border-radius: 6px; padding: 6px 12px; cursor: pointer; border: 1px solid #0B0B0B; }
	.main { background: #0B0B0B; color: #FFD60A; flex: 1 1 100%; }
	.main:hover { background: #2A2A2A; }
	.other { background: transparent; color: #0B0B0B; flex: 1 1 auto; }
	.other:hover { background: rgba(11, 11, 11, 0.12); }
	button:focus-visible { outline: 2px solid #0B0B0B; outline-offset: 2px; }
</style>
</head>
<body>
<main role="status">
	<header>
		<img src="${escapeHtml(page.logoUrl)}" alt="">
		<div><h1>${escapeHtml(title)}</h1><p>${escapeHtml(question)}</p></div>
	</header>
	<div class="buttons">
		${buttons}
	</div>
</main>
<script nonce="${page.nonce}">
	const editor = acquireVsCodeApi();
	for (const button of document.querySelectorAll('button')) {
		button.addEventListener('click', () => editor.postMessage({ answer: button.dataset.answer }));
	}
	editor.postMessage({ ready: true });
</script>
</body>
</html>`;
}
