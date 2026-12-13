import { App } from "obsidian";

// 扩展 App 类型以包含 commands 属性
declare module "obsidian" {
	interface App {
		commands: {
			executeCommandById(id: string): void;
		};
		plugins: {
			plugins: {
				[key: string]: any;
			};
			manifests: {
				[key: string]: {
					id: string;
					name: string;
					version: string;
					/** 插件文件所在目录（通常带 `.obsidian/plugins/` 前缀） */
					dir?: string;
					[k: string]: any;
				};
			};
			enabledPlugins: Set<string>;
		};
		dom: {
			appContainerEl: HTMLElement;
		};
	}
}

export interface AirtableIds {
	baseId: string;
	tableId: string;
	viewId: string;
}

export interface IOTOUpdateSettings {
	updateAPIKey: string;
	updateAPIKeyIsValid: boolean;
	iotoRunningLanguage: string;
	userEmail: string;
	userChecked: boolean;
	pluginDownloadSource?: "github" | "gitee";
	iotoFrameworkPath: string;
	userAPIKey: string;
	userSyncSettingUrl: string;
	userSyncScriptsFolder: string;
	skipMyIotoInAllUpdates?: boolean;
	myIotoDeployed?: boolean;
	/**
	 * 基本设置里的「开始更新」是否走完整链路。
	 * 默认 `false`：老用户升级后点「开始更新」仍只更新自身。
	 */
	fullUpdateInOneClick?: boolean;
	updateIDs: {
		iotoCore: {
			baseID: string;
			tableID: string;
			viewID: string;
		};
		myIotoFull: {
			baseID: string;
			tableID: string;
			viewID: string;
		};
		iotoSettingPlugin: {
			baseID: string;
			tableID: string;
			viewID: string;
		};
		iotoCssSnippets: {
			baseID: string;
			tableID: string;
			viewID: string;
		};
		iotoHelpDocs: {
			baseID: string;
			tableID: string;
			viewID: string;
		};
		iotoSkills?: {
			baseID: string;
			tableID: string;
			viewID: string;
		};
		iotoOBPS?: {
			baseID: string;
			tableID: string;
			viewID: string;
		};
	};
}

/**
 * 单表附件同步配置（预埋阶段只放在 table 对象上，不新增设置页 UI）。
 * 默认关：`enabled` 未显式置 true 时，所有现有视图行为零变化。
 */
export interface AttachmentSyncConfig {
	enabled: boolean;
	/** 附件列名，缺省 "Attachment"（与新版 IOTOConfigText.attachmentSyncDefaults 对齐） */
	attachmentField?: string;
	/** 扩展名白名单：下载侧不使用，仅为将来上传侧预埋 */
	extensions?: string[];
	/** 只同步记录、不下载附件字节 */
	skipDownload?: boolean;
}

export interface NocoDBTable {
	viewID: string;
	baseID?: string;
	tableID?: string;
	targetFolderPath: string;
	intialSetup?: boolean;
	attachmentSync?: AttachmentSyncConfig;
}

export interface NocoDBSettings {
	apiKey: string;
	tables?: NocoDBTable[];
	iotoUpdate?: boolean;
	syncSettings?: {
		recordFieldsNames?: {
			title?: string;
			content?: string;
			subFolder?: string;
			extension?: string;
			updatedIn?: string;
			attachmentField?: string;
			attachmentChunks?: string;
			attachmentSize?: string;
			attachmentHash?: string;
		};
	};
}

export interface RecordFields {
	[key: string]: any;
	Title?: string;
	TitleEN?: string;
	TitleTW?: string;
	MD?: string;
	MDEN?: string;
	MDTW?: string;
	SubFolder?: string;
	SubFolderEN?: string;
	SubFolderTW?: string;
	Extension?: string;
	UpdatedIn?: number;
	/** 附件四列：列名固定（Attachment*），不走 buildFieldNames() 的语言后缀 */
	Attachment?: any[];
	AttachmentChunks?: number;
	AttachmentSize?: number;
	AttachmentHash?: string;
}

export interface Record {
	/** 顶层 id：签名 URL 过期时按 recordId 重新 GET 记录刷新 */
	id?: string;
	fields: RecordFields;
}

export interface DateFilterOption {
	id: string;
	name: string;
	value: number;
}

declare function requestUrl(options: any): Promise<any>;
