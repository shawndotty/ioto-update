import { Notice, normalizePath } from "obsidian";
import { t } from "../../lang/helpers";
import { NocoDBTable, Record, DateFilterOption } from "../../types";
import { NocoDB } from "./nocodb";
import {
	AttachmentSyncer,
	resolveAttachmentConfig,
	parsePartFileName,
} from "./attachment-sync";
import { DateFilterSuggester } from "../../suggesters/date-filter-suggester";

declare function requestUrl(options: any): Promise<any>;

export interface NocoDBSyncOptions {
	/**
	 * 文件级进度回调：每处理完一个文件回调一次（`done` 从 0 递增到 `total`）。
	 * 一键全量更新用它把 4 张表的进度汇总成「当前拉到哪一步」。
	 */
	onProgress?: (done: number, total: number) => void;
	/** 静音：编排链路里由进度面板统一汇报，不再弹每批次的 Notice。 */
	quiet?: boolean;
}

export class NocoDBSync {
	nocodb: NocoDB;
	app: any;
	vault: any;
	notesToCreate: any[];
	notesToUpdate: any[];
	fetchTitleFrom: string;
	fetchContentFrom: string;
	subFolder: string;
	extension: string;
	updatedIn: string;
	onProgress?: (done: number, total: number) => void;
	quiet: boolean;
	/** 附件下载/还原通道（默认关的表不会碰到它）。 */
	private attachmentSyncer: AttachmentSyncer;

	constructor(nocodb: NocoDB, app: any, options: NocoDBSyncOptions = {}) {
		this.nocodb = nocodb;
		this.app = app;
		this.vault = app.vault;
		this.notesToCreate = [];
		this.notesToUpdate = [];
		this.fetchTitleFrom = this.nocodb.recordFieldsNames.title;
		this.fetchContentFrom = this.nocodb.recordFieldsNames.content;
		this.subFolder = this.nocodb.recordFieldsNames.subFolder;
		this.extension = this.nocodb.recordFieldsNames.extension;
		this.updatedIn = this.nocodb.recordFieldsNames.updatedIn;
		this.onProgress = options.onProgress;
		this.quiet = options.quiet === true;
		this.attachmentSyncer = new AttachmentSyncer(this.nocodb, this.vault, {
			quiet: this.quiet,
		});
	}

	getFetchSourceTable(sourceViewID: string): NocoDBTable | undefined {
		// @ts-ignore
		return this.nocodb.tables
			.filter((table) => sourceViewID == table.viewID)
			.first();
	}

	async fetchRecordsFromSource(
		sourceTable: NocoDBTable,
		filterRecordsByDate: boolean = false,
	): Promise<any[]> {
		let fields = [
			this.fetchTitleFrom,
			this.fetchContentFrom,
			this.subFolder,
			this.extension,
		];

		let dateFilterOption: DateFilterOption | null = null;
		let dateFilterFormula = "";
		if (filterRecordsByDate) {
			fields.push(this.updatedIn);
			const suggester = new DateFilterSuggester(this.app);
			dateFilterOption = await new Promise<DateFilterOption>(
				(resolve) => {
					suggester.onChooseItem = (item) => {
						resolve(item);
						return item;
					};
					suggester.open();
				},
			);
			if (dateFilterOption && dateFilterOption.value !== 99) {
				const formula = `{UpdatedIn} <= ${dateFilterOption.value}`;
				dateFilterFormula = `&filterByFormula=${encodeURIComponent(
					formula,
				)}`;
			}
		}

		// P2：附件列与元数据三件套只在开启 attachmentSync 的条目上取。
		// folder 与落盘目录同源（tables 只有 targetFolderPath），
		// skipDownload 不在取数层截断列，统一交给 restoreAttachmentFromRecord 处理。
		const attachmentConfig = resolveAttachmentConfig(sourceTable);
		if (attachmentConfig.enabled) {
			const names = this.nocodb.recordFieldsNames;
			fields.push(
				attachmentConfig.attachmentField || "Attachment",
				names.attachmentChunks,
				names.attachmentSize,
				names.attachmentHash,
			);
		}

		let url = `${this.nocodb.makeApiUrl(sourceTable)}?view=${
			sourceTable.viewID
		}
		&
		${fields.map((f) => `fields%5B%5D=${encodeURIComponent(f)}`).join("&")}
			${dateFilterFormula}
			&offset=`;
		if (!this.quiet) new Notice(t("Getting Data ……"));
		let records = await this.getAllRecordsFromTable(url);

		if (!records || records.length === 0) {
			//new Notice(t("No records found"));
			return [];
		}
		// 将 records 中的 fields 映射到 mappedRecords 中
		const mappedRecords = records.map((record) => {
			const fields = record.fields;
			const mappedFields: any = {};

			for (const key in fields) {
				if (key.includes("Title")) {
					mappedFields.Title = fields[key];
				} else if (key.includes("SubFolder")) {
					mappedFields.SubFolder = fields[key];
				} else if (key.includes("MD")) {
					mappedFields.MD = fields[key];
				} else {
					mappedFields[key] = fields[key];
				}
			}

			record.fields = mappedFields;

			return record;
		});

		return mappedRecords;
	}

	async getAllRecordsFromTable(url: string): Promise<any[]> {
		let records: any[] = [];
		let offset = "";

		do {
			try {
				// 使用 fetch 替换 requestUrl
				const response = await fetch(url + offset, {
					method: "GET",
					headers: {
						Authorization: "Bearer " + this.nocodb.apiKey,
					},
				});
				if (!response.ok && response.status === 401) {
					if (!this.quiet) new Notice(t("API_Token_Invalid"), 2000);
					return [];
				}
				// fetch 返回的是 Response 对象，需要调用 .json() 获取数据
				const responseData = await response.json();
				// 为了兼容后续代码，将 responseData 包装成与 requestUrl 返回结构一致
				const responseObj = { json: responseData };

				const data = responseObj.json;
				records = records.concat(data.records);
				if (!this.quiet) {
					new Notice(`${t("Got")} ${records.length} ${t("records")}`);
				}

				offset = data.offset || "";
			} catch (error) {
				console.dir(error);
			}
		} while (offset !== "");

		return records;
	}

	convertToValidFileName(fileName: string): string {
		return fileName.replace(/[\/|\\:'"()（）{}<>\.\*]/g, "-").trim();
	}

	async createPathIfNeeded(folderPath: string): Promise<void> {
		const { vault } = this.app;
		const directoryExists = await vault.exists(folderPath);
		if (!directoryExists) {
			await vault.createFolder(normalizePath(folderPath));
		}
	}

	async createOrUpdateNotesInOBFromSourceTable(
		sourceTable: NocoDBTable,
		filterRecordsByDate: boolean = false,
	): Promise<void> {
		const { vault } = this.app;

		const directoryRootPath = sourceTable.targetFolderPath;
		const attachmentConfig = resolveAttachmentConfig(sourceTable);

		// P3 列预检：开启附件的表若缺列，Airtable 取数会整表 400。
		// fetchTableColumns 取不到（scope 不足 / 网络失败）返回 null → 跳过预检，不误报。
		if (attachmentConfig.enabled) {
			const columns = await this.nocodb.fetchTableColumns(
				sourceTable.baseID || "",
				sourceTable.tableID || "",
			);
			if (columns) {
				const names = this.nocodb.recordFieldsNames;
				const required = [
					attachmentConfig.attachmentField || "Attachment",
					names.attachmentChunks,
					names.attachmentSize,
					names.attachmentHash,
				];
				const missing = required.filter((name) => !columns.has(name));
				if (missing.length) {
					if (!this.quiet) {
						new Notice(
							t("Attachment columns missing, skipped table: ") +
								(directoryRootPath || sourceTable.viewID) +
								" [" + missing.join(",") + "]",
						);
					}
					return;
				}
			}
		}

		// P5 保留完整 record（顶层 id 供签名 URL 过期时按源表重取），不再 .map(fields)
		let notesToCreateOrUpdate: Record[] =
			await this.fetchRecordsFromSource(sourceTable, filterRecordsByDate);

		if (sourceTable.intialSetup) {
			// 处理 SubFolder 中的 MyIOTO 格式
			notesToCreateOrUpdate = notesToCreateOrUpdate.map((record) => {
				const note = record.fields;
				if (note.SubFolder && note.SubFolder.includes("MyIOTO")) {
					// 匹配 MyIOTO-数字-数字-数字（每段可多位）并替换为 MyIOTO
					note.SubFolder = note.SubFolder.replace(
						/MyIOTO(?:-\d+){3}/g,
						"MyIOTO",
					);
				}
				return record;
			});
		}

		if (!this.quiet) {
			new Notice(
				`${t("There are")} ${notesToCreateOrUpdate.length} ${t(
					"files needed to be updated or created.",
				)}`,
			);
		}

		const totalNotes = notesToCreateOrUpdate.length;
		let processedNotes = 0;
		this.onProgress?.(0, totalNotes);

		let configDirModified = 0;

		while (notesToCreateOrUpdate.length > 0) {
			let toDealNotes = notesToCreateOrUpdate.slice(0, 10);
			for (const record of toDealNotes) {
				const note = record.fields || {};
				let validFileName = this.convertToValidFileName(
					note.Title || "",
				);
				let folderPath =
					directoryRootPath +
					(note.SubFolder ? `/${note.SubFolder}` : "");
				await this.createPathIfNeeded(folderPath);
				const noteExtension =
					"Extension" in note ? note.Extension : "md";

				// P5 附件分流：下载侧不套 extensions 白名单（那是上传侧的），只判 ext !== "md"
				const attachmentList: any[] =
					(note as any)[attachmentConfig.attachmentField || "Attachment"] || [];
				const hasAttachment = Array.isArray(attachmentList) && attachmentList.length > 0;
				let ext = String(note.Extension || "").trim();
				// Extension 列缺失但附件非空时从首个附件名反推 ext（新版 IOTONoCodeDBSyncer.js:597-603）
				if (!ext && hasAttachment) {
					const firstName = String(attachmentList[0]?.filename || "");
					const parsed = parsePartFileName(firstName);
					ext = (parsed && parsed.ext) || firstName.split(".").pop() || "";
				}
				if (
					attachmentConfig.enabled &&
					hasAttachment &&
					ext &&
					ext.toLowerCase() !== "md"
				) {
					await this.attachmentSyncer.restoreAttachmentFromRecord(
						record.id || "",
						note,
						validFileName,
						ext,
						folderPath,
						attachmentConfig,
						sourceTable,
					);
					processedNotes += 1;
					this.onProgress?.(processedNotes, totalNotes);
					continue;
				}

				const notePath = `${folderPath}/${validFileName}.${noteExtension}`;
				const noteExists = await vault.exists(notePath);
				let noteContent = note.MD ? note.MD : "";
				if (!noteExists) {
					await vault.create(notePath, noteContent);
				} else if (noteExists && notePath.startsWith(".")) {
					await vault.adapter
						.write(notePath, noteContent)
						.catch((r: any) => {
							if (!this.quiet)
								new Notice(t("Failed to write file: ") + r);
						});
					configDirModified++;
				} else {
					let file = this.app.vault.getFileByPath(notePath);
					await vault.modify(file, noteContent);
					await new Promise((r) => setTimeout(r, 100)); // 等待元数据更新
				}
				processedNotes += 1;
				this.onProgress?.(processedNotes, totalNotes);
			}

			notesToCreateOrUpdate = notesToCreateOrUpdate.slice(10);
			if (notesToCreateOrUpdate.length) {
				if (!this.quiet) {
					new Notice(
						`${t("There are")} ${notesToCreateOrUpdate.length} ${t(
							"files needed to be processed.",
						)}`,
					);
				}
			} else if (!this.quiet) {
				new Notice(t("All Finished."));
			}
		}
	}
}
