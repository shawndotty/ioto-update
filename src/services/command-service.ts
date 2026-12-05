import { App, Command, Notice } from "obsidian";
import { t } from "../lang/helpers";
import {
	AirtableIds,
	IOTOUpdateSettings,
	NocoDBTable,
	NocoDBSettings,
} from "../types";
import { NocoDB } from "./db-syncer/nocodb";
import { NocoDBSync, NocoDBSyncOptions } from "./db-syncer/nocodb-sync";
import { ObsidianSyncer } from "./db-syncer/ob-syncer";
import { Utils } from "../utils";
import { TemplaterService } from "./templater-service";
import { ApiService } from "./api-service";
import { GithubService } from "./github-service";
import { GiteeService } from "./gitee-service";
import { PluginService } from "./plugin-service";
import { AIPlatformSuggester } from "../suggesters/ai-platform-suggester";
import { IOTO_PLUGINS, IOTOPluginEntry, isPluginVisible } from "./plugin-registry";
import { isPreReleaseChannel } from "./channel";
import {
	runFullUpdate,
	FullUpdateEvent,
	StageItem,
	StageResult,
} from "./full-update-service";
import {
	InstallPluginOptions,
	InstallPluginResult,
	UpdateChannel,
} from "./install-types";
import { FullUpdateProgressPanel } from "../ui/progress-panel";
import {
	askMyIotoSubFolderMode,
	MyIotoSubFolderMode,
} from "../ui/modals/myioto-subfolder-modal";

interface CommandConfig {
	id: string;
	name: string;
	tableConfig: () => NocoDBTable;
	reloadOB?: boolean;
	iotoUpdate?: boolean;
	filterRecordsByDate?: boolean;
	apiKey?: () => string;
	forceEnSyncFields?: boolean;
	isPartOfAllUpdates?: boolean;
	/** 仅 get-myioto：执行前询问是否做子目录归一化。 */
	myIotoSubFolderChoice?: boolean;
}

export class CommandService {
	private app: App;
	private plugin: any;
	private addCommand: (command: Command) => void;
	private settings: IOTOUpdateSettings;
	private templaterService: TemplaterService;
	private userSyncSettingAirtableIds: AirtableIds | null;
	private apiService: ApiService;
	private progressPanel: FullUpdateProgressPanel | null = null;

	constructor(
		app: App,
		plugin: any,
		addCommand: (command: Command) => void,
		settings: IOTOUpdateSettings,
		templaterService: TemplaterService,
		apiService: ApiService,
	) {
		this.app = app;
		this.plugin = plugin;
		this.addCommand = addCommand;
		this.settings = settings;
		this.templaterService = templaterService;
		this.apiService = apiService;
		this.userSyncSettingAirtableIds = Utils.extractAirtableIds(
			this.settings.userSyncSettingUrl,
		);
	}

	private getCommandConfigs(): CommandConfig[] {
		return [
			{
				id: "get-core-files",
				name: t("Update Core Files"),
				tableConfig: () => ({
					baseID: this.settings.updateIDs.iotoCore.baseID,
					tableID: this.settings.updateIDs.iotoCore.tableID,
					viewID: this.settings.updateIDs.iotoCore.viewID,
					targetFolderPath: this.settings.iotoFrameworkPath,
				}),
				isPartOfAllUpdates: true,
			},
			{
				id: "get-help-doc",
				name: t("Update Help Docs"),
				tableConfig: () => ({
					baseID: this.settings.updateIDs.iotoHelpDocs.baseID,
					tableID: this.settings.updateIDs.iotoHelpDocs.tableID,
					viewID: this.settings.updateIDs.iotoHelpDocs.viewID,
					targetFolderPath: this.settings.iotoFrameworkPath,
					// 预埋：该表将来加附件列时开启；默认关保证现有视图行为零变化
					attachmentSync: {
						enabled: true,
						attachmentField: "Attachment",
						skipDownload: false,
					},
				}),
				iotoUpdate: false,
				filterRecordsByDate: true,
				isPartOfAllUpdates: true,
			},
			{
				id: "get-myioto",
				name: t("Update MYIOTO Templates"),
				tableConfig: () => ({
					baseID: this.settings.updateIDs.myIotoFull.baseID,
					tableID: this.settings.updateIDs.myIotoFull.tableID,
					viewID: this.settings.updateIDs.myIotoFull.viewID,
					targetFolderPath: this.settings.iotoFrameworkPath,
				}),
				isPartOfAllUpdates: true,
				myIotoSubFolderChoice: true,
			},
			{
				id: "get-css",
				name: t("Update CSS Snippets"),
				tableConfig: () => ({
					baseID: this.settings.updateIDs.iotoCssSnippets.baseID,
					tableID: this.settings.updateIDs.iotoCssSnippets.tableID,
					viewID: this.settings.updateIDs.iotoCssSnippets.viewID,
					targetFolderPath: `${this.app.vault.configDir}`,
				}),
				reloadOB: true,
				isPartOfAllUpdates: true,
			},
			{
				id: "get-setting-plugin",
				name: t("Update IOTO Framwork Setting Plugin"),
				tableConfig: () => ({
					baseID: this.settings.updateIDs.iotoSettingPlugin.baseID,
					tableID: this.settings.updateIDs.iotoSettingPlugin.tableID,
					viewID: this.settings.updateIDs.iotoSettingPlugin.viewID,
					targetFolderPath: `${this.app.vault.configDir}`,
					// 预埋：该表将来加附件列时开启；默认关保证现有视图行为零变化
					attachmentSync: {
						enabled: true,
						attachmentField: "Attachment",
						skipDownload: false,
					},
				}),
				reloadOB: true,
				isPartOfAllUpdates: true,
			},
			{
				id: "get-user-sync-scripts",
				name: t("Get Your Personal Sync Templates"),
				tableConfig: () => ({
					baseID: this.userSyncSettingAirtableIds?.baseId || "",
					tableID: this.userSyncSettingAirtableIds?.tableId || "",
					viewID: this.userSyncSettingAirtableIds?.viewId || "",
					targetFolderPath: this.settings.userSyncScriptsFolder,
				}),
				iotoUpdate: false,
				filterRecordsByDate: false,
				apiKey: () => this.settings.userAPIKey,
				forceEnSyncFields: true,
			},
		];
	}

	registerCommands() {
		if (
			this.settings.userChecked &&
			this.settings.updateAPIKeyIsValid &&
			Utils.isValidApiKey(this.settings.updateAPIKey) &&
			Utils.isValidEmail(this.settings.userEmail)
		) {
			const commandConfigs = this.getCommandConfigs();

			commandConfigs.forEach((config) => {
				this.createNocoDBCommand(
					config.id,
					config.name,
					config.tableConfig(),
					config.reloadOB,
					config.iotoUpdate,
					config.filterRecordsByDate,
					config.apiKey
						? config.apiKey()
						: this.settings.updateAPIKey,
					config.forceEnSyncFields,
					config.myIotoSubFolderChoice,
				);
			});

			this.createRunAllUpdatesCommand(commandConfigs);

			// 低频操作 → 只进命令面板，不加 Ribbon。
			// 存在的原因：「开始更新」按钮只在自身有新版本时出现，
			// 而「框架或辅助插件有更新、自身没更新」的日子也需要一个入口。
			this.addCommand({
				id: "full-update-ioto",
				name: t("One-Click Full Update"),
				callback: async () => {
					await this.startFullUpdate();
				},
			});

			this.addCommand({
				id: "get-skills",
				name: t("Update Skills"),
				callback: async () => {
					const suggester = new AIPlatformSuggester(this.app);
					suggester.setPlaceholder(t("Select AI Agent Platform"));
					const platform = await new Promise((resolve) => {
						suggester.onChooseItem = (item) => {
							resolve(item);
							return item;
						};
						suggester.open();
					});

					if (!platform) {
						new Notice(t("No platform selected"));
						return;
					}

					const tableConfig: NocoDBTable = {
						baseID:
							this.settings.updateIDs.iotoSkills?.baseID || "",
						tableID:
							this.settings.updateIDs.iotoSkills?.tableID || "",
						viewID:
							this.settings.updateIDs.iotoSkills?.viewID || "",
						targetFolderPath: (platform as any).value,
					};

					await this.runSingleUpdateWithProgress({
						name: t("Update Skills"),
						run: (progressOptions) =>
							this.withDisabledTemplaterTrigger(async () => {
								await this.executeNocoDBCommand(
									tableConfig,
									true,
									false,
									this.settings.updateAPIKey,
									false,
									progressOptions,
								);
							}),
					});
				},
			});

			// 独立的新下载通道：IOTO 推荐的第三方插件与主题（AirTable 的 iotoOBPS 表）。
			// 不进 getCommandConfigs()，因此不会被两个一键更新带上；落盘后走面板倒计时重载。
			this.addCommand({
				id: "download-ioto-obps",
				name: t("Download IOTO Recommended Themes And Plugins"),
				callback: async () => {
					const obpsIDs = this.settings.updateIDs.iotoOBPS;
					if (
						!obpsIDs ||
						(!obpsIDs.baseID && !obpsIDs.tableID && !obpsIDs.viewID)
					) {
						new Notice(t("IOTO OBPS IDs not configured"));
						return;
					}

					const tableConfig: NocoDBTable = {
						baseID: obpsIDs.baseID || "",
						tableID: obpsIDs.tableID || "",
						viewID: obpsIDs.viewID || "",
						targetFolderPath: this.app.vault.configDir,
						attachmentSync: {
							enabled: true,
							attachmentField: "Attachment",
							skipDownload: false,
						},
					};

					await this.runSingleUpdateWithProgress({
						name: t("Download IOTO Recommended Themes And Plugins"),
						run: (progressOptions) =>
							this.withDisabledTemplaterTrigger(async () => {
								await this.executeNocoDBCommand(
									tableConfig,
									true,
									false,
									this.settings.updateAPIKey,
									false,
									progressOptions,
								);
							}),
					});

					// 独立命令没有 reloadOB 机制，按 createNocoDBCommand 同款补面板倒计时重载。
					const reload = () =>
						this.app.commands.executeCommandById("app:reload");
					if (this.progressPanel) {
						this.progressPanel.requestReload(reload);
					} else {
						reload();
					}
				},
			});

			this.addCommand({
				id: "update-user-permissions",
				name: t("Update User Permissions"),
				callback: async () => {
					new Notice(t("Updating User Permissions ..."));
					await this.executeWithReload(async () => {
						const { updateIDs, userChecked } =
							await this.apiService.getUpdateIDs();
						this.plugin.settings.updateIDs = updateIDs;
						this.plugin.settings.userChecked = userChecked;
						await this.plugin.saveSettings();
					});
					if (this.settings.userChecked) {
						new Notice(t("Update User Permissions Success"));
					} else {
						new Notice(t("Update User Permissions Failed"));
					}
				},
			});

			const ssgEntry = IOTO_PLUGINS.find(
				(p) => p.key === "sync-script-generator",
			)!;
			if (
				isPluginVisible(
					ssgEntry,
					this.plugin.settings.updateIDs.iotoSettingPlugin?.viewID,
				)
			) {
				this.addCommand({
					id: "install-ssg-from-github",
					name:
						t("Install Sync Scripts Generator") +
						t("PluginIndicator"),
					callback: async () => {
						await this.installPluginByKey("sync-script-generator");
					},
				});
			}

			this.addCommand({
				id: "install-itg-from-github",
				name:
					t("Install IOTO Template Generator") + t("PluginIndicator"),
				icon: "puzzle", // 使用 lucide 的 puzzle 图标代表插件
				callback: async () => {
					await this.installPluginByKey("ioto-template-generator");
				},
			});

			this.addCommand({
				id: "install-ioto-dashboard-from-github",
				name: t("Install IOTO Dashboard") + t("PluginIndicator"),
				callback: async () => {
					await this.installPluginByKey("ioto-dashboard");
				},
			});

			this.addCommand({
				id: "install-ioto-tasks-center-from-github",
				name: t("Install IOTO Tasks Center") + t("PluginIndicator"),
				callback: async () => {
					await this.installPluginByKey("ioto-tasks-center");
				},
			});

			this.addCommand({
				id: "install-text-popup-from-github",
				name: t("Install Text Popup") + t("PluginIndicator"),
				callback: async () => {
					await this.installPluginByKey("text-popup");
				},
			});

			this.addCommand({
				id: "install-my-text-tools-from-github",
				name: t("Install My Text Tools") + t("PluginIndicator"),
				callback: async () => {
					await this.installPluginByKey("my-text-tools");
				},
			});

			this.addCommand({
				id: "install-slidesrup-from-github",
				name: t("Install SlidesRup") + t("PluginIndicator"),
				callback: async () => {
					await this.installPluginByKey("slidesrup");
				},
			});

			this.addCommand({
				id: "install-airtable-fetcher-from-github",
				name: t("Install Airtable Fetcher") + t("PluginIndicator"),
				callback: async () => {
					await this.installPluginByKey("obsidian-airtable-fetcher");
				},
			});

			this.addCommand({
				id: "install-feishu-fetcher-from-github",
				name: t("Install Feishu Fetcher") + t("PluginIndicator"),
				callback: async () => {
					await this.installPluginByKey("obsidian-feishu-fetcher");
				},
			});

			this.addCommand({
				id: "install-vika-fetcher-from-github",
				name: t("Install Vika Fetcher") + t("PluginIndicator"),
				callback: async () => {
					await this.installPluginByKey("obsidian-vika-fetcher");
				},
			});

			const mdbEntry = IOTO_PLUGINS.find(
				(p) => p.key === "ob-sync-with-mdb",
			)!;
			if (
				isPluginVisible(
					mdbEntry,
					this.plugin.settings.updateIDs.iotoSettingPlugin?.viewID,
				)
			) {
				this.addCommand({
					id: "install-sync-with-mdb-from-github",
					name: t("Install Sync with MDB") + t("PluginIndicator"),
					callback: async () => {
						await this.installPluginByKey("ob-sync-with-mdb");
					},
				});
			}
		}
	}

	async executeNocoDBCommand(
		tableConfig: NocoDBTable,
		iotoUpdate: boolean = true,
		filterRecordsByDate: boolean = false,
		apiKey: string = this.settings.updateAPIKey,
		forceDefaultFetchFields: boolean = false,
		progressOptions?: NocoDBSyncOptions,
	) {
		const fieldNames = Utils.buildFieldNames(
			forceDefaultFetchFields,
			this.settings.iotoRunningLanguage,
		);
		const nocoDBSettings: NocoDBSettings = {
			apiKey: apiKey,
			tables: [tableConfig],
			iotoUpdate: iotoUpdate,
			syncSettings: {
				recordFieldsNames: fieldNames,
			},
		};
		const nocoDB = new NocoDB(nocoDBSettings);
		const nocoDBSync = new NocoDBSync(
			nocoDB,
			this.app,
			progressOptions,
		);
		const obSyncer = new ObsidianSyncer(this.app, nocoDBSync);
		await obSyncer.onlyFetchFromNocoDB(
			tableConfig,
			iotoUpdate,
			this.settings.updateAPIKeyIsValid,
			filterRecordsByDate,
			progressOptions?.quiet === true,
		);
	}

	private async withDisabledTemplaterTrigger(
		action: () => Promise<void>,
	): Promise<void> {
		const templaterTrigerAtCreate = this.templaterService.getPluginSetting(
			"trigger_on_file_creation",
		);
		try {
			if (templaterTrigerAtCreate) {
				await this.templaterService.setTemplaterSetting(
					"trigger_on_file_creation",
					false,
				);
			}
			await action();
		} finally {
			if (templaterTrigerAtCreate) {
				await this.templaterService.setTemplaterSetting(
					"trigger_on_file_creation",
					true,
				);
			}
		}
	}

	/**
	 * 询问单命令写入的子目录形式。
	 * 真实语义是「是否做 MyIOTO 子目录归一化」，返回 null 表示用户取消。
	 * 单测通过覆写本方法跳过真实弹窗。
	 */
	async askMyIotoSubFolderMode(): Promise<MyIotoSubFolderMode | null> {
		return askMyIotoSubFolderMode(this.app);
	}

	createNocoDBCommand(
		id: string,
		name: string,
		tableConfig: NocoDBTable,
		reloadOB: boolean = false,
		iotoUpdate: boolean = true,
		filterRecordsByDate: boolean = false,
		apiKey: string = this.settings.updateAPIKey,
		forceEnSyncFields: boolean = false,
		myIotoSubFolderChoice: boolean = false,
	) {
		this.addCommand({
			id,
			name,
			callback: async () => {
				let runConfig = tableConfig;

				if (myIotoSubFolderChoice) {
					const mode = await this.askMyIotoSubFolderMode();
					if (!mode) {
						new Notice(t("MYIOTO Update Cancelled"));
						return;
					}
					// 注册期求值的配置被闭包长期持有：必须复制，避免选择粘到下一次
					runConfig =
						mode === "unversioned"
							? { ...tableConfig, intialSetup: true }
							: { ...tableConfig };
				}

				await this.runSingleUpdateWithProgress({
					name,
					run: (progressOptions) =>
						this.withDisabledTemplaterTrigger(async () => {
							await this.executeNocoDBCommand(
								runConfig,
								iotoUpdate,
								filterRecordsByDate,
								apiKey,
								forceEnSyncFields,
								progressOptions,
							);
						}),
				});

				// reloadOB 命令走面板倒计时：结论先留在面板上，再 3 秒重载。
				if (reloadOB) {
					const reload = async () => {
						if (id === "get-setting-plugin") {
							await this.enableIotoSettingsPlugin();
						}
						this.app.commands.executeCommandById("app:reload");
					};
					if (this.progressPanel) {
						this.progressPanel.requestReload(reload);
					} else {
						await reload();
					}
				}
			},
		});
	}

	createRunAllUpdatesCommand(commandConfigs: CommandConfig[]) {
		this.addCommand({
			id: "run-all-updates",
			name: t("Deploy IOTO With One Click"),
			callback: async () => {
				await this.startDeploy(commandConfigs);
			},
		});
	}

	/**
	 * 框架文件阶段（core / help docs / myioto / css，可选 setting-plugin）。
	 *
	 * 从「一键部署」里原样抽出：MyIOTO 的跳过 / 首次下载 / 一次性迁移逻辑保持不变，
	 * 只是额外返回结构化的阶段结果，并支持文件级进度回调。
	 * 阶段内各表并行、单表失败不中断（沿用旧行为）。
	 */
	private async runFrameworkUpdate(
		commandConfigs: CommandConfig[],
		options: {
			/**
			 * 编排链路统一静音：状态由进度面板汇报，不再逐表弹 Notice。
			 * 缺省 `false`，即「原有更新方式」的提示照旧。
			 */
			quiet?: boolean;
			onProgress?: (done: number, total: number) => void;
		} = {},
	): Promise<StageResult> {
		const { quiet = false, onProgress } = options;
		const notify = (message: string) => {
			if (!quiet) new Notice(message);
		};

		const skipRequested =
			this.plugin.settings.skipMyIotoInAllUpdates === true;
		const deployed = this.plugin.settings.myIotoDeployed;
		const needsLocalCheck = skipRequested && deployed === undefined;
		const initialized =
			deployed === true ||
			(needsLocalCheck &&
				Utils.hasMyIotoContent(
					this.app.vault
						.getFiles()
						.map((file: { path: string }) => file.path),
					this.plugin.settings.iotoFrameworkPath
				));

		const skipMyIoto = skipRequested && initialized;
		const forceInitialDownload = skipRequested && !initialized;

		// 老用户一次性迁移：本地已有内容即视为已部署，之后不再依赖目录扫描
		if (needsLocalCheck && initialized) {
			this.plugin.settings.myIotoDeployed = true;
			await this.plugin.saveSettings();
		}

		const updateTasks = commandConfigs
			.filter((config) => config.isPartOfAllUpdates)
			.filter(
				(config) => !(skipMyIoto && config.id === "get-myioto")
			)
			.map((config) => ({
				id: config.id,
				name: config.name,
				tableConfig: config.tableConfig(),
			}));

		if (skipMyIoto) {
			notify(t("MYIOTO Skipped By Setting"));
		} else if (forceInitialDownload) {
			notify(t("MYIOTO Initial Download Ignores Skip"));
		}

		const items: StageItem[] = [];
		// 4 张表并行时，文件级进度会互相穿插：按表记录最新值再求和，
		// 保证整体进度只增不减（面板不会来回跳）。
		const fileDoneByTable = new Map<string, number>();
		const fileTotalByTable = new Map<string, number>();
		const reportProgress = () => {
			if (!onProgress) return;
			let done = 0;
			let total = 0;
			fileDoneByTable.forEach((value) => (done += value));
			fileTotalByTable.forEach((value) => (total += value));
			onProgress(done, total);
		};

		await this.withDisabledTemplaterTrigger(async () => {
			const updatePromises = updateTasks.map((task) => {
				return (async () => {
					try {
						notify(`${t("Executing")} ${task.name}...`);
						// 优化写法，直接通过对象映射判断是否需要设置 intialSetup
						const needInitialSetupIds = new Set([
							"get-myioto",
						]);
						if (needInitialSetupIds.has(task.id)) {
							task.tableConfig.intialSetup = true;
						}
						await this.executeNocoDBCommand(
							task.tableConfig,
							true,
							false,
							this.settings.updateAPIKey,
							false,
							{
								// 静音由调用方决定（全量链路 true），进度始终回传面板
								quiet,
								onProgress: (done, total) => {
									fileDoneByTable.set(task.id, done);
									fileTotalByTable.set(task.id, total);
									reportProgress();
								},
							}
						);

						if (
							task.id === "get-myioto" &&
							forceInitialDownload
						) {
							this.plugin.settings.myIotoDeployed = true;
							await this.plugin.saveSettings();
						}

						notify(`${task.name} ${t("completed")}`);
						return {
							status: "fulfilled",
							name: task.name,
						};
					} catch (error) {
						if (
							task.id === "get-myioto" &&
							forceInitialDownload
						) {
							this.plugin.settings.myIotoDeployed = false;
							await this.plugin.saveSettings();
						}
						notify(
							`${task.name} ${t("failed")}: ${
								error.message
							}`,
						);
						return {
							status: "rejected",
							name: task.name,
							reason: error,
						};
					}
				})();
			});

			const results = await Promise.allSettled(updatePromises);
			results.forEach((result, index) => {
				const name = updateTasks[index].name;
				if (result.status === "fulfilled") {
					const value = result.value as {
						status: string;
						reason?: unknown;
					};
					if (value.status === "fulfilled") {
						items.push({ label: name, status: "updated" });
					} else {
						items.push({
							label: name,
							status: "failed",
							detail:
								value.reason instanceof Error
									? value.reason.message
									: String(value.reason),
						});
					}
				} else {
					items.push({
						label: name,
						status: "failed",
						detail:
							result.reason instanceof Error
								? result.reason.message
								: String(result.reason),
					});
				}
			});
		});

		// 静音后「已跳过」只剩面板这一条通路：按原配置顺序插回本位。
		if (skipMyIoto) {
			const orderedConfigs = commandConfigs.filter(
				(config) => config.isPartOfAllUpdates,
			);
			const skipIndex = orderedConfigs.findIndex(
				(config) => config.id === "get-myioto",
			);
			if (skipIndex >= 0) {
				items.splice(skipIndex, 0, {
					label: orderedConfigs[skipIndex].name,
					status: "skipped",
				});
			}
		}

		const failedCount = items.filter(
			(item) => item.status === "failed",
		).length;
		// 跳过行不算「跑过一张表」：否则其余表全失败时会从 failed 降级成 partial
		const countedCount = items.filter(
			(item) => item.status !== "skipped",
		).length;
		const status: StageResult["status"] =
			countedCount > 0 && failedCount === 0
				? "done"
				: failedCount === countedCount
				? "failed"
				: "partial";

		return { stage: "framework", status, items };
	}

	private async executeWithReload(
		callback: () => Promise<void>,
	): Promise<void> {
		await callback();
		setTimeout(() => {
			this.app.commands.executeCommandById("app:reload");
		}, 1000);
	}

	private async enableIotoSettingsPlugin() {
		const pluginId = "ioto-settings";

		try {
			await PluginService.reloadAndEnablePlugin(this.app, pluginId);
		} catch (e) {
			console.error("Failed to enable ioto-settings", e);
		}
	}

	/**
	 * 根据插件注册表中的 key 安装对应的 IOTO 辅助插件。
	 * 下载源由 settings.pluginDownloadSource 决定（github / gitee）。
	 *
	 * 缺省参数保持独立安装命令的旧行为（有 Notice、装完自动重载）；
	 * 编排链路传入 `{ silent: true }` 后完全静音，结果由返回值上报面板。
	 */
	private async installPluginByKey(
		key: string,
		options: { silent?: boolean; autoReload?: boolean } = {},
	): Promise<InstallPluginResult> {
		const entry = IOTO_PLUGINS.find((p) => p.key === key);
		if (!entry) {
			// 静音契约：未知 key 也不弹 Notice，改由返回值上报
			return { status: "not-found", pluginId: key, error: "unknown-key" };
		}
		return this.installEntry(entry, options);
	}

	/**
	 * 一键部署时补齐两个最常用插件：未安装则装并启用，已安装则幂等升级。
	 *
	 * 顺序固定，单个失败被隔离但不吞掉——结果交给 `startDeploy` 逐条上报面板。
	 */
	private async installEssentialPlugins(): Promise<
		Array<{ key: string; result: InstallPluginResult }>
	> {
		const results: Array<{ key: string; result: InstallPluginResult }> = [];
		for (const key of ["ioto-tasks-center", "ioto-dashboard"]) {
			let result: InstallPluginResult;
			try {
				result = await this.installPluginByKey(key, { silent: true });
			} catch (e) {
				result = {
					status: "failed",
					pluginId: key,
					error: e instanceof Error ? e.message : String(e),
				};
			}
			results.push({ key, result });
		}
		return results;
	}

	/**
	 * 通道唯一计算点：一键命令 / 一键部署 / 辅助插件更新都走这里，
	 * 避免多处各写一遍选版口径。显式传入的 channel 优先（自身更新强制 stable）。
	 */
	private getUpdateChannel(): UpdateChannel {
		return isPreReleaseChannel(this.settings) ? "prerelease" : "stable";
	}

	/** 按下载源把一条注册项交给 GitHub / Gitee 服务。 */
	private async installEntry(
		entry: IOTOPluginEntry,
		options: InstallPluginOptions = {},
	): Promise<InstallPluginResult> {
		const source = this.settings.pluginDownloadSource || "gitee";
		const repoUrl =
			source === "github" ? entry.githubUrl : entry.giteeUrl;
		const installOptions: InstallPluginOptions = {
			...options,
			channel: options.channel ?? this.getUpdateChannel(),
		};
		if (source === "github") {
			return GithubService.installPluginFrom(
				this.app,
				repoUrl,
				installOptions,
			);
		}
		return GiteeService.installPluginFrom(
			this.app,
			repoUrl,
			installOptions,
		);
	}

	/**
	 * 阶段 3 的单个辅助插件：
	 * - 未安装 → 跳过（不下载、不新建目录）；
	 * - 当前 viewID 下不可见（SSG 仅同步版 / MDB 仅非同步版）→ 跳过；
	 * - 否则静音更新，结果由返回值上报。
	 */
	async updateAuxPluginByKey(key: string): Promise<InstallPluginResult> {
		const entry = IOTO_PLUGINS.find((p) => p.key === key);
		if (!entry) {
			return { status: "not-found", pluginId: key, error: "unknown-key" };
		}

		if (
			!isPluginVisible(
				entry,
				this.plugin.settings.updateIDs.iotoSettingPlugin?.viewID,
			)
		) {
			return { status: "skipped", pluginId: key, error: "view-id" };
		}

		if (!PluginService.resolveInstalledPluginId(this.app, key)) {
			return { status: "skipped", pluginId: key, error: "not-installed" };
		}

		return this.installEntry(entry, { autoReload: false, silent: true });
	}

	/** 阶段 2：Framework Setting 插件（+ 按需启用 ioto-settings）。 */
	private async updateSettingPluginStage(
		frameworkFailed: boolean,
	): Promise<StageResult> {
		const config = this.getCommandConfigs().find(
			(c) => c.id === "get-setting-plugin",
		);
		if (!config) {
			return { stage: "setting-plugin", status: "skipped", items: [] };
		}

		try {
			await this.executeNocoDBCommand(
				config.tableConfig(),
				true,
				false,
				this.settings.updateAPIKey,
				false,
				{ quiet: true },
			);
			// 框架文件没下全时不启用：启用一个半套的插件没有意义
			if (!frameworkFailed) {
				await this.enableIotoSettingsPlugin();
			}
			return {
				stage: "setting-plugin",
				status: "done",
				items: [{ label: config.name, status: "updated" }],
			};
		} catch (error) {
			return {
				stage: "setting-plugin",
				status: "failed",
				items: [
					{
						label: config.name,
						status: "failed",
						detail: error?.message ?? String(error),
					},
				],
			};
		}
	}

	/** 阶段 4：自身（最后执行，且不经过 reloadAndEnablePlugin）。 */
	private async updateSelfPlugin(): Promise<InstallPluginResult> {
		const source = this.settings.pluginDownloadSource || "gitee";
		const repoUrl =
			source === "github"
				? "https://github.com/shawndotty/ioto-update"
				: "https://gitee.com/johnnylearns/ioto-update";
		// 决策基线 #5：ioto-update 自身不做预发布通道，强制 stable；
		// 辅助插件的通道统一由 installEntry 计算，二者口径在这里汇合。
		const options: InstallPluginOptions = {
			autoReload: false,
			silent: true,
			channel: "stable",
		};
		if (source === "github") {
			return GithubService.installPluginFrom(this.app, repoUrl, options);
		}
		return GiteeService.installPluginFrom(this.app, repoUrl, options);
	}

	/**
	 * 进度面板工厂。单测里覆写成 `() => null` 即可完全脱离 DOM。
	 */
	createProgressPanel(title?: string): FullUpdateProgressPanel | null {
		const panel = new FullUpdateProgressPanel(title, () => {
			if (this.progressPanel === panel) this.progressPanel = null;
		});
		return panel;
	}

	destroyProgressPanel() {
		if (this.progressPanel) {
			this.progressPanel.destroy();
			this.progressPanel = null;
		}
	}

	/**
	 * 带面板执行一条「从 Airtable 取记录写文件」的单命令。
	 *
	 * 复用一键更新的进度面板与 FullUpdateEvent 契约，但不走编排器：
	 * 单命令只有一个单位（total = 1），文件级进度填小数只推进度条。
	 * `name` 是已经翻译好的命令名（调用方传入 t(...) 的结果）。
	 */
	private async runSingleUpdateWithProgress(config: {
		name: string;
		run: (options: NocoDBSyncOptions) => Promise<void>;
	}): Promise<void> {
		if (this.progressPanel !== null) {
			// 已有面板（一键更新/部署或另一条单命令）时拒绝，避免单字段被互相覆盖。
			// 用户关闭面板后宿主会清掉引用，下次命令即可正常执行。
			new Notice(t("Updating, plese wait for a moment"));
			return;
		}
		this.destroyProgressPanel();
		const panel = this.createProgressPanel(config.name);
		this.progressPanel = panel;
		const total = 1;
		const label = config.name;

		// 面板异常绝不能打断更新（同一键 try/catch 照抄 full-update-service）
		const emit = (event: FullUpdateEvent) => {
			try {
				panel?.handle(event);
			} catch (e) {
				console.error("Full update progress panel error:", e);
			}
		};

		emit({ type: "stage-start", stage: "single-command", total });

		let result: StageResult;
		let wroteAnything = false;
		let failed = 0;
		try {
			await config.run({
				quiet: true,
				onProgress: (done, all) => {
					emit({ type: "single-progress", done, total: all, label });
				},
			});
			wroteAnything = true;
			result = {
				stage: "single-command",
				status: "done",
				items: [{ label, status: "updated" }],
			};
		} catch (error) {
			failed = 1;
			result = {
				stage: "single-command",
				status: "failed",
				items: [
					{
						label,
						status: "failed",
						detail:
							error instanceof Error ? error.message : String(error),
					},
				],
			};
		}

		emit({ type: "stage-end", stage: "single-command", done: 1, result });
		emit({
			type: "finished",
			summary: {
				total,
				done: 1,
				wroteAnything,
				migratedIds: [],
				failed,
				stages: [result],
			},
		});
	}

	/**
	 * 一键更新完整 IOTO：框架 → Setting 插件 → 11 个辅助插件 → 自身。
	 *
	 * 面板订阅编排器事件；重载交给面板做 3 秒倒计时（没有面板时直接重载）。
	 */
	async startFullUpdate(): Promise<void> {
		this.destroyProgressPanel();
		const panel = this.createProgressPanel();
		this.progressPanel = panel;

		const frameworkConfigs = this.getCommandConfigs().filter(
			(config) =>
				config.isPartOfAllUpdates && config.id !== "get-setting-plugin",
		);

		await runFullUpdate({
			auxPluginKeys: IOTO_PLUGINS.map((entry) => entry.key),
			runFrameworkStage: (onProgress) =>
				this.runFrameworkUpdate(frameworkConfigs, {
					quiet: true,
					onProgress,
				}),
			updateSettingPlugin: ({ frameworkFailed }) =>
				this.updateSettingPluginStage(frameworkFailed),
			updateAuxPlugin: (key) => this.updateAuxPluginByKey(key),
			updateSelf: () => this.updateSelfPlugin(),
			reloadApp: () => {
				const reload = () =>
					this.app.commands.executeCommandById("app:reload");
				if (panel) {
					panel.requestReload(reload);
				} else {
					reload();
				}
			},
			onEvent: (event) => panel?.handle(event),
		});
	}

	/**
	 * 一键部署：框架同步 + 两个必备插件安装。
	 *
	 * 与 `startFullUpdate()` 共用同一块进度面板与事件契约，但走独立的轻量编排：
	 * 部署实际做的事不变（框架 5 表 + 装 2 插件 + 启用 ioto-settings + 重载一次），
	 * 只是把所有提示从 Notice 换成面板事件。阶段之间串行、阶段内失败不中断。
	 */
	async startDeploy(commandConfigs: CommandConfig[]): Promise<void> {
		this.destroyProgressPanel();
		const panel = this.createProgressPanel(t("Deploy Progress"));
		this.progressPanel = panel;
		const total = 3; // 1 个框架阶段 + 2 个必备插件
		const emit = (event: FullUpdateEvent) => panel?.handle(event);

		// 阶段 1：框架。quiet 让逐表 Notice 全部静音；文件级细分只喂进度条。
		emit({ type: "stage-start", stage: "framework", total });
		const framework = await this.runFrameworkUpdate(commandConfigs, {
			quiet: true,
			onProgress: (done, all) =>
				emit({ type: "framework-progress", done, total: all }),
		});
		emit({
			type: "stage-end",
			stage: "framework",
			done: 1,
			result: framework,
		});

		// 阶段 2：两个必备插件，逐个算进度单位；失败不中断且原因进面板明细。
		let done = 1;
		let failed = framework.items.filter(
			(item) => item.status === "failed",
		).length;
		const migratedIds: string[] = [];
		const items: StageItem[] = [];
		emit({ type: "stage-start", stage: "essential-plugins", total });
		const results = await this.installEssentialPlugins();
		results.forEach(({ key, result }, index) => {
			emit({
				type: "plugin-progress",
				stage: "essential-plugins",
				index,
				total,
				done,
				key,
			});
			const entry = IOTO_PLUGINS.find((item) => item.key === key);
			items.push({
				label: entry ? t(entry.nameKey) : key,
				status: result.status,
				detail: result.error,
			});
			if (result.legacyId) {
				migratedIds.push(
					`${result.legacyId} → ${result.pluginId ?? key}`,
				);
			}
			if (result.status === "failed" || result.status === "not-found") {
				failed += 1;
			}
			done += 1;
		});
		const pluginStage: StageResult = {
			stage: "essential-plugins",
			status: items.some((item) => item.status === "failed")
				? items.every((item) => item.status === "failed")
					? "failed"
					: "partial"
				: "done",
			items,
		};
		emit({
			type: "stage-end",
			stage: "essential-plugins",
			done,
			result: pluginStage,
		});

		emit({
			type: "finished",
			summary: {
				total,
				done,
				wroteAnything: framework.status !== "skipped",
				migratedIds,
				failed,
				stages: [framework, pluginStage],
			},
		});

		// 启用 ioto-settings 只影响自身配置，不占面板行、不发事件。
		if (framework.status === "done") await this.enableIotoSettingsPlugin();
		// 框架没失败才重载，让用户停在面板结论上（倒计时 / 立即重载）。
		if (framework.status !== "failed") {
			const reload = () => this.app.commands.executeCommandById("app:reload");
			if (panel) {
				panel.requestReload(reload);
			} else {
				reload();
			}
		}
	}
}
