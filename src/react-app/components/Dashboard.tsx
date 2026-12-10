import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
	Bar,
	BarChart,
	CartesianGrid,
	Cell,
	Legend,
	Pie,
	PieChart,
	ResponsiveContainer,
	Tooltip,
	XAxis,
	YAxis,
} from "recharts";
import {
	ArrowRight,
	Cloud,
	Database,
	FileText,
	Send,
	Share2,
	Timer,
	TrendingUp,
	Users,
	type LucideIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import {
	getBackupOverview,
	getBackupStatus,
	getBackupVersions,
	getDashboardData,
	type BackupOverview,
	type BackupStatus,
	type BackupVersion,
	type PlatformAccount,
} from "@/react-app/api";
import type { Article } from "@/react-app/types";
import type { AccountStatistics, ArticlePublication, PublishTask } from "@/react-app/types/publications";
import { PlatformLogo } from "@/react-app/components/PlatformBrand";
import { getPlatformDisplayName } from "@/react-app/components/platform-brand-data";
import { DistributionInsights } from "@/react-app/components/DistributionInsights";
import { ArticlesInsightsCharts } from "@/react-app/components/ArticlesInsightsCharts";
import { AccountsInsightsCharts } from "@/react-app/components/AccountsInsightsCharts";
import { BackupInsightsCharts } from "@/react-app/components/BackupInsightsCharts";
import { buildArticleAnalytics, formatWordCountCompact } from "@/react-app/utils/article-analytics";
import {
	PLATFORM_CHART_COLORS,
	buildAccountAnalytics,
	buildPlatformAnalytics,
	formatDurationCompact,
	getPublicationDurationMs,
} from "@/react-app/utils/publish-analytics";
import { VISIBLE_PUBLISHABLE_PLATFORMS, isHiddenUiPlatform } from "@/shared/platform-settings";
import type { PublishablePlatformType } from "@/shared/types";

interface DashboardProps {
	articles: Article[];
	onNavigate?: (tab: string) => void;
}

type PlatformFilter = "all" | PublishablePlatformType;
type TrendRange = 7 | 14 | 30;

const trendRanges: Array<{ value: TrendRange; label: string }> = [
	{ value: 7, label: "7 天" },
	{ value: 14, label: "14 天" },
	{ value: 30, label: "30 天" },
];

const COMPOSITION_COLORS: Record<string, string> = {
	published: "#10b981",
	draft_created: "#f59e0b",
	failed: "#ef4444",
};

const COMPOSITION_LABELS: Record<string, string> = {
	published: "正式发布",
	draft_created: "草稿成功",
	failed: "失败",
};

const tooltipStyle = {
	borderRadius: 8,
	border: "1px solid #e8e8ec",
	fontSize: 12,
	boxShadow: "0 4px 16px rgba(0,0,0,0.08)",
	backgroundColor: "#ffffff",
} as const;

function formatDateKey(date: Date): string {
	return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function getTrend(publications: ArticlePublication[], range: TrendRange, platform: PlatformFilter, now: number) {
	const today = new Date(now);
	today.setHours(0, 0, 0, 0);

	const days = Array.from({ length: range }, (_, index) => {
		const date = new Date(today);
		date.setDate(today.getDate() - (range - 1 - index));
		return {
			key: formatDateKey(date),
			label: `${String(date.getMonth() + 1).padStart(2, "0")}/${String(date.getDate()).padStart(2, "0")}`,
			published: 0,
			drafts: 0,
			failed: 0,
		};
	});

	const map = new Map(days.map((day) => [day.key, day]));
	const totals = { published: 0, drafts: 0, failed: 0 };

	for (const publication of publications) {
		if (platform !== "all" && publication.platform !== platform) continue;
		const timestamp = publication.completedAt || publication.updatedAt || publication.createdAt;
		const bucket = map.get(formatDateKey(new Date(timestamp)));
		if (!bucket) continue;

		if (publication.status === "published") {
			bucket.published += 1;
			totals.published += 1;
		} else if (publication.status === "draft_created") {
			bucket.drafts += 1;
			totals.drafts += 1;
		} else if (publication.status === "failed") {
			bucket.failed += 1;
			totals.failed += 1;
		}
	}

	return { days, totals };
}

export function Dashboard({ articles, onNavigate }: DashboardProps) {
	const [accountStats, setAccountStats] = useState<AccountStatistics[]>([]);
	const [accounts, setAccounts] = useState<PlatformAccount[]>([]);
	const [publications, setPublications] = useState<ArticlePublication[]>([]);
	const [tasks, setTasks] = useState<PublishTask[]>([]);
	const [backupStatus, setBackupStatus] = useState<BackupStatus | null>(null);
	const [backupOverview, setBackupOverview] = useState<BackupOverview | null>(null);
	const [backupVersions, setBackupVersions] = useState<BackupVersion[]>([]);
	const [isLoading, setIsLoading] = useState(true);
	const [trendRange, setTrendRange] = useState<TrendRange>(14);
	const [trendPlatform, setTrendPlatform] = useState<PlatformFilter>("all");
	const [donutMode, setDonutMode] = useState<"composition" | "platform">("composition");
	const [referenceNow] = useState(() => Date.now());

	useEffect(() => {
		let cancelled = false;

		void (async () => {
			setIsLoading(true);
			try {
				const data = await getDashboardData();
				if (cancelled) return;
				const visibleAccounts = data.accounts.filter((account) => !isHiddenUiPlatform(account.platform));
				const visibleAccountIds = new Set(visibleAccounts.map((account) => account.id));
				const visiblePublications = data.publications.filter((pub) => !isHiddenUiPlatform(pub.platform));
				const visibleTasks = data.tasks.filter(
					(task) => !task.accountConfigs.length || task.accountConfigs.some((cfg) => !isHiddenUiPlatform(cfg.platform)),
				);
				setAccountStats(data.accountStats.filter((stat) => visibleAccountIds.has(stat.accountId)));
				setAccounts(visibleAccounts);
				setPublications(visiblePublications);
				setTasks(visibleTasks);
			} catch (error) {
				console.error("加载 Dashboard 核心数据失败", error);
			} finally {
				if (!cancelled) setIsLoading(false);
			}
		})();

		void (async () => {
			try {
				const [bkStatus, bkOverview, bkVersions] = await Promise.all([
					getBackupStatus().catch(() => null),
					getBackupOverview().catch(() => null),
					getBackupVersions().catch(() => [] as BackupVersion[]),
				]);
				if (cancelled) return;
				setBackupStatus(bkStatus);
				setBackupOverview(bkOverview);
				setBackupVersions(bkVersions);
			} catch (error) {
				console.error("加载 Dashboard 备份统计失败", error);
			}
		})();

		return () => {
			cancelled = true;
		};
	}, []);

	const summary = useMemo(() => {
		const articleAnalytics = buildArticleAnalytics(articles, publications, referenceNow);
		const platformAnalytics = buildPlatformAnalytics(publications, accounts);
		const accountAnalytics = buildAccountAnalytics(accounts, publications, accountStats);

		let totalFormalPublished = 0;
		let totalDraftPublished = 0;
		let totalFailed = 0;
		let totalDurationMs = 0;
		let timedRuns = 0;

		for (const pub of publications) {
			if (pub.status === "published") totalFormalPublished += 1;
			else if (pub.status === "draft_created") totalDraftPublished += 1;
			else if (pub.status === "failed") totalFailed += 1;
			const dur = getPublicationDurationMs(pub);
			if (dur !== null) {
				totalDurationMs += dur;
				timedRuns += 1;
			}
		}

		const totalSuccessful = totalFormalPublished + totalDraftPublished;
		const totalRuns = totalSuccessful + totalFailed;
		const successRate = totalRuns > 0 ? Math.round((totalSuccessful / totalRuns) * 100) : 0;
		const totalDurationSec = Math.round(totalDurationMs / 1000);
		const avgDurationSec = timedRuns > 0 ? Math.round(totalDurationMs / timedRuns / 1000) : 0;

		const verifiedAccounts = accounts.filter((account) => account.isActive && account.isVerified).length;
		const trend = getTrend(publications, trendRange, trendPlatform, referenceNow);

		const compositionData = [
			{ key: "published", name: COMPOSITION_LABELS.published, value: totalFormalPublished, color: COMPOSITION_COLORS.published },
			{ key: "draft_created", name: COMPOSITION_LABELS.draft_created, value: totalDraftPublished, color: COMPOSITION_COLORS.draft_created },
			{ key: "failed", name: COMPOSITION_LABELS.failed, value: totalFailed, color: COMPOSITION_COLORS.failed },
		].filter((item) => item.value > 0);

		const platformDonutData = platformAnalytics
			.filter((row) => row.published + row.drafts > 0)
			.map((row) => ({
				key: row.platform,
				name: row.label,
				value: row.published + row.drafts,
				color: PLATFORM_CHART_COLORS[row.platform],
			}));

		return {
			articleAnalytics,
			accountAnalytics,
			totalFormalPublished,
			totalDraftPublished,
			totalSuccessful,
			totalFailed,
			successRate,
			totalDurationSec,
			avgDurationSec,
			verifiedAccounts,
			totalAccounts: accounts.length,
			trend,
			compositionData,
			platformDonutData,
		};
	}, [accountStats, accounts, articles, publications, referenceNow, trendPlatform, trendRange]);

	const platformFilterOptions: Array<{ value: PlatformFilter; label: string }> = [
		{ value: "all", label: "全部" },
		...VISIBLE_PUBLISHABLE_PLATFORMS.map((platform) => ({ value: platform, label: getPlatformDisplayName(platform) })),
	];

	const backupSummaryText = useMemo(() => {
		if (!backupStatus) return "本地运行模式";
		if (!backupStatus.configured) return "云端备份未配置";
		if (backupStatus.paused) return "云端备份已暂停";
		if (backupStatus.running) return "云端同步中…";
		const mb = backupStatus.cloudBytes != null ? `${(backupStatus.cloudBytes / 1_000_000).toFixed(1)} MB` : "0 MB";
		return `云端已同步 · ${mb}`;
	}, [backupStatus]);

	const activeDonutData = donutMode === "composition" ? summary.compositionData : summary.platformDonutData;

	return (
		<div className="space-y-6 page-enter">
			{/* Compact Workspace Header */}
			<div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
				<div>
					<h1 className="font-display text-xl font-semibold text-design-text">数据总览工作台</h1>
					<p className="mt-0.5 text-[13px] text-design-textSecondary">
						平铺展示文章产出、分发效能、账号健康与云端备份核心指标。
					</p>
				</div>
				<div className="flex flex-wrap items-center gap-2">
					<Button variant="outline" size="sm" className="bg-white" onClick={() => onNavigate?.("articles")}>
						文章列表
					</Button>
					<Button variant="outline" size="sm" className="bg-white" onClick={() => onNavigate?.("distribution")}>
						分发任务
					</Button>
					<Button variant="outline" size="sm" className="bg-white" onClick={() => onNavigate?.("accounts")}>
						账号管理
					</Button>
					<Button variant="outline" size="sm" className="bg-white" onClick={() => onNavigate?.("settings")}>
						备份与设置
					</Button>
				</div>
			</div>

			{/* 4 Executive KPI Cards */}
			<div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
				<Card className="border-design-border bg-white">
					<CardContent className="p-4">
						<div className="flex items-center justify-between text-[12px] text-design-neutral">
							<span>文章库存</span>
							<FileText className="h-4 w-4 text-design-neutral" />
						</div>
						<p className="mt-1.5 text-2xl font-semibold tabular-nums text-design-text">
							{summary.articleAnalytics.totalArticles}
							<span className="ml-1 text-xs font-normal text-design-textSecondary">篇</span>
						</p>
						<p className="mt-1 truncate text-[12px] text-design-textSecondary">
							已分发 {summary.articleAnalytics.coverageRate}% · {formatWordCountCompact(summary.articleAnalytics.totalWords)}
						</p>
					</CardContent>
				</Card>

				<Card className="border-design-border bg-white">
					<CardContent className="p-4">
						<div className="flex items-center justify-between text-[12px] text-design-neutral">
							<span>累计成功分发</span>
							<Send className="h-4 w-4 text-emerald-600" />
						</div>
						<p className="mt-1.5 text-2xl font-semibold tabular-nums text-design-text">
							{summary.totalSuccessful}
						</p>
						<p className="mt-1 truncate text-[12px] text-design-textSecondary">
							正式 {summary.totalFormalPublished} · 草稿 {summary.totalDraftPublished} · 成功率 {summary.successRate}%
						</p>
					</CardContent>
				</Card>

				<Card className="border-design-border bg-white">
					<CardContent className="p-4">
						<div className="flex items-center justify-between text-[12px] text-design-neutral">
							<span>分发耗时与任务</span>
							<Timer className="h-4 w-4 text-design-neutral" />
						</div>
						<p className="mt-1.5 text-2xl font-semibold tabular-nums text-design-text">
							{formatDurationCompact(summary.avgDurationSec)}
							<span className="ml-1 text-xs font-normal text-design-textSecondary">/ 次</span>
						</p>
						<p className="mt-1 truncate text-[12px] text-design-textSecondary">
							累计 {formatDurationCompact(summary.totalDurationSec)} · 近 7 天任务 {tasks.length} 次
						</p>
					</CardContent>
				</Card>

				<Card className="border-design-border bg-white">
					<CardContent className="p-4">
						<div className="flex items-center justify-between text-[12px] text-design-neutral">
							<span>账号与云端备份</span>
							<Cloud className="h-4 w-4 text-design-neutral" />
						</div>
						<p className="mt-1.5 text-2xl font-semibold tabular-nums text-design-text">
							{summary.verifiedAccounts}/{summary.totalAccounts}
							<span className="ml-1 text-xs font-normal text-design-textSecondary">可用</span>
						</p>
						<p className="mt-1 truncate text-[12px] text-design-textSecondary">
							{backupSummaryText}
						</p>
					</CardContent>
				</Card>
			</div>

			{/* Section 1: Core Trend + Composition/Platform Donut */}
			<section className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1.45fr)_minmax(0,0.95fr)]">
				<Card className="min-w-0 border-design-border bg-white">
					<CardHeader className="space-y-3 pb-2">
						<div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
							<div>
								<CardTitle className="flex items-center gap-2 text-base">
									<TrendingUp className="h-4 w-4 text-emerald-600" />
									分发趋势
								</CardTitle>
								<CardDescription className="mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[12px]">
									<span>近 {trendRange} 天：</span>
									<span className="text-emerald-600">正式 {summary.trend.totals.published}</span>
									<span className="text-amber-600">草稿 {summary.trend.totals.drafts}</span>
									<span className="text-red-500">失败 {summary.trend.totals.failed}</span>
								</CardDescription>
							</div>
							<div className="inline-flex w-fit rounded-md border border-design-border bg-design-background p-0.5 text-[11px]">
								{trendRanges.map((item) => (
									<button
										key={item.value}
										type="button"
										onClick={() => setTrendRange(item.value)}
										className={cn(
											"rounded px-2.5 py-1 font-medium transition-colors",
											trendRange === item.value
												? "bg-brand-500 text-white"
												: "text-design-textSecondary hover:text-design-text",
										)}
									>
										{item.label}
									</button>
								))}
							</div>
						</div>
						<div className="flex flex-wrap gap-1.5">
							{platformFilterOptions.map((item) => (
								<button
									key={item.value}
									type="button"
									onClick={() => setTrendPlatform(item.value)}
									className={cn(
										"inline-flex shrink-0 items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors",
										trendPlatform === item.value
											? "border-brand-500 bg-brand-500 text-white"
											: "border-design-border bg-white text-design-textSecondary hover:bg-design-background",
									)}
								>
									{item.value !== "all" ? <PlatformLogo platform={item.value} size="xs" className="ring-0 shadow-none" /> : null}
									{item.label}
								</button>
							))}
						</div>
					</CardHeader>
					<CardContent>
						<div className="h-[260px] w-full min-w-0 overflow-hidden">
							<ResponsiveContainer width="100%" height={260} minWidth={0}>
								<BarChart data={summary.trend.days} margin={{ top: 8, right: 12, bottom: 0, left: -16 }}>
									<CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#f0f0f3" />
									<XAxis
										dataKey="label"
										tick={{ fontSize: 10, fill: "#9c9c9c" }}
										interval={trendRange === 30 ? 4 : trendRange === 14 ? 1 : 0}
										tickLine={false}
										axisLine={{ stroke: "#e8e8ec" }}
									/>
									<YAxis
										allowDecimals={false}
										tick={{ fontSize: 10, fill: "#9c9c9c" }}
										tickLine={false}
										axisLine={false}
										width={36}
									/>
									<Tooltip contentStyle={tooltipStyle} />
									<Legend
										verticalAlign="bottom"
										iconType="circle"
										iconSize={8}
										formatter={(value) => <span style={{ color: "#6b6b6b", fontSize: 11 }}>{value}</span>}
									/>
									<Bar dataKey="published" name="正式发布" stackId="trend" fill="#10b981" maxBarSize={26} isAnimationActive={false} />
									<Bar dataKey="drafts" name="草稿成功" stackId="trend" fill="#f59e0b" maxBarSize={26} isAnimationActive={false} />
									<Bar dataKey="failed" name="失败" stackId="trend" fill="#ef4444" radius={[3, 3, 0, 0]} maxBarSize={26} isAnimationActive={false} />
								</BarChart>
							</ResponsiveContainer>
						</div>
					</CardContent>
				</Card>

				<Card className="min-w-0 border-design-border bg-white">
					<CardHeader className="pb-2">
						<div className="flex flex-wrap items-start justify-between gap-2">
							<div className="space-y-0.5">
								<CardTitle className="text-base">
									{donutMode === "composition" ? "发布结果构成" : "平台成功占比"}
								</CardTitle>
								<CardDescription>
									{donutMode === "composition"
										? `综合成功率 ${summary.successRate}%，失败 ${summary.totalFailed} 次。`
										: "各平台成功投递次数（正式 + 草稿）占比。"}
								</CardDescription>
							</div>
							<div className="inline-flex rounded-md border border-design-border bg-design-background p-0.5 text-[11px]">
								<button
									type="button"
									onClick={() => setDonutMode("composition")}
									className={cn(
										"rounded px-2 py-1 font-medium transition-colors",
										donutMode === "composition"
											? "bg-brand-500 text-white"
											: "text-design-textSecondary hover:text-design-text",
									)}
								>
									发布构成
								</button>
								<button
									type="button"
									onClick={() => setDonutMode("platform")}
									className={cn(
										"rounded px-2 py-1 font-medium transition-colors",
										donutMode === "platform"
											? "bg-brand-500 text-white"
											: "text-design-textSecondary hover:text-design-text",
									)}
								>
									平台分布
								</button>
							</div>
						</div>
					</CardHeader>
					<CardContent>
						{activeDonutData.length === 0 ? (
							<div className="flex h-[280px] items-center justify-center rounded-xl border border-dashed border-design-border bg-design-background text-[12px] text-design-neutral">
								暂无发布记录
							</div>
						) : (
							<div className="relative h-[280px] w-full min-w-0 overflow-hidden">
								<ResponsiveContainer width="100%" height={280} minWidth={0}>
									<PieChart>
										<Pie
											data={activeDonutData}
											dataKey="value"
											nameKey="name"
											cx="50%"
											cy="43%"
											innerRadius={62}
											outerRadius={92}
											paddingAngle={2}
											stroke="none"
											isAnimationActive={false}
										>
											{activeDonutData.map((entry) => (
												<Cell key={entry.key} fill={entry.color} />
											))}
										</Pie>
										<Tooltip
											contentStyle={tooltipStyle}
											formatter={(value, name) => {
												const num = Number(value ?? 0);
												const denom = donutMode === "composition"
													? summary.totalSuccessful + summary.totalFailed
													: summary.totalSuccessful;
												const share = denom > 0 ? Math.round((num / denom) * 100) : 0;
												return [`${num} 次 (${share}%)`, String(name)];
											}}
										/>
										<Legend
											verticalAlign="bottom"
											iconType="circle"
											iconSize={8}
											formatter={(value: ReactNode) => (
												<span style={{ color: "#6b6b6b", fontSize: 11 }}>{value}</span>
											)}
										/>
									</PieChart>
								</ResponsiveContainer>
								<div className="pointer-events-none absolute inset-x-0 top-0 flex h-[210px] flex-col items-center justify-center">
									<p className="text-2xl font-semibold tabular-nums text-design-text">
										{summary.totalSuccessful}
									</p>
									<p className="text-[11px] text-design-neutral">
										{donutMode === "composition" ? `成功率 ${summary.successRate}%` : "累计成功"}
									</p>
								</div>
							</div>
						)}
					</CardContent>
				</Card>
			</section>

			{/* Section 2: Distribution Performance */}
			<section className="space-y-3 border-t border-design-border/80 pt-5">
				<SectionHeading
					icon={Share2}
					title="分发效能分析"
					description="按平台与账号维度对比平均/总耗时、成功产出与明细指标"
					actionLabel="前往分发中心"
					onAction={() => onNavigate?.("distribution")}
				/>
				<DistributionInsights
					publications={publications}
					accounts={accounts}
					tasks={tasks}
					isLoading={isLoading}
					showKpis={false}
					showTable={true}
				/>
			</section>

			{/* Section 3: Articles Coverage & Creation Analytics */}
			<section className="space-y-3 border-t border-design-border/80 pt-5">
				<SectionHeading
					icon={FileText}
					title="文章内容与覆盖分析"
					description="统计各平台文章覆盖率、创作趋势、分发深度与热门标签"
					actionLabel="前往文章列表"
					onAction={() => onNavigate?.("articles")}
				/>
				<ArticlesInsightsCharts
					articles={articles}
					publications={publications}
					isLoading={isLoading}
					showKpis={false}
				/>
			</section>

			{/* Section 4: Account Health & Output */}
			<section className="space-y-3 border-t border-design-border/80 pt-5">
				<SectionHeading
					icon={Users}
					title="账号健康与产出分析"
					description="监控各平台账号认证健康度、投递产出对比与稳定性/耗时排行"
					actionLabel="前往账号管理"
					onAction={() => onNavigate?.("accounts")}
				/>
				<AccountsInsightsCharts
					accounts={accounts}
					accountAnalytics={summary.accountAnalytics}
					activeFilter="all"
					showKpis={false}
				/>
			</section>

			{/* Section 5: Storage & Cloud Backup */}
			{backupOverview ? (
				<section className="space-y-3 border-t border-design-border/80 pt-5">
					<SectionHeading
						icon={Database}
						title="数据存储与云端备份"
						description="本地业务模块存储占用、备份体积占比与云端 7 天版本配额"
						actionLabel="前往备份设置"
						onAction={() => onNavigate?.("settings")}
					/>
					<BackupInsightsCharts
						overview={backupOverview}
						draftScopes={backupOverview.scopes}
						versions={backupVersions}
						cloudBytes={backupStatus?.cloudBytes ?? backupOverview.cloudBytes}
					/>
				</section>
			) : null}
		</div>
	);
}

function SectionHeading({
	icon: Icon,
	title,
	description,
	actionLabel,
	onAction,
}: {
	icon: LucideIcon;
	title: string;
	description: string;
	actionLabel: string;
	onAction: () => void;
}) {
	return (
		<div className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:justify-between">
			<div className="min-w-0">
				<h2 className="flex items-center gap-2 text-[15px] font-semibold text-design-text">
					<Icon className="h-4 w-4 shrink-0 text-design-neutral" />
					<span>{title}</span>
				</h2>
				<p className="mt-0.5 text-[12px] text-design-textSecondary">{description}</p>
			</div>
			<Button
				type="button"
				variant="ghost"
				size="sm"
				className="h-7 w-fit shrink-0 gap-1 px-2 text-[12px] text-brand-600 hover:bg-brand-50 hover:text-brand-700"
				onClick={onAction}
			>
				{actionLabel}
				<ArrowRight className="h-3.5 w-3.5" />
			</Button>
		</div>
	);
}
