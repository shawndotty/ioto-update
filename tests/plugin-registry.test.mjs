/**
 * `src/services/plugin-registry.ts` —— 插件注册表与 SSG 白名单。
 *
 * 注册表是「命令面板」与「设置页 Plugins Center」共用的唯一数据源，
 * 任何一条 URL 写错都会让一键安装静默失败，所以这里对结构做整体校验。
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import en from '../src/lang/locale/en.ts';
import {
	IOTO_PLUGINS,
	SSG_VIEW_ID_WHITELIST,
	isPluginVisible,
	isSSGViewIDAllowed,
} from '../src/services/plugin-registry.ts';

test('注册表 key 唯一', () => {
	const keys = IOTO_PLUGINS.map((entry) => entry.key);
	assert.equal(new Set(keys).size, keys.length);
});

test('每条注册项的 i18n key 都能在英文词典里找到', () => {
	const dictionary = new Set(Object.keys(en));
	for (const entry of IOTO_PLUGINS) {
		assert.ok(dictionary.has(entry.nameKey), `缺少 nameKey: ${entry.nameKey}`);
		assert.ok(dictionary.has(entry.descKey), `缺少 descKey: ${entry.descKey}`);
	}
});

test('每条注册项的 GitHub / Gitee 仓库地址与 key 对应', () => {
	for (const entry of IOTO_PLUGINS) {
		assert.match(
			entry.githubUrl,
			new RegExp(`^https://github\\.com/[^/]+/${entry.key}$`),
			`GitHub 地址异常: ${entry.key}`,
		);
		assert.match(
			entry.giteeUrl,
			new RegExp(`^https://gitee\\.com/[^/]+/${entry.key}$`),
			`Gitee 地址异常: ${entry.key}`,
		);
	}
});

test('有可见性门禁的条目为 SSG 与 OB Sync With MDB', () => {
	const gated = IOTO_PLUGINS.filter((entry) => entry.visibility);
	assert.deepEqual(
		gated.map((entry) => entry.key),
		['sync-script-generator', 'ob-sync-with-mdb'],
	);
});

test('isSSGViewIDAllowed 只认白名单内的 viewID', () => {
	for (const viewID of SSG_VIEW_ID_WHITELIST) {
		assert.equal(isSSGViewIDAllowed(viewID), true, viewID);
	}
	assert.equal(isSSGViewIDAllowed('viwNotWhitelisted'), false);
	assert.equal(isSSGViewIDAllowed(''), false);
	assert.equal(isSSGViewIDAllowed(undefined), false);
});

const findEntry = (key) => IOTO_PLUGINS.find((entry) => entry.key === key);

test('isPluginVisible：SSG 仅同步版可见', () => {
	const ssg = findEntry('sync-script-generator');
	assert.equal(isPluginVisible(ssg, SSG_VIEW_ID_WHITELIST[0]), true);
	assert.equal(isPluginVisible(ssg, 'viwNotWhitelisted'), false);
});

test('isPluginVisible：OB Sync With MDB 仅非同步版可见', () => {
	const mdb = findEntry('ob-sync-with-mdb');
	assert.equal(isPluginVisible(mdb, SSG_VIEW_ID_WHITELIST[0]), false);
	assert.equal(isPluginVisible(mdb, 'viwNotWhitelisted'), true);
	// fail-open：空 / 未拉取 viewID 时照常显示，不误伤功能
	assert.equal(isPluginVisible(mdb, ''), true);
	assert.equal(isPluginVisible(mdb, undefined), true);
});

test('isPluginVisible：无门禁条目始终可见', () => {
	const textPopup = findEntry('text-popup');
	assert.equal(isPluginVisible(textPopup, SSG_VIEW_ID_WHITELIST[0]), true);
	assert.equal(isPluginVisible(textPopup, 'viwNotWhitelisted'), true);
	assert.equal(isPluginVisible(textPopup, undefined), true);
});
