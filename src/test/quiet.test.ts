// NEW: waiting for a quiet moment after saves (the 15-second wait, shortened here)
import * as assert from 'assert';
import { QuietTimer, QUIET_MS } from '../quiet';

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

suite('Waiting for quiet', () => {
	test('waits 15 seconds by default', () => {
		assert.strictEqual(QUIET_MS, 15000);
	});

	test('many saves in a row give one call, after the last save', async () => {
		let calls = 0;
		const timer = new QuietTimer(() => calls++, 120);
		timer.poke();
		await wait(60);
		timer.poke();
		await wait(60);
		timer.poke();
		await wait(60);
		assert.strictEqual(calls, 0, 'still saving: not yet');
		assert.strictEqual(timer.waiting, true);
		await wait(150);
		assert.strictEqual(calls, 1);
		assert.strictEqual(timer.waiting, false);
	});

	test('stopping cancels the wait', async () => {
		let calls = 0;
		const timer = new QuietTimer(() => calls++, 50);
		timer.poke();
		timer.dispose();
		await wait(100);
		assert.strictEqual(calls, 0);
	});
});
