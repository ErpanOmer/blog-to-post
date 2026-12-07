import { useState, type ReactNode } from "react";
import {
	Bar,
	BarChart,
	CartesianGrid,
	Cell,
	ComposedChart,
	Legend,
	Line,
	LineChart,
	Pie,
	PieChart,
	ReferenceLine,
	ResponsiveContainer,
	Tooltip,
	XAxis,
	YAxis,
} from "recharts";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@/components/ui/card";
import type { PlatformRollup } from "@/react-app/components/Dashboard";
import { getPlatformDisplayName } from "@/react-app/components/platform-brand-data";
import {
	PLATFORM_CHART_COLORS,
	formatDurationCompact,
	type AccountAnalyticsRow,
	type PlatformAnalyticsRow,
} from "@/react-app/utils/publish-analytics";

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

export interface DashboardInsightsProps {
	platformRows: PlatformRollup[];
	totals: { published: number; drafts: number; failed: number };
	taskDurations: Array<{ label: string; minutes: number }>;
	averageDurationMinutes: number;
	platformAnalytics: PlatformAnalyticsRow[];
	accountAnalytics: AccountAnalyticsRow[];
}

export function DashboardInsights({
	platformRows,
	totals,
	taskDurations,
	averageDurationMinutes,
	platformAnalytics,
	accountAnalytics,
}: DashboardInsightsProps) {
	const [durationMetric, setDurationMetric] = useState<"avg" | "total">("avg");

	const platformData = platformRows
		.filter((row) => row.published + row.drafts > 0)
		.map((row) => ({
			name: getPlatformDisplayName(row.platform),
			value: row.published + row.drafts,
			color: PLATFORM_CHART_COLORS[row.platform],
		}));

	const compositionData = [
		{ key: "published", value: totals.published },
		{ key: "draft_created", value: totals.drafts },
		{ key: "failed", value: totals.failed },
	].filter((item) => item.value > 0);

	const totalSuccessful = totals.published + totals.drafts;
	const totalAll = totalSuccessful + totals.failed;
	const overallSuccessRate = totalAll > 0 ? Math.round((totalSuccessful / totalAll) * 100) : 0;

	const platformEfficiencyData = platformAnalytics
		.filter((row) => row.totalRuns > 0)
		.map((row) => ({
			platform: row.platform,
			name: row.label,
			durationValue: durationMetric === "avg" ? row.avgDurationSec : row.totalDurationMin,
			avgDurationSec: row.avgDurationSec,
			totalDurationSec: row.totalDurationSec,
			successRate: row.successRate,
			articleCount: row.articleCount,
			accountCount: row.accountCount,
			color: row.color,
		}));

	const accountOutputData = accountAnalytics.filter((row) => row.totalRuns > 0);

	if (
		platformData.length === 0
		&& compositionData.length === 0
		&& taskDurations.length === 0
		&& platformEfficiencyData.length === 0
		&& accountOutputData.length === 0
	) {
		return null;
	}

	return (
		<div className="space-y-4">
			<div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,0.9fr)_minmax(0,1.4fr)]">
				<Card className="border-design-border bg-white">
					<CardHeader className="space-y-1 pb-2">
						<CardTitle className="text-base">平台发布分布</CardTitle>
						<CardDescription>各平台成功发布次数占比（正式 + 草稿）。</CardDescription>
					</CardHeader>
					<CardContent>
						{platformData.length === 0 ? (
							<EmptyHint text="暂无成功发布记录" />
						) : (
							<div className="h-60">
								<ResponsiveContainer width="100%" height="100%">
									<PieChart>
										<Pie
											data={platformData}
											dataKey="value"
											nameKey="name"
											innerRadius="52%"
											outerRadius="80%"
											paddingAngle={2}
											stroke="none"
										>
											{platformData.map((entry) => (
												<Cell key={entry.name} fill={entry.color} />
											))}
										</Pie>
										<Tooltip
											contentStyle={tooltipStyle}
											formatter={(value, name) => {
												const num = Number(value ?? 0);
												const share = totalSuccessful > 0 ? Math.round((num / totalSuccessful) * 100) : 0;
												return [`${num} 次 (${share}%)`, String(name)];
											}}
										/>
										<Legend
											verticalAlign="bottom"
											iconType="circle"
											iconSize={8}
											formatter={(value: ReactNode) => <span style={{ color: "#6b6b6b", fontSize: 11 }}>{value}</span>}
										/>
									</PieChart>
								</ResponsiveContainer>
							</div>
						)}
					</CardContent>
				</Card>

				<Card className="border-design-border bg-white">
					<CardHeader className="space-y-1 pb-2">
						<CardTitle className="text-base">发布构成与成功率</CardTitle>
						<CardDescription>全部发布记录的结果占比（成功率 {overallSuccessRate}%）。</CardDescription>
					</CardHeader>
					<CardContent>
						{compositionData.length === 0 ? (
							<EmptyHint text="暂无发布记录" />
						) : (
							<div className="relative h-60">
								<ResponsiveContainer width="100%" height="100%">
									<PieChart>
										<Pie
											data={compositionData}
											dataKey="value"
											nameKey="key"
											innerRadius="58%"
											outerRadius="82%"
											paddingAngle={2}
											stroke="none"
										>
											{compositionData.map((entry) => (
												<Cell key={entry.key} fill={COMPOSITION_COLORS[entry.key]} />
											))}
										</Pie>
										<Tooltip
											contentStyle={tooltipStyle}
											formatter={(value, name) => [`${value} 次`, COMPOSITION_LABELS[String(name)] ?? String(name)]}
										/>
										<Legend
											verticalAlign="bottom"
											iconType="circle"
											iconSize={8}
											formatter={(value: ReactNode) => (
												<span style={{ color: "#6b6b6b", fontSize: 11 }}>
													{COMPOSITION_LABELS[String(value)] ?? value}
												</span>
											)}
										/>
									</PieChart>
								</ResponsiveContainer>
								<div className="pointer-events-none absolute inset-x-0 top-0 flex h-[184px] flex-col items-center justify-center">
									<p className="text-2xl font-semibold tabular-nums text-design-text">{totalSuccessful}</p>
									<p className="text-[11px] text-design-neutral">成功率 {overallSuccessRate}%</p>
								</div>
							</div>
						)}
					</CardContent>
				</Card>

				<Card className="border-design-border bg-white">
					<CardHeader className="space-y-1 pb-2">
						<CardTitle className="text-base">近 7 天任务耗时趋势</CardTitle>
						<CardDescription>
							最近 {taskDurations.length} 次发布任务耗时（分钟），平均 {averageDurationMinutes.toFixed(1)} 分钟。
						</CardDescription>
					</CardHeader>
					<CardContent>
						{taskDurations.length === 0 ? (
							<EmptyHint text="暂无最近 7 天发布任务记录" />
						) : (
							<div className="h-60">
								<ResponsiveContainer width="100%" height="100%">
									<LineChart data={taskDurations} margin={{ top: 8, right: 12, bottom: 0, left: -18 }}>
										<CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#f0f0f3" />
										<XAxis
											dataKey="label"
											tick={{ fontSize: 10, fill: "#9c9c9c" }}
											interval="preserveStartEnd"
											tickLine={false}
											axisLine={{ stroke: "#e8e8ec" }}
										/>
										<YAxis
											tick={{ fontSize: 10, fill: "#9c9c9c" }}
											tickLine={false}
											axisLine={false}
											width={40}
										/>
										<Tooltip contentStyle={tooltipStyle} formatter={(value) => [`${value} 分钟`, "任务耗时"]} />
										<ReferenceLine
											y={averageDurationMinutes}
											stroke="#9c9c9c"
											strokeDasharray="4 4"
											label={{ value: "平均", position: "insideTopRight", fontSize: 10, fill: "#9c9c9c" }}
										/>
										<Line
											type="monotone"
											dataKey="minutes"
											stroke="#6366f1"
											strokeWidth={2}
											dot={{ r: 2.5, fill: "#6366f1" }}
											activeDot={{ r: 4 }}
										/>
									</LineChart>
								</ResponsiveContainer>
							</div>
						)}
					</CardContent>
				</Card>
			</div>

			<div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
				<Card className="border-design-border bg-white">
					<CardHeader className="pb-2">
						<div className="flex flex-wrap items-start justify-between gap-2">
							<div className="space-y-1">
								<CardTitle className="text-base">各平台耗时与成功率分析</CardTitle>
								<CardDescription>
									{durationMetric === "avg"
										? "柱状表示单次平均耗时（秒），折线表示平台成功率（%）。"
										: "柱状表示累计总耗时（分钟），折线表示平台成功率（%）。"}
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
						{platformEfficiencyData.length === 0 ? (
							<EmptyHint text="暂无平台耗时与成功率数据" heightClass="h-72" />
						) : (
							<div className="h-72">
								<ResponsiveContainer width="100%" height="100%">
									<ComposedChart data={platformEfficiencyData} margin={{ top: 10, right: 8, bottom: 4, left: -12 }}>
										<CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#f0f0f3" />
										<XAxis
											dataKey="name"
											tick={{ fontSize: 11, fill: "#6b6b6b" }}
											tickLine={false}
											axisLine={{ stroke: "#e8e8ec" }}
										/>
										<YAxis
											yAxisId="left"
											tick={{ fontSize: 10, fill: "#9c9c9c" }}
											tickLine={false}
											axisLine={false}
											width={48}
											tickFormatter={(val) => (durationMetric === "avg" ? `${val}s` : `${val}m`)}
										/>
										<YAxis
											yAxisId="right"
											orientation="right"
											domain={[0, 100]}
											tick={{ fontSize: 10, fill: "#9c9c9c" }}
											tickLine={false}
											axisLine={false}
											width={40}
											tickFormatter={(val) => `${val}%`}
										/>
										<Tooltip
											contentStyle={tooltipStyle}
											labelFormatter={(label, payload) => {
												const row = payload?.[0]?.payload as { articleCount?: number; accountCount?: number } | undefined;
												return `${String(label)} · ${row?.articleCount ?? 0} 篇文章 · ${row?.accountCount ?? 0} 个账号`;
											}}
											formatter={(value, name, item) => {
												const row = item?.payload as { avgDurationSec?: number; totalDurationSec?: number } | undefined;
												if (String(name) === "成功率") return [`${value}%`, "成功率"];
												return [
													`均耗 ${formatDurationCompact(row?.avgDurationSec ?? 0)} / 总耗 ${formatDurationCompact(row?.totalDurationSec ?? 0)}`,
													durationMetric === "avg" ? "平均耗时" : "总耗时",
												];
											}}
										/>
										<Legend
											verticalAlign="bottom"
											iconType="circle"
											iconSize={8}
											formatter={(value) => <span style={{ color: "#6b6b6b", fontSize: 11 }}>{value}</span>}
										/>
										<Bar
											yAxisId="left"
											dataKey="durationValue"
											name={durationMetric === "avg" ? "平均耗时" : "总耗时"}
											radius={[4, 4, 0, 0]}
											maxBarSize={28}
										>
											{platformEfficiencyData.map((entry) => (
												<Cell key={entry.platform} fill={entry.color} />
											))}
										</Bar>
										<Line
											yAxisId="right"
											type="monotone"
											dataKey="successRate"
											name="成功率"
											stroke="#10b981"
											strokeWidth={2}
											dot={{ r: 3, fill: "#10b981" }}
										/>
									</ComposedChart>
								</ResponsiveContainer>
							</div>
						)}
					</CardContent>
				</Card>

				<Card className="border-design-border bg-white">
					<CardHeader className="space-y-1 pb-2">
						<CardTitle className="text-base">账号产出与稳定性对比</CardTitle>
						<CardDescription>各绑定账号的正式发布、草稿与失败分布，悬停查看文章数与耗时。</CardDescription>
					</CardHeader>
					<CardContent>
						{accountOutputData.length === 0 ? (
							<EmptyHint text="暂无账号分发统计" heightClass="h-72" />
						) : (
							<div className="h-72">
								<ResponsiveContainer width="100%" height="100%">
									<BarChart
										data={accountOutputData}
										layout="vertical"
										margin={{ top: 4, right: 16, bottom: 4, left: 4 }}
									>
										<CartesianGrid strokeDasharray="3 3" horizontal={false} stroke="#f0f0f3" />
										<XAxis
											type="number"
											tick={{ fontSize: 10, fill: "#9c9c9c" }}
											tickLine={false}
											axisLine={{ stroke: "#e8e8ec" }}
										/>
										<YAxis
											type="category"
											dataKey="shortLabel"
											width={110}
											tick={{ fontSize: 11, fill: "#6b6b6b" }}
											tickLine={false}
											axisLine={false}
										/>
										<Tooltip
											contentStyle={tooltipStyle}
											labelFormatter={(label, payload) => {
												const row = payload?.[0]?.payload as AccountAnalyticsRow | undefined;
												if (!row) return String(label);
												return `${row.platformLabel} · ${row.accountName}（${row.articleCount} 篇 · ${row.successRate}% · 均耗 ${formatDurationCompact(row.avgDurationSec)}）`;
											}}
										/>
										<Legend
											verticalAlign="bottom"
											iconType="circle"
											iconSize={8}
											formatter={(value) => <span style={{ color: "#6b6b6b", fontSize: 11 }}>{value}</span>}
										/>
										<Bar dataKey="published" name="正式发布" stackId="acc" fill="#10b981" barSize={16} />
										<Bar dataKey="drafts" name="草稿" stackId="acc" fill="#f59e0b" barSize={16} />
										<Bar dataKey="failed" name="失败" stackId="acc" fill="#ef4444" radius={[0, 4, 4, 0]} barSize={16} />
									</BarChart>
								</ResponsiveContainer>
							</div>
						)}
					</CardContent>
				</Card>
			</div>
		</div>
	);
}

function EmptyHint({ text, heightClass = "h-60" }: { text: string; heightClass?: string }) {
	return (
		<div className={`flex ${heightClass} items-center justify-center rounded-xl border border-dashed border-design-border bg-design-background text-[12px] text-design-neutral`}>
			{text}
		</div>
	);
}
