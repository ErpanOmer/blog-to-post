import { useMemo, useState } from "react";
import {
	Bar,
	BarChart,
	CartesianGrid,
	Cell,
	Legend,
	ResponsiveContainer,
	Tooltip,
	XAxis,
	YAxis,
} from "recharts";
import { Clock, FileText, Globe, Layers, Loader2, Timer } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import type { PlatformAccount } from "@/react-app/api";
import type { ArticlePublication, PublishTask } from "@/react-app/types/publications";
import {
	buildAccountAnalytics,
	buildPlatformAnalytics,
	formatDurationCompact,
	getPublicationDurationMs,
} from "@/react-app/utils/publish-analytics";
import { isPublicationCountedForPlatformFilter } from "@/react-app/utils/article-platform-filter";
import { PlatformLogo } from "@/react-app/components/PlatformBrand";

interface DistributionInsightsProps {
	publications: ArticlePublication[];
	accounts: PlatformAccount[];
	tasks: PublishTask[];
	isLoading?: boolean;
	showKpis?: boolean;
	showHeaderBar?: boolean;
	showTable?: boolean;
}

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

const tooltipStyle = {
	borderRadius: 8,
	border: "1px solid #e8e8ec",
	fontSize: 12,
	boxShadow: "0 4px 16px rgba(0,0,0,0.08)",
	backgroundColor: "#ffffff",
} as const;

export function DistributionInsights({
	publications,
	accounts,
	tasks,
	isLoading = false,
	showKpis = true,
	showHeaderBar = true,
	showTable = true,
}: DistributionInsightsProps) {
	const [range, setRange] = useState<"all" | "7d">("all");
	const [dimension, setDimension] = useState<"platform" | "account">("platform");
	const [durationMetric, setDurationMetric] = useState<"avg" | "total">("avg");
	const [referenceNow, setReferenceNow] = useState(() => Date.now());

	const sinceMs = useMemo(
		() => (range === "7d" ? referenceNow - SEVEN_DAYS_MS : undefined),
		[range, referenceNow],
	);

	const scopedPublications = useMemo(() => {
		if (sinceMs === undefined) return publications;
		return publications.filter(
			(pub) => (pub.completedAt || pub.updatedAt || pub.createdAt || pub.startedAt || 0) >= sinceMs,
		);
	}, [publications, sinceMs]);

	const platformRows = useMemo(
		() => buildPlatformAnalytics(publications, accounts, { sinceMs }).filter((row) => row.totalRuns > 0 || row.accountCount > 0),
		[publications, accounts, sinceMs],
	);

	const accountRows = useMemo(
		() => buildAccountAnalytics(accounts, publications, [], { sinceMs }),
		[accounts, publications, sinceMs],
	);

	const overview = useMemo(() => {
		const activePlatforms = new Set(platformRows.filter((row) => row.totalRuns > 0).map((row) => row.platform)).size;
		const activeAccounts = accounts.filter((account) => account.isActive).length;
		const deliveredArticleIds = new Set<string>();
		let published = 0;
		let drafts = 0;
		let failed = 0;
		let totalDurationMs = 0;
		let timedRuns = 0;

		for (const pub of scopedPublications) {
			if (pub.status === "published") published += 1;
			else if (pub.status === "draft_created") drafts += 1;
			else if (pub.status === "failed") failed += 1;
			if (isPublicationCountedForPlatformFilter(pub)) {
				deliveredArticleIds.add(pub.articleId);
			}
			const duration = getPublicationDurationMs(pub);
			if (duration !== null) {
				totalDurationMs += duration;
				timedRuns += 1;
			}
		}

		const totalRuns = published + drafts + failed;
		const successCount = published + drafts;
		const successRate = totalRuns > 0 ? Math.round((successCount / totalRuns) * 100) : 0;
		const totalDurationSec = Math.round(totalDurationMs / 1000);
		const avgDurationSec = timedRuns > 0 ? Math.round(totalDurationMs / timedRuns / 1000) : 0;

		return {
			activePlatforms,
			totalAccounts: accounts.length,
			activeAccounts,
			deliveredArticles: deliveredArticleIds.size,
			successCount,
			totalRuns,
			successRate,
			totalDurationSec,
			avgDurationSec,
			timedRuns,
			recentTasksCount: tasks.length,
		};
	}, [accounts, platformRows, scopedPublications, tasks.length]);

	const durationChartData = useMemo(() => {
		if (dimension === "platform") {
			return platformRows
				.filter((row) => row.timedRuns > 0)
				.map((row) => ({
					key: row.platform,
					name: row.label,
					value: durationMetric === "avg" ? row.avgDurationSec : row.totalDurationMin,
					avgDurationSec: row.avgDurationSec,
					totalDurationSec: row.totalDurationSec,
					articleCount: row.articleCount,
					totalRuns: row.totalRuns,
					successRate: row.successRate,
					color: row.color,
				}))
				.sort((a, b) => b.value - a.value);
		}
		return accountRows
			.filter((row) => row.timedRuns > 0)
			.map((row) => ({
				key: row.accountId,
				name: row.shortLabel,
				fullName: `${row.platformLabel} · ${row.accountName}`,
				value: durationMetric === "avg" ? row.avgDurationSec : row.totalDurationMin,
				avgDurationSec: row.avgDurationSec,
				totalDurationSec: row.totalDurationSec,
				articleCount: row.articleCount,
				totalRuns: row.totalRuns,
				successRate: row.successRate,
				color: row.color,
			}))
			.sort((a, b) => b.value - a.value);
	}, [accountRows, dimension, durationMetric, platformRows]);

	const outcomeChartData = useMemo(() => {
		if (dimension === "platform") {
			return platformRows
				.filter((row) => row.totalRuns > 0)
				.map((row) => ({
					key: row.platform,
					name: row.label,
					published: row.published,
					drafts: row.drafts,
					failed: row.failed,
					articleCount: row.articleCount,
					accountCount: row.accountCount,
					successRate: row.successRate,
					avgDurationSec: row.avgDurationSec,
					totalDurationSec: row.totalDurationSec,
				}));
		}
		return accountRows
			.filter((row) => row.totalRuns > 0)
			.map((row) => ({
				key: row.accountId,
				name: row.shortLabel,
				published: row.published,
				drafts: row.drafts,
				failed: row.failed,
				articleCount: row.articleCount,
				accountCount: 1,
				successRate: row.successRate,
				avgDurationSec: row.avgDurationSec,
				totalDurationSec: row.totalDurationSec,
			}));
	}, [accountRows, dimension, platformRows]);

	if (isLoading && publications.length === 0) {
		return (
			<Card className="border-design-border bg-white">
				<CardContent className="flex h-44 items-center justify-center text-[13px] text-design-neutral">
					<Loader2 className="mr-2 h-4 w-4 animate-spin" />
					正在加载分发统计图表...
				</CardContent>
			</Card>
		);
	}

	const tableRows = dimension === "platform" ? platformRows : accountRows;
	const durationChartHeight = Math.max(260, durationChartData.length * 32 + 44);
	const outcomeChartHeight = Math.max(260, outcomeChartData.length * 32 + 52);
	const yAxisWidth = dimension === "platform" ? 96 : 148;

	return (
		<div className="space-y-4">
			{showHeaderBar ? (
				<div className="flex flex-col gap-3 rounded-xl border border-design-border bg-white px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
					<div>
						<h2 className="text-[14px] font-semibold text-design-text">分发效能总览</h2>
						<p className="text-[12px] text-design-textSecondary">
							按平台与账号统计平均耗时、总耗时、覆盖文章数及投递成功率。
						</p>
					</div>
					<div className="flex flex-wrap items-center gap-2">
						<div className="inline-flex rounded-md border border-design-border bg-design-background p-0.5 text-[12px]">
							<button
								type="button"
								onClick={() => setDimension("platform")}
								className={`rounded px-2.5 py-1 font-medium transition-colors ${
									dimension === "platform"
										? "bg-brand-500 text-white"
										: "text-design-textSecondary hover:text-design-text"
								}`}
							>
								按平台
							</button>
							<button
								type="button"
								onClick={() => setDimension("account")}
								className={`rounded px-2.5 py-1 font-medium transition-colors ${
									dimension === "account"
										? "bg-brand-500 text-white"
										: "text-design-textSecondary hover:text-design-text"
								}`}
							>
								按账号
							</button>
						</div>

						<div className="inline-flex rounded-md border border-design-border bg-design-background p-0.5 text-[12px]">
							<button
								type="button"
								onClick={() => setRange("all")}
								className={`rounded px-2.5 py-1 font-medium transition-colors ${
									range === "all"
										? "bg-brand-500 text-white"
										: "text-design-textSecondary hover:text-design-text"
								}`}
							>
								全部记录
							</button>
							<button
								type="button"
								onClick={() => {
									setReferenceNow(Date.now());
									setRange("7d");
								}}
								className={`rounded px-2.5 py-1 font-medium transition-colors ${
									range === "7d"
										? "bg-brand-500 text-white"
										: "text-design-textSecondary hover:text-design-text"
								}`}
							>
								最近 7 天
							</button>
						</div>
					</div>
				</div>
			) : null}

			{showKpis ? (
				<div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
				<Card className="border-design-border bg-white">
					<CardContent className="p-4">
						<div className="flex items-center justify-between text-[12px] text-design-neutral">
							<span>覆盖平台 / 账号</span>
							<Globe className="h-4 w-4 text-design-neutral" />
						</div>
						<p className="mt-1.5 text-2xl font-semibold tabular-nums text-design-text">
							{overview.activePlatforms}
							<span className="ml-1 text-xs font-normal text-design-textSecondary">个平台</span>
						</p>
						<p className="mt-1 truncate text-[12px] text-design-textSecondary">
							启用账号 {overview.activeAccounts}/{overview.totalAccounts} · 7 天任务 {overview.recentTasksCount} 次
						</p>
					</CardContent>
				</Card>

				<Card className="border-design-border bg-white">
					<CardContent className="p-4">
						<div className="flex items-center justify-between text-[12px] text-design-neutral">
							<span>覆盖文章数</span>
							<FileText className="h-4 w-4 text-design-neutral" />
						</div>
						<p className="mt-1.5 text-2xl font-semibold tabular-nums text-design-text">
							{overview.deliveredArticles}
							<span className="ml-1 text-xs font-normal text-design-textSecondary">篇</span>
						</p>
						<p className="mt-1 truncate text-[12px] text-design-textSecondary">
							成功分发 {overview.successCount} 次 · 总尝试 {overview.totalRuns} 次
						</p>
					</CardContent>
				</Card>

				<Card className="border-design-border bg-white">
					<CardContent className="p-4">
						<div className="flex items-center justify-between text-[12px] text-design-neutral">
							<span>单次平均耗时</span>
							<Timer className="h-4 w-4 text-design-neutral" />
						</div>
						<p className="mt-1.5 text-2xl font-semibold tabular-nums text-design-text">
							{formatDurationCompact(overview.avgDurationSec)}
						</p>
						<p className="mt-1 truncate text-[12px] text-design-textSecondary">
							基于 {overview.timedRuns} 条完整耗时记录
						</p>
					</CardContent>
				</Card>

				<Card className="border-design-border bg-white">
					<CardContent className="p-4">
						<div className="flex items-center justify-between text-[12px] text-design-neutral">
							<span>累计分发耗时</span>
							<Clock className="h-4 w-4 text-design-neutral" />
						</div>
						<p className="mt-1.5 text-2xl font-semibold tabular-nums text-design-text">
							{formatDurationCompact(overview.totalDurationSec)}
						</p>
						<p className="mt-1 truncate text-[12px] text-design-textSecondary">
							整体成功率 {overview.successRate}%
						</p>
					</CardContent>
				</Card>
			</div>
			) : null}

			<div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
				<Card className="min-w-0 border-design-border bg-white">
					<CardHeader className="pb-2">
						<div className="flex flex-wrap items-start justify-between gap-2">
							<div className="space-y-1">
								<CardTitle className="text-base">
									{dimension === "platform" ? "各平台分发耗时" : "各账号分发耗时"}
								</CardTitle>
								<CardDescription>
									{durationMetric === "avg" ? "单篇平均耗时（秒），快速识别慢速平台。" : "累计总耗时（分钟），衡量各渠道时间投入。"}
								</CardDescription>
							</div>
							<div className="inline-flex rounded-md border border-design-border bg-design-background p-0.5 text-[11px]">
								<button
									type="button"
									onClick={() => setDurationMetric("avg")}
									className={`rounded px-2 py-0.5 font-medium transition-colors ${
										durationMetric === "avg"
											? "bg-brand-500 text-white"
											: "text-design-textSecondary hover:text-design-text"
									}`}
								>
									平均耗时
								</button>
								<button
									type="button"
									onClick={() => setDurationMetric("total")}
									className={`rounded px-2 py-0.5 font-medium transition-colors ${
										durationMetric === "total"
											? "bg-brand-500 text-white"
											: "text-design-textSecondary hover:text-design-text"
									}`}
								>
									总耗时
								</button>
							</div>
						</div>
					</CardHeader>
					<CardContent>
						{durationChartData.length === 0 ? (
							<div className="flex h-64 items-center justify-center rounded-xl border border-dashed border-design-border bg-design-background text-[12px] text-design-neutral">
								当前时间范围内暂无耗时统计
							</div>
						) : (
							<div className="w-full min-w-0 overflow-hidden" style={{ height: durationChartHeight }}>
								<ResponsiveContainer width="100%" height={durationChartHeight} minWidth={0}>
									<BarChart
										data={durationChartData}
										layout="vertical"
										margin={{ top: 6, right: 20, bottom: 4, left: 8 }}
									>
										<CartesianGrid strokeDasharray="3 3" horizontal={false} stroke="#f0f0f3" />
										<XAxis
											type="number"
											tick={{ fontSize: 11, fill: "#9c9c9c" }}
											tickLine={false}
											axisLine={{ stroke: "#e8e8ec" }}
											tickFormatter={(val) => (durationMetric === "avg" ? `${val}s` : `${val}m`)}
										/>
										<YAxis
											type="category"
											dataKey="name"
											width={yAxisWidth}
											tick={{ fontSize: 11, fill: "#52525b" }}
											tickLine={false}
											axisLine={false}
										/>
										<Tooltip
											contentStyle={tooltipStyle}
											labelFormatter={(label, payload) => {
												const row = payload?.[0]?.payload as { fullName?: string } | undefined;
												return row?.fullName || String(label);
											}}
											formatter={(_val, _name, item) => {
												const row = item?.payload as {
													avgDurationSec?: number;
													totalDurationSec?: number;
													articleCount?: number;
													successRate?: number;
												} | undefined;
												return [
													`均耗 ${formatDurationCompact(row?.avgDurationSec ?? 0)} · 总耗 ${formatDurationCompact(row?.totalDurationSec ?? 0)} · ${row?.articleCount ?? 0} 篇 (${row?.successRate ?? 0}%)`,
													durationMetric === "avg" ? "平均耗时" : "累计耗时",
												];
											}}
										/>
										<Bar dataKey="value" radius={[0, 4, 4, 0]} barSize={18} isAnimationActive={false}>
											{durationChartData.map((entry) => (
												<Cell key={entry.key} fill={entry.color} />
											))}
										</Bar>
									</BarChart>
								</ResponsiveContainer>
							</div>
						)}
					</CardContent>
				</Card>

				<Card className="min-w-0 border-design-border bg-white">
					<CardHeader className="space-y-1 pb-2">
						<CardTitle className="text-base">
							{dimension === "platform" ? "各平台分发产出与结果" : "各账号分发产出与结果"}
						</CardTitle>
						<CardDescription>正式发布、草稿与失败次数堆叠对比，悬停查看覆盖文章数。</CardDescription>
					</CardHeader>
					<CardContent>
						{outcomeChartData.length === 0 ? (
							<div className="flex h-64 items-center justify-center rounded-xl border border-dashed border-design-border bg-design-background text-[12px] text-design-neutral">
								当前时间范围内暂无分发产出记录
							</div>
						) : (
							<div className="w-full min-w-0 overflow-hidden" style={{ height: outcomeChartHeight }}>
								<ResponsiveContainer width="100%" height={outcomeChartHeight} minWidth={0}>
									<BarChart
										data={outcomeChartData}
										layout="vertical"
										margin={{ top: 6, right: 20, bottom: 8, left: 8 }}
									>
										<CartesianGrid strokeDasharray="3 3" horizontal={false} stroke="#f0f0f3" />
										<XAxis
											type="number"
											tick={{ fontSize: 11, fill: "#9c9c9c" }}
											tickLine={false}
											axisLine={{ stroke: "#e8e8ec" }}
										/>
										<YAxis
											type="category"
											dataKey="name"
											width={yAxisWidth}
											tick={{ fontSize: 11, fill: "#52525b" }}
											tickLine={false}
											axisLine={false}
										/>
										<Tooltip
											contentStyle={tooltipStyle}
											labelFormatter={(label, payload) => {
												const row = payload?.[0]?.payload as { articleCount?: number; successRate?: number } | undefined;
												return `${String(label)} · 覆盖 ${row?.articleCount ?? 0} 篇文章 · 成功率 ${row?.successRate ?? 0}%`;
											}}
										/>
										<Legend
											verticalAlign="bottom"
											iconType="circle"
											iconSize={8}
											formatter={(value) => <span style={{ color: "#6b6b6b", fontSize: 11 }}>{value}</span>}
										/>
										<Bar dataKey="published" name="正式发布" stackId="runs" fill="#10b981" barSize={16} isAnimationActive={false} />
										<Bar dataKey="drafts" name="草稿" stackId="runs" fill="#f59e0b" barSize={16} isAnimationActive={false} />
										<Bar dataKey="failed" name="失败" stackId="runs" fill="#ef4444" radius={[0, 4, 4, 0]} barSize={16} isAnimationActive={false} />
									</BarChart>
								</ResponsiveContainer>
							</div>
						)}
					</CardContent>
				</Card>
			</div>

			{showTable && tableRows.length > 0 ? (
				<Card className="border-design-border bg-white">
					<CardHeader className="pb-2">
						<CardTitle className="flex items-center gap-2 text-base">
							<Layers className="h-4 w-4 text-design-textSecondary" />
							{dimension === "platform" ? "平台明细指标" : "账号明细指标"}
						</CardTitle>
					</CardHeader>
					<CardContent>
						<div className="overflow-x-auto">
							<table className="w-full min-w-[620px] border-collapse text-left text-[12px]">
								<thead>
									<tr className="border-b border-design-border text-design-neutral">
										<th className="py-2 pr-3 font-medium">{dimension === "platform" ? "平台" : "账号"}</th>
										<th className="px-2 py-2 font-medium">{dimension === "platform" ? "账号数" : "状态"}</th>
										<th className="px-2 py-2 text-right font-medium">覆盖文章</th>
										<th className="px-2 py-2 text-right font-medium">正式 / 草稿 / 失败</th>
										<th className="px-2 py-2 text-right font-medium">成功率</th>
										<th className="px-2 py-2 text-right font-medium">平均耗时</th>
										<th className="py-2 pl-2 text-right font-medium">总耗时</th>
									</tr>
								</thead>
								<tbody className="divide-y divide-design-border">
									{dimension === "platform"
										? platformRows.map((row) => (
											<tr key={row.platform} className="hover:bg-design-background/60">
												<td className="py-2 pr-3">
													<div className="flex items-center gap-2 font-medium text-design-text">
														<PlatformLogo platform={row.platform} size="xs" className="ring-0 shadow-none" />
														<span>{row.label}</span>
													</div>
												</td>
												<td className="px-2 py-2 tabular-nums text-design-textSecondary">
													{row.activeAccountCount}/{row.accountCount}
												</td>
												<td className="px-2 py-2 text-right font-medium tabular-nums text-design-text">
													{row.articleCount} 篇
												</td>
												<td className="px-2 py-2 text-right tabular-nums text-design-textSecondary">
													<span className="text-emerald-600">{row.published}</span>
													{" / "}
													<span className="text-amber-600">{row.drafts}</span>
													{" / "}
													<span className="text-red-500">{row.failed}</span>
												</td>
												<td className="px-2 py-2 text-right tabular-nums">
													<Badge
														variant="outline"
														className={
															row.totalRuns === 0
																? "border-design-border bg-design-background text-design-neutral"
																: row.successRate >= 85
																	? "border-emerald-200 bg-emerald-50 text-emerald-700"
																	: row.successRate >= 60
																		? "border-amber-200 bg-amber-50 text-amber-700"
																		: "border-red-200 bg-red-50 text-red-700"
														}
													>
														{row.totalRuns > 0 ? `${row.successRate}%` : "-"}
													</Badge>
												</td>
												<td className="px-2 py-2 text-right tabular-nums text-design-textSecondary">
													{row.timedRuns > 0 ? formatDurationCompact(row.avgDurationSec) : "-"}
												</td>
												<td className="py-2 pl-2 text-right font-medium tabular-nums text-design-text">
													{row.timedRuns > 0 ? formatDurationCompact(row.totalDurationSec) : "-"}
												</td>
											</tr>
										))
										: accountRows.map((row) => (
											<tr key={row.accountId} className="hover:bg-design-background/60">
												<td className="py-2 pr-3">
													<div className="flex items-center gap-2">
														<PlatformLogo platform={row.platform} size="xs" className="ring-0 shadow-none" />
														<span className="max-w-[200px] truncate font-medium text-design-text" title={row.accountName}>
															{row.accountName}
														</span>
													</div>
												</td>
												<td className="px-2 py-2">
													<Badge
														variant="outline"
														className={
															!row.isActive
																? "border-design-border bg-design-background text-design-neutral"
																: row.isVerified
																	? "border-emerald-200 bg-emerald-50 text-emerald-700"
																	: "border-red-200 bg-red-50 text-red-700"
														}
													>
														{!row.isActive ? "已停用" : row.isVerified ? "已验证" : "未验证"}
													</Badge>
												</td>
												<td className="px-2 py-2 text-right font-medium tabular-nums text-design-text">
													{row.articleCount} 篇
												</td>
												<td className="px-2 py-2 text-right tabular-nums text-design-textSecondary">
													<span className="text-emerald-600">{row.published}</span>
													{" / "}
													<span className="text-amber-600">{row.drafts}</span>
													{" / "}
													<span className="text-red-500">{row.failed}</span>
												</td>
												<td className="px-2 py-2 text-right tabular-nums">
													<Badge
														variant="outline"
														className={
															row.totalRuns === 0
																? "border-design-border bg-design-background text-design-neutral"
																: row.successRate >= 85
																	? "border-emerald-200 bg-emerald-50 text-emerald-700"
																	: row.successRate >= 60
																		? "border-amber-200 bg-amber-50 text-amber-700"
																		: "border-red-200 bg-red-50 text-red-700"
														}
													>
														{row.totalRuns > 0 ? `${row.successRate}%` : "-"}
													</Badge>
												</td>
												<td className="px-2 py-2 text-right tabular-nums text-design-textSecondary">
													{row.timedRuns > 0 ? formatDurationCompact(row.avgDurationSec) : "-"}
												</td>
												<td className="py-2 pl-2 text-right font-medium tabular-nums text-design-text">
													{row.timedRuns > 0 ? formatDurationCompact(row.totalDurationSec) : "-"}
												</td>
											</tr>
										))}
								</tbody>
							</table>
						</div>
					</CardContent>
				</Card>
			) : null}
		</div>
	);
}
