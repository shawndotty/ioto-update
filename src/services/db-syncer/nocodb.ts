import { NocoDBTable, NocoDBSettings } from "../../types";

/** 附件四列的固定列名（不分语言，故不经过 buildFieldNames() 的语言后缀）。 */
export const ATTACHMENT_FIELD_NAMES = {
	attachmentField: "Attachment",
	attachmentChunks: "AttachmentChunks",
	attachmentSize: "AttachmentSize",
	attachmentHash: "AttachmentHash",
} as const;

export class NocoDB {
	apiKey: string;
	tables: NocoDBTable[];
	apiUrlRoot: string;
	/** Airtable 表结构元数据端点；列预检用（照搬新版 IOTOAirtableDB.metaUrlRoot）。 */
	metaUrlRoot: string;
	iotoUpdate: boolean;
	recordFieldsNames: {
		title: string;
		content: string;
		subFolder: string;
		extension: string;
		updatedIn: string;
		attachmentField: string;
		attachmentChunks: string;
		attachmentSize: string;
		attachmentHash: string;
		[key: string]: string;
	};
	/** fetchTableColumns 的按 base:table 缓存，失败不缓存（与新版一致）。 */
	private tableColumnsCache: Map<string, Set<string>>;

	constructor(nocoDBSettings: NocoDBSettings) {
		this.apiKey = nocoDBSettings.apiKey;
		this.tables = nocoDBSettings.tables || [];
		this.apiUrlRoot = "https://api.airtable.com/v0/";
		this.metaUrlRoot = "https://api.airtable.com/v0/meta/bases/";
		this.iotoUpdate = nocoDBSettings.iotoUpdate || false;
		this.recordFieldsNames = {
			...{
				title: "Title",
				content: "MD",
				subFolder: "SubFolder",
				extension: "Extension",
				updatedIn: "UpdatedIn",
				...ATTACHMENT_FIELD_NAMES,
			},
			...(nocoDBSettings.syncSettings?.recordFieldsNames || {}),
		};
		this.tableColumnsCache = new Map();
	}

	makeApiUrl(sourceTable: NocoDBTable): string {
		return `${this.apiUrlRoot}${sourceTable.baseID}/${sourceTable.tableID}`;
	}

	/** 签名 URL 过期时按 recordId 取单条记录的 URL（新版 makeApiUrl 只到 table 级）。 */
	makeRecordApiUrl(sourceTable: NocoDBTable, recordId: string): string {
		return `${this.makeApiUrl(sourceTable)}/${recordId}`;
	}

	/**
	 * 列预检：取表的列名集合。取不到（scope 不足 / 网络失败）返回 null，
	 * 调用方跳过预检而非误报；成功结果按 base:table 缓存。
	 */
	async fetchTableColumns(baseId: string, tableId: string): Promise<Set<string> | null> {
		if (!this.metaUrlRoot || !baseId || !tableId) return null;
		const cacheKey = `${baseId}:${tableId}`;
		const cached = this.tableColumnsCache.get(cacheKey);
		if (cached) return cached;

		try {
			const url = `${this.metaUrlRoot}${baseId}/tables`;
			const response = await fetch(url, {
				method: "GET",
				headers: { Authorization: "Bearer " + this.apiKey },
			});
			if (!response.ok) return null;
			const data = await response.json();
			const tables = (data && data.tables) || [];
			const table = tables.find((candidate: any) => candidate && candidate.id === tableId);
			const columns = new Set<string>();
			for (const field of (table && table.fields) || []) {
				if (field && field.name) columns.add(field.name);
			}
			this.tableColumnsCache.set(cacheKey, columns);
			return columns;
		} catch (error) {
			console.error("fetchTableColumns failed:", error);
			return null;
		}
	}
}
