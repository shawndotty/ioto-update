/**
 * 附件下载/还原通道（从新版 IOTO Sources 平移，运行时依赖换成插件原生 API）。
 *
 * 参考锚点：
 * - parsePartFileName / makePartFileName：IOTOAirtableSyncer.js:50-67
 * - downloadAttachmentForRecord：IOTOAirtableSyncer.js:691-761
 * - fetchAttachmentBytes：IOTOAirtableSyncer.js:767-801
 * - concatBytes：IOTONoCodeDBSyncer.js:461-471
 * - restoreAttachmentFromRecord：IOTONoCodeDBSyncer.js:331-458
 * - writeAttachmentFileIfChanged：IOTONoCodeDBSyncer.js:474-484
 * - shortHash：IOTOObNoteMaker.js:65-76
 *
 * 纪律：全链路只用原生 fetch（arrayBuffer 是方法），绝不混用 requestUrl 的「属性形状」；
 * 缺片不拼、校验不符不写，绝不落半成品。
 */
import { Notice } from "obsidian";
import { t } from "../../lang/helpers";
import { AttachmentSyncConfig, NocoDBTable, RecordFields } from "../../types";
import { NocoDB } from "./nocodb";

/**
 * 分片名正则：{基名}.partNN-MM.{ext}。
 * 采用 IOTOConfigText.attachmentPartPattern 的宽松口径（\d+ 且 ext 显式捕获），
 * 比 IOTOAirtableSyncer.PART_SUFFIX_PATTERN 的「至少两位」更宽，兼容单序号分片。
 */
const PART_SUFFIX_PATTERN = /\.(?:part(\d+)-(\d+))\.([^.]+)$/i;

export interface PartFileNameInfo {
	base: string;
	ext: string;
	index: number;
	total: number;
	name: string;
}

export function splitBaseAndExt(fileName: string): [string, string] {
	const name = String(fileName ?? "");
	const dot = name.lastIndexOf(".");
	return dot > 0
		? [name.slice(0, dot), name.slice(dot + 1)]
		: [name, ""];
}

/** 反推分片名 → { base, ext, index, total, name }；不是分片名返回 null。 */
export function parsePartFileName(fileName: string): PartFileNameInfo | null {
	const matched = PART_SUFFIX_PATTERN.exec(String(fileName ?? ""));
	if (!matched) return null;
	const index = Number(matched[1]);
	const total = Number(matched[2]);
	const ext = matched[3];
	if (!(index >= 1 && total >= 1 && index <= total)) return null;
	const base = String(fileName).slice(0, matched.index);
	return { base, ext, index, total, name: ext ? `${base}.${ext}` : base };
}

/** 两位补零（不依赖 ES2017 的 padStart，插件 tsconfig lib 只到 ES7）。 */
function pad2(value: number): string {
	const str = String(value);
	return str.length < 2 ? "0" + str : str;
}

/** 生成分片名：index/total 从 1 起，补齐两位便于字典序 = 数值序。 */
export function makePartFileName(fileName: string, index: number, total: number): string {
	const [base, ext] = splitBaseAndExt(fileName);
	const nn = pad2(index);
	const mm = pad2(total);
	return ext ? `${base}.part${nn}-${mm}.${ext}` : `${base}.part${nn}-${mm}`;
}

/** 分片按序号拼接（各片可能来自不同 Uint8Array 视图）。 */
export function concatBytes(partsList: Uint8Array[]): Uint8Array {
	const parts = partsList.filter(Boolean);
	let total = 0;
	for (const part of parts) total += part.length;
	const merged = new Uint8Array(total);
	let offset = 0;
	for (const part of parts) {
		merged.set(part, offset);
		offset += part.length;
	}
	return merged;
}

/** FNV-1a 32bit 短 hash（照搬 IOTOObNoteMaker.js:65-76，手写补零避免 padStart 依赖）。 */
export function shortHash(bytes: Uint8Array): string {
	let hash = 0x811c9dc5;
	for (let i = 0; i < bytes.length; i += 1) {
		hash ^= bytes[i];
		hash =
			(hash +
				((hash << 1) + (hash << 4) + (hash << 7) + (hash << 8) + (hash << 24))) >>>
			0;
	}
	let hex = hash.toString(16);
	while (hex.length < 8) hex = "0" + hex;
	return hex;
}

/** Uint8Array → ArrayBuffer（兼容 subarray 视图，不把整块底层 buffer 写出去）。 */
function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
	if (bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength) {
		return bytes.buffer;
	}
	return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

/** 取生效的附件配置：缺省 attachmentField = "Attachment"，默认关。 */
export function resolveAttachmentConfig(table?: NocoDBTable | null): AttachmentSyncConfig {
	const raw = table && table.attachmentSync;
	return {
		enabled: raw ? raw.enabled === true : false,
		attachmentField: (raw && raw.attachmentField) || "Attachment",
		extensions: (raw && raw.extensions) || [],
		skipDownload: raw ? raw.skipDownload === true : false,
	};
}

export interface AttachmentDownloadGroup {
	name: string;
	total: number;
	missing: number[];
	parts: Array<{ index: number; name: string; bytes: Uint8Array }>;
	meta: { chunks: number; size: number; hash: string };
}

export interface DownloadResult {
	ok: boolean;
	reason?: string;
	name?: string;
	missing?: number[];
	groups: AttachmentDownloadGroup[];
}

export interface RestoreOutcome {
	restored: number;
	raw: number;
	skipped: number;
	failed: number;
}

export interface AttachmentSyncerOptions {
	quiet?: boolean;
}

export class AttachmentSyncer {
	private nocodb: NocoDB;
	private vault: any;
	private quiet: boolean;

	constructor(
		nocodb: NocoDB,
		vault: any,
		options: AttachmentSyncerOptions = {},
	) {
		this.nocodb = nocodb;
		this.vault = vault;
		this.quiet = options.quiet === true;
	}

	/** 与 NocoDBSync 的 quiet 口径一致：静音时降级为日志，不弹 UI。 */
	private notify(message: string): void {
		if (this.quiet) {
			console.warn("[ioto-update] " + message);
			return;
		}
		new Notice(message);
	}

	/**
	 * 取单个附件字节；签名 URL（2h 过期）失败则按 recordId GET 单条记录刷新 URL 再试一次。
	 * 仍失败返回 null —— 交给上层缺片告警，绝不写半成品。
	 */
	async fetchAttachmentBytes(
		attachment: any,
		recordId: string,
		sourceTable: NocoDBTable | null,
	): Promise<Uint8Array | null> {
		if (attachment && attachment.url) {
			try {
				const response = await fetch(attachment.url, { method: "GET" });
				if (response.ok) return new Uint8Array(await response.arrayBuffer());
			} catch (error) {
				console.error("attachment url fetch failed:", error);
			}
		}
		if (!recordId || !this.nocodb.apiKey || !sourceTable) return null;
		try {
			const url = this.nocodb.makeRecordApiUrl(sourceTable, recordId);
			const response = await fetch(url, {
				method: "GET",
				headers: { Authorization: "Bearer " + this.nocodb.apiKey },
			});
			if (!response.ok) return null;
			const record = await response.json();
			const fields = record && record.fields;
			let refreshed: any = null;
			if (fields) {
				for (const key in fields) {
					const list = fields[key];
					if (!Array.isArray(list)) continue;
					refreshed = list.find(
						(item: any) => item && item.id === attachment?.id && item.url,
					);
					if (refreshed) break;
				}
			}
			if (!refreshed || !refreshed.url) return null;
			const retry = await fetch(refreshed.url, { method: "GET" });
			if (!retry.ok) return null;
			return new Uint8Array(await retry.arrayBuffer());
		} catch (error) {
			console.error("refresh attachment url failed:", error);
			return null;
		}
	}

	/**
	 * 按附件名分组、按 index 排序、算 missing，逐片取字节。
	 * meta 带 chunks/size/hash（列名取 nocodb.recordFieldsNames，缺省为 Attachment*）。
	 */
	async downloadAttachmentForRecord(
		recordId: string,
		fields: RecordFields,
		config: AttachmentSyncConfig,
		sourceTable: NocoDBTable | null,
	): Promise<DownloadResult> {
		const fieldName = config.attachmentField || "Attachment";
		const attachments: any[] = (fields && (fields as any)[fieldName]) || [];
		if (!attachments.length) {
			return { ok: false, reason: "no-attachment", groups: [] };
		}

		const grouped = new Map<string, { name: string; total: number; entries: Array<{ index: number; attachment: any }> }>();
		for (const attachment of attachments) {
			const parsed = parsePartFileName(attachment && attachment.filename);
			const name = parsed ? parsed.name : String((attachment && attachment.filename) || "");
			const total = parsed ? parsed.total : 1;
			const index = parsed ? parsed.index : 1;
			if (!grouped.has(name)) {
				grouped.set(name, { name, total, entries: [] });
			}
			const group = grouped.get(name) as { name: string; total: number; entries: Array<{ index: number; attachment: any }> };
			group.entries.push({ index, attachment });
		}

		const groups: AttachmentDownloadGroup[] = [];
		const names = this.nocodb.recordFieldsNames;
		for (const group of grouped.values()) {
			group.entries.sort((a, b) => a.index - b.index);

			const present = new Set<number>(group.entries.map((entry) => entry.index));
			const missing: number[] = [];
			for (let i = 1; i <= group.total; i += 1) {
				if (!present.has(i)) missing.push(i);
			}

			const parts: AttachmentDownloadGroup["parts"] = [];
			for (const entry of group.entries) {
				const bytes = await this.fetchAttachmentBytes(entry.attachment, recordId, sourceTable);
				if (!bytes) {
					return {
						ok: false,
						reason: "fetch-failed",
						name: group.name,
						missing,
						groups,
					};
				}
				parts.push({
					index: entry.index,
					name: (entry.attachment && entry.attachment.filename) || group.name,
					bytes,
				});
			}

			groups.push({
				name: group.name,
				total: group.total,
				missing,
				parts,
				meta: {
					chunks: Number((fields as any)[names.attachmentChunks]),
					size: Number((fields as any)[names.attachmentSize]),
					hash: String((fields as any)[names.attachmentHash] || ""),
				},
			});
		}

		return { ok: true, groups };
	}

	/**
	 * 下载侧还原：skipDownload 早退；缺片原样落盘 + 告警、不拼错文件；
	 * 拼接前再按 index 排序；size/hash 双校验（缺列跳过校验、不做假阳性拦截）；
	 * 不符不写；成功才落盘。
	 */
	async restoreAttachmentFromRecord(
		recordId: string,
		fields: RecordFields,
		validFileName: string,
		extension: string,
		folderPath: string,
		config: AttachmentSyncConfig,
		sourceTable: NocoDBTable | null,
	): Promise<RestoreOutcome> {
		const outcome: RestoreOutcome = { restored: 0, raw: 0, skipped: 0, failed: 0 };

		if (config.skipDownload) {
			outcome.skipped += 1;
			this.notify(t("Attachment download skipped: ") + validFileName);
			return outcome;
		}

		const result = await this.downloadAttachmentForRecord(recordId, fields, config, sourceTable);
		if (!result.ok || !result.groups.length) {
			outcome.failed += 1;
			const prefix =
				result.reason === "no-attachment" || !result.groups.length
					? t("Attachment missing in field: ")
					: t("Attachment fetch failed: ");
			this.notify(prefix + validFileName + ` (${config.attachmentField})`);
			return outcome;
		}

		for (const group of result.groups) {
			const targetName =
				result.groups.length === 1
					? `${validFileName}.${extension}`
					: group.name || `${validFileName}.${extension}`;
			const targetPath = `${folderPath}/${targetName}`;

			if (group.missing && group.missing.length) {
				for (const part of group.parts) {
					await this.writeAttachmentFileIfChanged(`${folderPath}/${part.name}`, part.bytes);
					outcome.raw += 1;
				}
				this.notify(
					t("Attachment parts incomplete, missing: ") +
						validFileName +
						" [" +
						group.missing.join(",") +
						"]",
				);
				continue;
			}

			const orderedParts = [...group.parts].sort(
				(a, b) => (a.index || 0) - (b.index || 0),
			);
			const bytes = concatBytes(orderedParts.map((part) => part.bytes));

			if (
				Number.isFinite(group.meta.size) &&
				group.meta.size > 0 &&
				group.meta.size !== bytes.length
			) {
				outcome.failed += 1;
				this.notify(t("Attachment size or hash mismatch: ") + validFileName);
				continue;
			}
			if (group.meta.hash && group.meta.hash !== shortHash(bytes)) {
				outcome.failed += 1;
				this.notify(t("Attachment size or hash mismatch: ") + validFileName);
				continue;
			}

			await this.writeAttachmentFileIfChanged(targetPath, bytes);
			outcome.restored += 1;
			this.notify(
				t("Attachment restored: ") + validFileName + ` (${group.parts.length})`,
			);
		}

		return outcome;
	}

	/**
	 * 落盘附件字节：普通目录走 vault.create + vault.modifyBinary；
	 * 配置目录（.obsidian 开头）沿用 adapter 分支语义写二进制，不当文本处理。
	 */
	async writeAttachmentFileIfChanged(path: string, bytes: Uint8Array): Promise<void> {
		if (path.startsWith(".")) {
			const adapter = this.vault.adapter;
			if (adapter && typeof adapter.writeBinary === "function") {
				await adapter.writeBinary(path, toArrayBuffer(bytes));
			} else if (adapter && typeof adapter.write === "function") {
				await adapter.write(path, bytes);
			}
			return;
		}

		let existing =
			typeof this.vault.getAbstractFileByPath === "function"
				? this.vault.getAbstractFileByPath(path)
				: this.vault.getFileByPath(path);
		if (existing) {
			await this.vault.modifyBinary(existing, toArrayBuffer(bytes));
			return;
		}
		await this.vault.create(path, "");
		existing =
			(typeof this.vault.getAbstractFileByPath === "function"
				? this.vault.getAbstractFileByPath(path)
				: this.vault.getFileByPath(path)) || { path };
		await this.vault.modifyBinary(existing, toArrayBuffer(bytes));
	}
}
