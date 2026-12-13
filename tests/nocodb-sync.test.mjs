/**
 * `src/services/db-syncer/nocodb-sync.ts` —— Airtable(NocoDB 兼容) 拉取与落盘。
 *
 * 这部分负责把多语言列（TitleEN / MDTW …）折叠成统一的 Title/MD/SubFolder，
 * 并决定「新建 / 修改 / 直接写配置目录」。文件名清洗与 MyIOTO 子目录归一化
 * 一旦回归，会把用户已有的模板目录写成新目录，属于高风险区，所以逐条钉住。
 *
 * 网络用 `globalThis.fetch` 桩替换；Vault 用内存 Map 模拟。
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { NocoDB } from '../src/services/db-syncer/nocodb.ts';
import { NocoDBSync } from '../src/services/db-syncer/nocodb-sync.ts';
import {
	parsePartFileName,
	makePartFileName,
	concatBytes,
	shortHash,
	resolveAttachmentConfig,
} from '../src/services/db-syncer/attachment-sync.ts';
import { notices } from './stubs/obsidian.mjs';

/** 造一个只存在内存里的最小 Vault。 */
function createVault({ files = {}, folders = [] } = {}) {
	const fileMap = new Map(Object.entries(files));
	const folderSet = new Set(folders);
	const writes = [];
	const modified = [];
	const created = [];
	const binaryWrites = [];
	return {
		files: fileMap,
		folders: folderSet,
		writes,
		modified,
		created,
		binaryWrites,
		async exists(path) {
			return fileMap.has(path) || folderSet.has(path);
		},
		async createFolder(path) {
			folderSet.add(path);
		},
		async create(path, content) {
			created.push(path);
			fileMap.set(path, content);
		},
		getFileByPath(path) {
			return fileMap.has(path) ? { path } : null;
		},
		getAbstractFileByPath(path) {
			return fileMap.has(path) ? { path } : null;
		},
		async modify(file, content) {
			modified.push(file.path);
			fileMap.set(file.path, content);
		},
		async modifyBinary(file, buffer) {
			const bytes = new Uint8Array(buffer);
			binaryWrites.push({ path: file.path, bytes });
			fileMap.set(file.path, bytes);
		},
		adapter: {
			async write(path, content) {
				writes.push({ path, content });
				fileMap.set(path, content);
			},
			async writeBinary(path, buffer) {
				const bytes = new Uint8Array(buffer);
				binaryWrites.push({ path, bytes });
				fileMap.set(path, bytes);
			},
		},
	};
}

function createSync({ table, appOverrides = {}, fields, options = {} } = {}) {
	const nocodb = new NocoDB({
		apiKey: 'airtable-token',
		tables: table ? [table] : [],
		iotoUpdate: true,
		syncSettings: { recordFieldsNames: fields },
	});
	const vault = createVault(appOverrides);
	const app = { vault };
	return { sync: new NocoDBSync(nocodb, app, options), vault };
}

/** 用一次性的 fetch 桩替换全局 fetch，返回调用记录。 */
function stubFetch(responses) {
	const calls = [];
	const queue = [...responses];
	globalThis.fetch = async (url, options) => {
		calls.push({ url, options });
		const response = queue.shift() ?? { ok: true, status: 200, json: async () => ({ records: [] }) };
		if (response instanceof Error) throw response;
		return response;
	};
	return calls;
}

const TABLE = {
	baseID: 'appBase',
	tableID: 'tblTable',
	viewID: 'viwView',
	targetFolderPath: 'IOTO',
};

test('convertToValidFileName 逐字符替换非法字符并保留中文', () => {
	const { sync } = createSync();
	// 每个非法字符各替换成一个 `-`（不合并连续短横线），因此全角括号两侧会留下双横线
	assert.equal(sync.convertToValidFileName('a/b\\c:d"e\'f(g)h'), 'a-b-c-d-e-f-g-h');
	assert.equal(sync.convertToValidFileName('a（b）'), 'a-b-');
	assert.equal(sync.convertToValidFileName('笔记.v1*'), '笔记-v1-');
	assert.equal(sync.convertToValidFileName('  padded  '), 'padded');
});

test('fetchRecordsFromSource 用本地化列名请求，并折叠成 Title/MD/SubFolder', async () => {
	const { sync } = createSync({
		table: TABLE,
		fields: { title: 'TitleEN', content: 'MDEN', subFolder: 'SubFolderEN' },
	});
	const calls = stubFetch([
		{
			ok: true,
			status: 200,
			json: async () => ({
				records: [
					{
						fields: {
							TitleEN: 'Hello',
							SubFolderEN: 'docs',
							MDEN: '# body',
							Extension: 'md',
							UpdatedIn: 7,
						},
					},
				],
			}),
		},
	]);

	const records = await sync.fetchRecordsFromSource(TABLE);

	assert.equal(calls.length, 1);
	assert.ok(calls[0].url.includes('view=viwView'));
	for (const field of ['TitleEN', 'MDEN', 'SubFolderEN', 'Extension']) {
		assert.ok(
			calls[0].url.includes(`fields%5B%5D=${field}`),
			`缺少字段 ${field}: ${calls[0].url}`,
		);
	}
	assert.equal(calls[0].options.headers.Authorization, 'Bearer airtable-token');
	assert.deepEqual(records[0].fields, {
		Title: 'Hello',
		SubFolder: 'docs',
		MD: '# body',
		Extension: 'md',
		UpdatedIn: 7,
	});
});

test('fetchRecordsFromSource 在空结果时返回空数组', async () => {
	const { sync } = createSync({ table: TABLE });
	stubFetch([{ ok: true, status: 200, json: async () => ({ records: [] }) }]);
	assert.deepEqual(await sync.fetchRecordsFromSource(TABLE), []);
});

test('getAllRecordsFromTable 按 offset 分页累计', async () => {
	const { sync } = createSync({ table: TABLE });
	const calls = stubFetch([
		{ ok: true, status: 200, json: async () => ({ records: [{ id: 1 }], offset: 'next' }) },
		{ ok: true, status: 200, json: async () => ({ records: [{ id: 2 }] }) },
	]);

	const records = await sync.getAllRecordsFromTable('https://api.airtable.com/v0/app/tbl?');
	assert.deepEqual(records, [{ id: 1 }, { id: 2 }]);
	assert.equal(calls.length, 2);
	assert.ok(calls[1].url.endsWith('next'));
});

test('getAllRecordsFromTable 遇 401 时提示 token 失效并返回空数组', async () => {
	const { sync } = createSync({ table: TABLE });
	stubFetch([{ ok: false, status: 401, json: async () => ({}) }]);

	notices.length = 0;
	assert.deepEqual(await sync.getAllRecordsFromTable('https://api.airtable.com/v0/app/tbl?'), []);
	assert.ok(notices.includes('API Token Invalid'));
});

test('quiet 模式下 401 静音：不弹 token 失效 Notice，仍返回空数组', async () => {
	const { sync } = createSync({ table: TABLE, options: { quiet: true } });
	stubFetch([{ ok: false, status: 401, json: async () => ({}) }]);

	notices.length = 0;
	assert.deepEqual(
		await sync.getAllRecordsFromTable('https://api.airtable.com/v0/app/tbl?'),
		[],
	);
	assert.deepEqual(notices, [], '单命令静音时 token 失效不该弹 Notice');
});

test('createOrUpdateNotesInOBFromSourceTable 新建文件并清洗文件名', async () => {
	const { sync, vault } = createSync({ table: { ...TABLE, intialSetup: true } });
	stubFetch([
		{
			ok: true,
			status: 200,
			json: async () => ({
				records: [
					{
						fields: {
							Title: 'New:File',
							SubFolder: 'docs/MyIOTO-3-1-2',
							MD: 'body',
							Extension: 'md',
						},
					},
				],
			}),
		},
	]);

	await sync.createOrUpdateNotesInOBFromSourceTable({ ...TABLE, intialSetup: true });

	assert.deepEqual(vault.created, ['IOTO/docs/MyIOTO/New-File.md']);
	assert.equal(vault.files.get('IOTO/docs/MyIOTO/New-File.md'), 'body');
});

test('intialSetup 归一化支持多位数版本段，且不误伤同名前缀目录', async () => {
	const { sync, vault } = createSync({ table: { ...TABLE, intialSetup: true } });
	stubFetch([
		{
			ok: true,
			status: 200,
			json: async () => ({
				records: [
					{ fields: { Title: 'Big', SubFolder: 'docs/MyIOTO-10-12-3', MD: 'a' } },
					{ fields: { Title: 'Small', SubFolder: 'docs/MyIOTO-1-10-1', MD: 'b' } },
					{ fields: { Title: 'Other', SubFolder: 'docs/MyIOTOX-1-2-3', MD: 'c' } },
				],
			}),
		},
	]);

	await sync.createOrUpdateNotesInOBFromSourceTable({ ...TABLE, intialSetup: true });

	assert.deepEqual(vault.created.sort(), [
		'IOTO/docs/MyIOTO/Big.md',
		'IOTO/docs/MyIOTO/Small.md',
		'IOTO/docs/MyIOTOX-1-2-3/Other.md',
	]);
});

test('createOrUpdateNotesInOBFromSourceTable 对已存在文件走 modify', async () => {
	const { sync, vault } = createSync({
		table: TABLE,
		appOverrides: { files: { 'IOTO/Existing.md': 'old' } },
	});
	stubFetch([
		{
			ok: true,
			status: 200,
			json: async () => ({
				records: [{ fields: { Title: 'Existing', MD: 'new' } }],
			}),
		},
	]);

	await sync.createOrUpdateNotesInOBFromSourceTable(TABLE);

	assert.deepEqual(vault.modified, ['IOTO/Existing.md']);
	assert.equal(vault.files.get('IOTO/Existing.md'), 'new');
	assert.equal(vault.created.length, 0, '已存在时不应再 create');
});

test('createOrUpdateNotesInOBFromSourceTable 对配置目录内的文件直接走 adapter.write', async () => {
	const { sync, vault } = createSync({
		table: { ...TABLE, targetFolderPath: '.obsidian' },
		appOverrides: { files: { '.obsidian/snippets/Existing.css': 'old' } },
	});
	stubFetch([
		{
			ok: true,
			status: 200,
			json: async () => ({
				records: [
					{
						fields: {
							Title: 'Existing',
							SubFolder: 'snippets',
							MD: 'new css',
							Extension: 'css',
						},
					},
				],
			}),
		},
	]);

	await sync.createOrUpdateNotesInOBFromSourceTable({
		...TABLE,
		targetFolderPath: '.obsidian',
	});

	assert.deepEqual(vault.writes, [
		{ path: '.obsidian/snippets/Existing.css', content: 'new css' },
	]);
	assert.equal(vault.modified.length, 0, '配置目录不走 vault.modify');
});

test('quiet 模式下写配置目录失败：静音，不弹 Failed to write file', async () => {
	const { sync, vault } = createSync({
		table: { ...TABLE, targetFolderPath: '.obsidian' },
		appOverrides: { files: { '.obsidian/snippets/Existing.css': 'old' } },
		options: { quiet: true },
	});
	vault.adapter.write = async () => {
		throw new Error('disk full');
	};
	stubFetch([
		{
			ok: true,
			status: 200,
			json: async () => ({
				records: [
					{
						fields: {
							Title: 'Existing',
							SubFolder: 'snippets',
							MD: 'new css',
							Extension: 'css',
						},
					},
				],
			}),
		},
	]);

	notices.length = 0;
	await sync.createOrUpdateNotesInOBFromSourceTable({
		...TABLE,
		targetFolderPath: '.obsidian',
	});
	assert.deepEqual(notices, [], 'quiet 时写失败也不该弹 Notice');
});

test('createOrUpdateNotesInOBFromSourceTable 分批处理并在结束后提示完成', async () => {
	const { sync } = createSync({ table: TABLE });
	const records = Array.from({ length: 12 }, (_, index) => ({
		fields: { Title: `Note${index}`, MD: String(index) },
	}));
	stubFetch([{ ok: true, status: 200, json: async () => ({ records }) }]);

	notices.length = 0;
	await sync.createOrUpdateNotesInOBFromSourceTable(TABLE);

	assert.ok(notices.includes('There are 2 files needed to be processed.'));
	assert.ok(notices.includes('All Finished.'));
});

// ─────────────────────────────────────────────────────────────────────────────
// 附件下载/还原通道（Plan P1~P6）：纯算法 + 取数列 + 列预检 + 分流 + 合并校验
// ─────────────────────────────────────────────────────────────────────────────

const META_COLUMNS_OK = {
	ok: true,
	status: 200,
	json: async () => ({
		tables: [{
			id: 'tblTable',
			fields: [
				{ name: 'Attachment' },
				{ name: 'AttachmentChunks' },
				{ name: 'AttachmentSize' },
				{ name: 'AttachmentHash' },
			],
		}],
	}),
};

function bytesResponse(bytes) {
	const copy = Uint8Array.from(bytes);
	return { ok: true, status: 200, arrayBuffer: async () => copy.buffer };
}

function recordsResponse(records) {
	return { ok: true, status: 200, json: async () => ({ records }) };
}

const ATTACH_TABLE = { ...TABLE, attachmentSync: { enabled: true } };

test('resolveAttachmentConfig 默认关，attachmentField 缺省 Attachment', () => {
	assert.deepEqual(resolveAttachmentConfig(), {
		enabled: false,
		attachmentField: 'Attachment',
		extensions: [],
		skipDownload: false,
	});
	assert.equal(resolveAttachmentConfig(ATTACH_TABLE).enabled, true);
});

test('parsePartFileName / makePartFileName 与新版命名口径一致', () => {
	assert.equal(parsePartFileName('photo.png'), null);
	const parsed = parsePartFileName('doc.part01-02.png');
	assert.deepEqual(parsed, { base: 'doc', ext: 'png', index: 1, total: 2, name: 'doc.png' });
	assert.equal(parsePartFileName('doc.part03-02.png'), null, 'index 不能大于 total');
	assert.equal(parsePartFileName('doc.part00-02.png'), null, 'index 从 1 起');
	assert.equal(makePartFileName('doc.png', 1, 2), 'doc.part01-02.png');
	assert.equal(makePartFileName('doc.png', 2, 2), 'doc.part02-02.png');
});

test('concatBytes 按序合并，shortHash 为 FNV-1a 8 位十六进制', () => {
	assert.deepEqual(
		Array.from(concatBytes([new Uint8Array([1, 2]), new Uint8Array([3])])),
		[1, 2, 3],
	);
	assert.equal(shortHash(new Uint8Array()), '811c9dc5');
	assert.match(shortHash(new Uint8Array([1, 2, 3])), /^[0-9a-f]{8}$/);
});

test('P2 开启附件时 fetchRecordsFromSource 追加附件四列到 URL', async () => {
	const { sync } = createSync({ table: ATTACH_TABLE });
	const calls = stubFetch([recordsResponse([])]);

	await sync.fetchRecordsFromSource(ATTACH_TABLE);

	assert.equal(calls.length, 1);
	for (const field of ['Attachment', 'AttachmentChunks', 'AttachmentSize', 'AttachmentHash']) {
		assert.ok(
			calls[0].url.includes(`fields%5B%5D=${field}`),
			`缺少附件列 ${field}: ${calls[0].url}`,
		);
	}
});

test('P5 附件记录命中分流：写二进制附件、不写 .md', async () => {
	const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
	const bytesHex = shortHash(bytes);
	const { sync, vault } = createSync({ table: ATTACH_TABLE });
	const calls = stubFetch([
		META_COLUMNS_OK,
		recordsResponse([{
			id: 'rec1',
			fields: {
				Title: 'Pic',
				Extension: 'png',
				Attachment: [{ id: 'att1', filename: 'photo.png', url: 'https://signed/photo.png' }],
				AttachmentSize: bytes.length,
				AttachmentHash: bytesHex,
			},
		}]),
		bytesResponse(bytes),
	]);

	await sync.createOrUpdateNotesInOBFromSourceTable(ATTACH_TABLE);

	assert.equal(calls.length, 3, '应依次为：列预检 → 取数 → 附件字节');
	assert.deepEqual(vault.created, ['IOTO/Pic.png']);
	assert.ok(!vault.created.some((p) => p.endsWith('.md')), '命中附件分流不应写 .md');
	assert.equal(vault.binaryWrites.length, 1);
	assert.deepEqual(Array.from(vault.binaryWrites[0].bytes), Array.from(bytes));
});

test('P6 分片按序合并 + size/hash 校验通过才落盘', async () => {
	const part1 = new Uint8Array([1, 2, 3]);
	const part2 = new Uint8Array([4, 5]);
	const merged = concatBytes([part1, part2]);
	const { sync, vault } = createSync({ table: ATTACH_TABLE });
	stubFetch([
		META_COLUMNS_OK,
		recordsResponse([{
			id: 'rec1',
			fields: {
				Title: 'Doc',
				Extension: 'png',
				Attachment: [
					{ id: 'p1', filename: 'doc.part02-02.png', url: 'https://signed/p2' },
					{ id: 'p2', filename: 'doc.part01-02.png', url: 'https://signed/p1' },
				],
				AttachmentChunks: 2,
				AttachmentSize: merged.length,
				AttachmentHash: shortHash(merged),
			},
		}]),
		bytesResponse(part1),
		bytesResponse(part2),
	]);

	await sync.createOrUpdateNotesInOBFromSourceTable(ATTACH_TABLE);

	assert.equal(vault.binaryWrites.length, 1);
	assert.equal(vault.binaryWrites[0].path, 'IOTO/Doc.png');
	assert.deepEqual(Array.from(vault.binaryWrites[0].bytes), [1, 2, 3, 4, 5], '乱序返回也要按 index 拼');
});

test('P6 size 不符时不写文件，仅提示校验失败', async () => {
	const bytes = new Uint8Array([1, 2, 3]);
	const { sync, vault } = createSync({ table: ATTACH_TABLE });
	notices.length = 0;
	stubFetch([
		META_COLUMNS_OK,
		recordsResponse([{
			id: 'rec1',
			fields: {
				Title: 'Bad',
				Extension: 'png',
				Attachment: [{ id: 'att1', filename: 'bad.png', url: 'https://signed/bad' }],
				AttachmentSize: 999,
				AttachmentHash: shortHash(bytes),
			},
		}]),
		bytesResponse(bytes),
	]);

	await sync.createOrUpdateNotesInOBFromSourceTable(ATTACH_TABLE);

	assert.equal(vault.binaryWrites.length, 0, '校验不符绝不落盘');
	assert.ok(notices.some((n) => n.includes('size or hash mismatch')));
});

test('P4 签名 URL 过期时按 recordId 刷新 URL 再重试', async () => {
	const bytes = new Uint8Array([9, 8, 7]);
	const { sync, vault } = createSync({ table: ATTACH_TABLE });
	const calls = stubFetch([
		META_COLUMNS_OK,
		recordsResponse([{
			id: 'rec1',
			fields: {
				Title: 'Expired',
				Extension: 'png',
				Attachment: [{ id: 'att1', filename: 'expired.png', url: 'https://signed/expired' }],
				AttachmentSize: bytes.length,
				AttachmentHash: shortHash(bytes),
			},
		}]),
		{ ok: false, status: 403 },
		{ ok: true, status: 200, json: async () => ({ fields: { Attachment: [{ id: 'att1', url: 'https://signed/fresh' }] } }) },
		bytesResponse(bytes),
	]);

	await sync.createOrUpdateNotesInOBFromSourceTable(ATTACH_TABLE);

	assert.equal(calls.length, 5, '列预检 + 取数 + 旧 URL + 刷新记录 + 新 URL');
	assert.ok(calls[3].url.includes('/rec1'), '刷新必须按 recordId GET 单条记录');
	assert.equal(calls[3].options.headers.Authorization, 'Bearer airtable-token');
	assert.equal(calls[4].url, 'https://signed/fresh');
	assert.deepEqual(Array.from(vault.binaryWrites[0].bytes), [9, 8, 7]);
});

test('P5 Extension 列缺失时从首个附件名反推 ext，仍落正确后缀', async () => {
	const bytes = new Uint8Array([7, 7]);
	const { sync, vault } = createSync({ table: ATTACH_TABLE });
	stubFetch([
		META_COLUMNS_OK,
		recordsResponse([{
			id: 'rec1',
			fields: {
				Title: 'NoExt',
				Attachment: [{ id: 'p1', filename: 'noext.part01-01.png', url: 'https://signed/p1' }],
				AttachmentSize: bytes.length,
				AttachmentHash: shortHash(bytes),
			},
		}]),
		bytesResponse(bytes),
	]);

	await sync.createOrUpdateNotesInOBFromSourceTable(ATTACH_TABLE);

	assert.equal(vault.binaryWrites.length, 1);
	assert.equal(vault.binaryWrites[0].path, 'IOTO/NoExt.png', '分片名反推出的 ext 应作为后缀');
	assert.ok(!vault.created.some((p) => p.endsWith('.')));
});

test('P3 列缺失时跳过整表，不再发起取数请求', async () => {
	const { sync, vault } = createSync({ table: ATTACH_TABLE });
	const calls = stubFetch([{
		ok: true,
		status: 200,
		json: async () => ({ tables: [{ id: 'tblTable', fields: [{ name: 'Attachment' }] }] }),
	}]);
	notices.length = 0;

	await sync.createOrUpdateNotesInOBFromSourceTable(ATTACH_TABLE);

	assert.equal(calls.length, 1, '缺列时只发了一次 meta 预检，不应继续取数');
	assert.equal(vault.created.length, 0);
	assert.equal(vault.binaryWrites.length, 0);
	assert.ok(notices.some((n) => n.includes('columns missing')));
});

test('P1 未开附件时行为与基线一致：即使带 Attachment 列也照写 .md', async () => {
	const { sync, vault } = createSync({ table: TABLE });
	stubFetch([recordsResponse([{
		fields: {
			Title: 'Text',
			Extension: 'md',
			MD: 'body',
			Attachment: [{ id: 'att1', filename: 'raw.png', url: 'https://signed/raw' }],
		},
	}])]);

	await sync.createOrUpdateNotesInOBFromSourceTable(TABLE);

	assert.deepEqual(vault.created, ['IOTO/Text.md']);
	assert.equal(vault.files.get('IOTO/Text.md'), 'body');
	assert.equal(vault.binaryWrites.length, 0, '未开附件绝不碰二进制写入');
});

test('P6 skipDownload 只记跳过：不下载、不写 .md', async () => {
	const table = { ...TABLE, attachmentSync: { enabled: true, skipDownload: true } };
	const { sync, vault } = createSync({ table });
	const calls = stubFetch([
		META_COLUMNS_OK,
		recordsResponse([{
			id: 'rec1',
			fields: {
				Title: 'Skipped',
				Extension: 'png',
				Attachment: [{ id: 'att1', filename: 'skipped.png', url: 'https://signed/skipped' }],
			},
		}]),
	]);
	notices.length = 0;

	await sync.createOrUpdateNotesInOBFromSourceTable(table);

	assert.equal(calls.length, 2, 'skipDownload 不应发起附件字节请求');
	assert.equal(vault.binaryWrites.length, 0);
	assert.equal(vault.created.length, 0);
	assert.ok(notices.some((n) => n.includes('download skipped')));
});

test('P6 分片不齐时原样落盘已取到的片并告警，不拼错文件', async () => {
	const part1 = new Uint8Array([1, 2]);
	const { sync, vault } = createSync({ table: ATTACH_TABLE });
	notices.length = 0;
	stubFetch([
		META_COLUMNS_OK,
		recordsResponse([{
			id: 'rec1',
			fields: {
				Title: 'Partial',
				Extension: 'png',
				Attachment: [{ id: 'p1', filename: 'partial.part01-02.png', url: 'https://signed/p1' }],
			},
		}]),
		bytesResponse(part1),
	]);

	await sync.createOrUpdateNotesInOBFromSourceTable(ATTACH_TABLE);

	assert.equal(vault.binaryWrites.length, 1);
	assert.equal(vault.binaryWrites[0].path, 'IOTO/partial.part01-02.png');
	assert.ok(!vault.binaryWrites.some((w) => w.path.endsWith('Partial.png')), '缺片不拼完整文件');
	assert.ok(notices.some((n) => n.includes('parts incomplete') && n.includes('2')));
});

// ─────────────────────────────────────────────────────────────────────────────
// quiet 门控：一键链路静音附件过程提示，单命令（缺省）语义保持不变
// ─────────────────────────────────────────────────────────────────────────────

test('quiet 成功还原：不弹 Notice，附件照常落盘', async () => {
	const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
	const { sync, vault } = createSync({ table: ATTACH_TABLE, options: { quiet: true } });
	stubFetch([
		META_COLUMNS_OK,
		recordsResponse([{
			id: 'rec1',
			fields: {
				Title: 'Pic',
				Extension: 'png',
				Attachment: [{ id: 'att1', filename: 'photo.png', url: 'https://signed/photo.png' }],
				AttachmentSize: bytes.length,
				AttachmentHash: shortHash(bytes),
			},
		}]),
		bytesResponse(bytes),
	]);
	notices.length = 0;

	await sync.createOrUpdateNotesInOBFromSourceTable(ATTACH_TABLE);

	assert.deepEqual(notices, [], `静音时不该弹任何 Notice，实际: ${notices.join(' | ')}`);
	assert.equal(vault.binaryWrites.length, 1);
	assert.equal(vault.binaryWrites[0].path, 'IOTO/Pic.png');
});

test('quiet skipDownload：静音，且不下载、不落盘', async () => {
	const table = { ...TABLE, attachmentSync: { enabled: true, skipDownload: true } };
	const { sync, vault } = createSync({ table, options: { quiet: true } });
	const calls = stubFetch([
		META_COLUMNS_OK,
		recordsResponse([{
			id: 'rec1',
			fields: {
				Title: 'Skipped',
				Extension: 'png',
				Attachment: [{ id: 'att1', filename: 'skipped.png', url: 'https://signed/skipped' }],
			},
		}]),
	]);
	notices.length = 0;

	await sync.createOrUpdateNotesInOBFromSourceTable(table);

	assert.deepEqual(notices, []);
	assert.equal(calls.length, 2, 'skipDownload 不应发起附件字节请求');
	assert.equal(vault.binaryWrites.length, 0);
});

test('quiet 缺片：静音，已取到的片仍落盘、不拼完整文件', async () => {
	const part1 = new Uint8Array([1, 2]);
	const { sync, vault } = createSync({ table: ATTACH_TABLE, options: { quiet: true } });
	stubFetch([
		META_COLUMNS_OK,
		recordsResponse([{
			id: 'rec1',
			fields: {
				Title: 'Partial',
				Extension: 'png',
				Attachment: [{ id: 'p1', filename: 'partial.part01-02.png', url: 'https://signed/p1' }],
			},
		}]),
		bytesResponse(part1),
	]);
	notices.length = 0;

	await sync.createOrUpdateNotesInOBFromSourceTable(ATTACH_TABLE);

	assert.deepEqual(notices, []);
	assert.equal(vault.binaryWrites.length, 1);
	assert.equal(vault.binaryWrites[0].path, 'IOTO/partial.part01-02.png');
	assert.ok(!vault.binaryWrites.some((w) => w.path.endsWith('Partial.png')), '缺片不拼完整文件');
});

test('quiet size 不符：静音，仍不落盘', async () => {
	const bytes = new Uint8Array([1, 2, 3]);
	const { sync, vault } = createSync({ table: ATTACH_TABLE, options: { quiet: true } });
	stubFetch([
		META_COLUMNS_OK,
		recordsResponse([{
			id: 'rec1',
			fields: {
				Title: 'Bad',
				Extension: 'png',
				Attachment: [{ id: 'att1', filename: 'bad.png', url: 'https://signed/bad' }],
				AttachmentSize: 999,
				AttachmentHash: shortHash(bytes),
			},
		}]),
		bytesResponse(bytes),
	]);
	notices.length = 0;

	await sync.createOrUpdateNotesInOBFromSourceTable(ATTACH_TABLE);

	assert.deepEqual(notices, []);
	assert.equal(vault.binaryWrites.length, 0, '校验不符绝不落盘');
});

test('quiet 列缺失：静音，仍只发一次 meta 预检、不落盘', async () => {
	const { sync, vault } = createSync({ table: ATTACH_TABLE, options: { quiet: true } });
	const calls = stubFetch([{
		ok: true,
		status: 200,
		json: async () => ({ tables: [{ id: 'tblTable', fields: [{ name: 'Attachment' }] }] }),
	}]);
	notices.length = 0;

	await sync.createOrUpdateNotesInOBFromSourceTable(ATTACH_TABLE);

	assert.deepEqual(notices, []);
	assert.equal(calls.length, 1, '缺列时只发一次 meta 预检，不应继续取数');
	assert.equal(vault.created.length, 0);
	assert.equal(vault.binaryWrites.length, 0);
});

test('回归 quiet 缺省：单命令成功还原仍弹 Attachment restored', async () => {
	const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
	const { sync, vault } = createSync({ table: ATTACH_TABLE });
	stubFetch([
		META_COLUMNS_OK,
		recordsResponse([{
			id: 'rec1',
			fields: {
				Title: 'Pic',
				Extension: 'png',
				Attachment: [{ id: 'att1', filename: 'photo.png', url: 'https://signed/photo.png' }],
				AttachmentSize: bytes.length,
				AttachmentHash: shortHash(bytes),
			},
		}]),
		bytesResponse(bytes),
	]);
	notices.length = 0;

	await sync.createOrUpdateNotesInOBFromSourceTable(ATTACH_TABLE);

	assert.ok(
		notices.some((n) => n.includes('Attachment restored')),
		`缺省应保留提示，实际: ${notices.join(' | ')}`,
	);
	assert.equal(vault.binaryWrites.length, 1);
});
