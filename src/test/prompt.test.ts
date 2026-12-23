// NEW: the yellow and black "Redeploy?" card, shown for real inside the test copy of VS Code.
import * as assert from 'assert';
import * as vscode from 'vscode';
import { ALWAYS, Controller, NOT_NOW, REDEPLOY } from '../controller';
import { promptHtml } from '../promptHtml';

const BUTTONS = [REDEPLOY, NOT_NOW, ALWAYS];

suite('Redeploy card', function () {
	this.timeout(20000);
	let controller: Controller;

	suiteSetup(async () => {
		const extension = vscode.extensions.getExtension<{ controller: Controller }>('vibedeploy.vibe-deploy');
		controller = (await extension!.activate()).controller;
		await controller.refresh(); // the start-up check closes the card when nobody is signed in: let it finish first
	});

	async function shown(): Promise<void> {
		// under the 6 seconds after which the normal pop-up would be used
		for (let i = 0; i < 115 && !controller.prompt.isShown; i++) {
			await new Promise((resolve) => setTimeout(resolve, 50));
		}
		assert.ok(controller.prompt.isShown, 'the card did not load');
	}

	test('the card opens, its page runs, and a button answers; then again for the next question', async () => {
		for (const button of [REDEPLOY, NOT_NOW]) {
			const answer = controller.prompt.ask('2 files changed. Redeploy to my-app?', BUTTONS);
			await shown();
			controller.prompt.received({ answer: 'something we never offered' });
			assert.ok(controller.prompt.isShown, 'an unknown answer is ignored');
			controller.prompt.received({ answer: button });
			assert.strictEqual(await answer, button);
			assert.ok(!controller.prompt.isShown);
		}
	});

	test('closing the card is no answer', async () => {
		const answer = controller.prompt.ask('1 file changed. Redeploy to my-app?', BUTTONS);
		await shown();
		controller.prompt.close();
		assert.strictEqual(await answer, undefined);
	});

	test('brand colours, and a project name can\'t add HTML', () => {
		const html = promptHtml({ message: '1 file changed. Redeploy to <img src=x>?', buttons: BUTTONS, logoUrl: 'logo.png', cspSource: 'https://x', nonce: 'abc' });
		assert.match(html, /#FFD60A/);
		assert.match(html, /#0B0B0B/);
		assert.ok(html.includes('Redeploy to &lt;img src=x&gt;?'));
		assert.ok(!html.includes('<img src=x>'));
	});
});
