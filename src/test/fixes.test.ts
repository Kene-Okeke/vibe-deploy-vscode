// NEW (fixes to your files): the rules for putting our fix in the user's own file
import * as assert from 'assert';
import * as path from 'path';
import { fileOnDisk, listWords, planFile } from '../fixes';

const FIX = { edits: [{ find: '\n<?php', replace: '<?php' }], after: "<?php // api\nRoute::get('/a');" };

suite('Fixes to your files', () => {
	test('the file as sent: the fix is made', () => {
		assert.strictEqual(planFile("\n<?php // api\nRoute::get('/a');", FIX), FIX.after);
	});

	test('changed elsewhere since: only the fix is made, the other change stays', () => {
		assert.strictEqual(planFile("\n<?php // api\nRoute::get('/a');\nRoute::get('/mine');", FIX), "<?php // api\nRoute::get('/a');\nRoute::get('/mine');");
	});

	test('already fixed: same', () => {
		assert.strictEqual(planFile(FIX.after, FIX), 'same');
		assert.strictEqual(planFile("<?php // api\r\nRoute::get('/a');", FIX), 'same');
	});

	test('Windows line endings stay', () => {
		assert.strictEqual(planFile("\r\n<?php // api\r\nRoute::get('/a');", FIX), "<?php // api\r\nRoute::get('/a');");
	});

	test('the fixed part was changed, or is there twice: not guessed', () => {
		assert.strictEqual(planFile('<?php // rewritten', FIX), null);
		assert.strictEqual(planFile('\n<?php a\n<?php b', FIX), null);
	});

	test('two edits on top of each other, in order', () => {
		const stacked = { after: "<?php // api v2\nRoute::get('/a');", edits: [FIX.edits[0], { find: '<?php // api', replace: '<?php // api v2' }] };
		assert.strictEqual(planFile("\n<?php // api\nRoute::get('/a');", stacked), stacked.after);
	});

	test('a path can never leave the project folder', () => {
		const folder = path.join(path.sep, 'work', 'app');
		assert.strictEqual(fileOnDisk(folder, 'backend/routes/api.php'), path.join(folder, 'backend', 'routes', 'api.php'));
		assert.strictEqual(fileOnDisk(folder, '../secret.txt'), undefined);
		assert.strictEqual(fileOnDisk(folder, '/etc/passwd'), undefined);
		assert.strictEqual(fileOnDisk(folder, 'a//b'), undefined);
		assert.strictEqual(fileOnDisk(folder, 'a\\..\\b'), undefined);
	});

	test('names in a sentence', () => {
		assert.strictEqual(listWords(['a']), 'a');
		assert.strictEqual(listWords(['a', 'b', 'c']), 'a, b and c');
	});
});
