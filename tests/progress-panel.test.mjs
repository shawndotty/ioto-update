/**
 * `src/ui/progress-panel.ts` —— finished 后面板自动关闭的延迟判定。
 *
 * 这里只导入纯函数 `autoCloseDelayFor`，不实例化面板：
 * `tests/stubs/obsidian.mjs` 没有 createDiv，且测试环境无 DOM。
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { autoCloseDelayFor } from '../src/ui/progress-panel.ts';

function summary(overrides = {}) {
	return {
		total: 1,
		done: 1,
		wroteAnything: false,
		migratedIds: [],
		failed: 0,
		stages: [],
		...overrides,
	};
}

test('全部成功时 5 秒后自动关闭', () => {
	assert.equal(autoCloseDelayFor(summary({ failed: 0 })), 5000);
});

test('有失败条目时不调度自动关闭（保留面板看错误明细）', () => {
	assert.equal(autoCloseDelayFor(summary({ failed: 1 })), null);
});

test('有迁移 id 但无失败时仍按成功处理', () => {
	assert.equal(
		autoCloseDelayFor(summary({ failed: 0, migratedIds: ['old-id'] })),
		5000,
	);
});
