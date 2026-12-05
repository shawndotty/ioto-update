/**
 * IOTO 辅助插件注册表。
 *
 * 此处集中维护所有可从 GitHub / Gitee 下载安装的 IOTO 生态插件，
 * 供命令面板（command-service.ts）与设置页 Plugins Center 共用，
 * 避免仓库 URL 等信息在多处重复硬编码。
 */

import type en from "../lang/locale/en";

type LangKey = keyof typeof en;

/** 插件可见性：sync-only = 仅同步版可见，non-sync-only = 仅非同步版可见。 */
export type PluginVisibility = "sync-only" | "non-sync-only";

export interface IOTOPluginEntry {
	/** 唯一标识，用于在列表中区分插件 */
	key: string;
	/** 显示名称对应的 i18n key */
	nameKey: LangKey;
	/** 插件描述对应的 i18n key */
	descKey: LangKey;
	/** GitHub 仓库地址 */
	githubUrl: string;
	/** Gitee 仓库地址 */
	giteeUrl: string;
	/** 可见性门禁；缺省 = 始终可见 */
	visibility?: PluginVisibility;
}

/**
 * 允许使用 Sync Scripts Generator 的 iotoSettingPlugin.viewID 白名单。
 * 与 command-service.ts 中的判断保持一致。
 */
export const SSG_VIEW_ID_WHITELIST = ["viwZvtQy1GDWu00sA", "viwwopZSx1IGoTiJE"];

/**
 * 旧插件 id → 当前 id。
 *
 * SlidesRup 在 v1.6.4 把 `manifest.id` 从 `slides-rup` 改成了 `slidesrup`
 * （目录名一直是 `slidesrup`）。≤1.6.3 的老用户磁盘上仍是旧 id：
 * 用新 id 查 `manifests` 会判成「未安装」，一键全量更新会静默漏掉它。
 * 这里只登记真实发生过的改名，不做通用别名机制。
 */
export const LEGACY_PLUGIN_IDS: Record<string, string> = {
	slidesrup: "slides-rup",
};

export const IOTO_PLUGINS: IOTOPluginEntry[] = [
	{
		key: "ioto-tasks-center",
		nameKey: "IOTO Tasks Center",
		descKey: "IOTO Tasks Center.desc",
		githubUrl: "https://github.com/shawndotty/ioto-tasks-center",
		giteeUrl: "https://gitee.com/johnnylearns/ioto-tasks-center",
	},
	{
		key: "ioto-template-generator",
		nameKey: "IOTO Template Generator",
		descKey: "IOTO Template Generator.desc",
		githubUrl: "https://github.com/shawndotty/ioto-template-generator",
		giteeUrl: "https://gitee.com/johnnylearns/ioto-template-generator",
	},
	{
		key: "sync-script-generator",
		nameKey: "Sync Scripts Generator",
		descKey: "Sync Scripts Generator.desc",
		githubUrl: "https://github.com/shawndotty/sync-script-generator",
		giteeUrl: "https://gitee.com/johnnylearns/sync-script-generator",
		visibility: "sync-only",
	},
	{
		key: "ioto-dashboard",
		nameKey: "IOTO Dashboard",
		descKey: "IOTO Dashboard.desc",
		githubUrl: "https://github.com/shawndotty/ioto-dashboard",
		giteeUrl: "https://gitee.com/johnnylearns/ioto-dashboard",
	},
	{
		key: "text-popup",
		nameKey: "Text Popup",
		descKey: "Text Popup.desc",
		githubUrl: "https://github.com/shawndotty/text-popup",
		giteeUrl: "https://gitee.com/johnnylearns/text-popup",
	},
	{
		key: "my-text-tools",
		nameKey: "My Text Tools",
		descKey: "My Text Tools.desc",
		githubUrl: "https://github.com/shawndotty/my-text-tools",
		giteeUrl: "https://gitee.com/johnnylearns/my-text-tools",
	},
	{
		key: "slidesrup",
		nameKey: "SlidesRup",
		descKey: "SlidesRup.desc",
		githubUrl: "https://github.com/shawndotty/slidesrup",
		giteeUrl: "https://gitee.com/johnnylearns/slidesrup",
	},
	{
		key: "obsidian-airtable-fetcher",
		nameKey: "Airtable Fetcher",
		descKey: "Airtable Fetcher.desc",
		githubUrl: "https://github.com/shawndotty/obsidian-airtable-fetcher",
		giteeUrl: "https://gitee.com/johnnylearns/obsidian-airtable-fetcher",
	},
	{
		key: "obsidian-feishu-fetcher",
		nameKey: "Feishu Fetcher",
		descKey: "Feishu Fetcher.desc",
		githubUrl: "https://github.com/shawndotty/obsidian-feishu-fetcher",
		giteeUrl: "https://gitee.com/johnnylearns/obsidian-feishu-fetcher",
	},
	{
		key: "obsidian-vika-fetcher",
		nameKey: "Vika Fetcher",
		descKey: "Vika Fetcher.desc",
		githubUrl: "https://github.com/shawndotty/obsidian-vika-fetcher",
		giteeUrl: "https://gitee.com/johnnylearns/obsidian-vika-fetcher",
	},
	{
		key: "ob-sync-with-mdb",
		nameKey: "Sync with MDB",
		descKey: "Sync with MDB.desc",
		githubUrl: "https://github.com/shawndotty/ob-sync-with-mdb",
		giteeUrl: "https://gitee.com/johnnylearns/ob-sync-with-mdb",
		visibility: "non-sync-only",
	},
];

/**
 * 判断给定的 viewID 是否在 SSG 白名单中。
 * @param viewID iotoSettingPlugin.viewID
 */
export function isSSGViewIDAllowed(viewID?: string): boolean {
	if (!viewID) return false;
	return SSG_VIEW_ID_WHITELIST.includes(viewID);
}

/**
 * 判断一个插件条目在当前 viewID 下是否可见。
 * 白名单命中 = 同步版；空 viewID 视为非同步版（fail-open，不误伤功能）。
 */
export function isPluginVisible(entry: IOTOPluginEntry, viewID?: string): boolean {
	const sync = isSSGViewIDAllowed(viewID);
	if (entry.visibility === "sync-only") return sync;
	if (entry.visibility === "non-sync-only") return !sync;
	return true;
}
