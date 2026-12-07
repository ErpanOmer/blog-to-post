import { useMemo, useState, type ReactNode } from "react";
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
import { Activity, CheckCircle2, Send, Users } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { PlatformAccount, PlatformType } from "@/react-app/api";
import {
	buildAccountHealthBreakdown,
	formatDurationCompact,
	type AccountAnalyticsRow,
} from "@/react-app/utils/publish-analytics";

interface AccountsInsightsChartsProps {
	accounts: PlatformAccount[];
	accountAnalytics: AccountAnalyticsRow[];
	activeFilter: PlatformType | "all";
	showKpis?: boolean;
}

const tooltipStyle = {
	borderRadius: 8,
	border: "1px solid #e8e8ec",
	fontSize: 12,
	boxShadow: "0 4px 16px rgba(0,0,0,0.08)",
	backgroundColor: "#ffffff",
} as const;

export function AccountsInsightsCharts({
	accounts,
	accountAnalytics,
	activeFilter,
	showKpis = true,
}: AccountsInsightsChartsProps) {
	const [metricMode, setMetricMode] = useState<"rate" | "avg" | "total">("rate");

	const scopedAccounts = useMemo(
		() => (activeFilter === "all" ? accounts : accounts.filter((item) => item.platform === activeFilter)),
		[accounts, activeFilter],
	);

	const scopedAnalytics = useMemo(
		() => (activeFilter === "all" ? accountAnalytics : accountAnalytics.filter((item) => item.platform === activeFilter)),
		[accountAnalytics, activeFilter],
	);

	const healthBreakdown = useMemo(
		() => buildAccountHealthBreakdown(scopedAccounts),
		[scopedAccounts],
	);

	const nonZeroHealth = useMemo(
		() => healthBreakdown.filter((item) => item.count > 0),
		[healthBreakdown],
	);

	const kpi = useMemo(() => {
		const totalAccounts = scopedAccounts.length;
		const activeAccounts = scopedAccounts.filter((item) => item.isActive).length;
		const readyAccounts = scopedAccounts.filter((item) => item.isActive && item.isVerified).length;
		const platformsCovered = new Set(scopedAccounts.map((item) => item.platform)).size;

		let published = 0;
		let drafts = 0;
		let failed = 0;
		let totalDurationSec = 0;
		let timedRuns = 0;

		for (const row of scopedAnalytics) {
			published += row.published;
			drafts += row.drafts;
			failed += row.failed;
			totalDurationSec += row.totalDurationSec;
			timedRuns += row.timedRuns;
		}

		const totalRuns = published + drafts + failed;
		const totalSuccess = published + drafts;
		const successRate = totalRuns > 0 ? Math.round((totalSuccess / totalRuns) * 100) : 0;
		const avgDurationSec = timedRuns > 0 ? Math.round(totalDurationSec / timedRuns) : 0;

		return {
			totalAccounts,
			activeAccounts,
			disabledAccounts: totalAccounts - activeAccounts,
			readyAccounts,
			platformsCovered,
			published,
			drafts,
			totalSuccess,
			totalRuns,
			successRate,
			avgDurationSec,
		};
	}, [scopedAccounts, scopedAnalytics]);

	const performanceData = useMemo(() => {
		return scopedAnalytics
			.filter((row) => (metricMode === "rate" ? row.totalRuns > 0 : row.timedRuns > 0))
			.map((row) => ({
				id: row.accountId,
				name: row.shortLabel,
				fullName: `${row.platformLabel} · ${row.accountName}`,
				value:
					metricMode === "rate"
						? row.successRate
						: metricMode === "avg"
							? row.avgDurationSec
							: row.totalDurationMin,
				successRate: row.successRate,
				avgDurationSec: row.avgDurationSec,
				totalDurationSec: row.totalDurationSec,
				articleCount: row.articleCount,
				totalRuns: row.totalRuns,
				color:
					metricMode === "rate"
						? row.successRate >= 85
							? "#10b981"
							: row.successRate >= 60
								? "#f59e0b"
								: "#ef4444"
						: row.color,
			}))
			.sort((a, b) => b.value - a.value);
	}, [metricMode, scopedAnalytics]);

	if (scopedAccounts.length === 0) return null;

	const outputChartHeight = Math.max(280, scopedAnalytics.length * 34 + 52);
	const performanceChartHeight = Math.max(240, performanceData.length * 32 + 44);

	return (
		<div className="space-y-4">
			{showKpis ? (
				<div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
					<Card className="border-design-border bg-white">
						<CardContent className="p-4">
							<div className="flex items-center justify-between text-[12px] text-design-neutral">
								<span>账号总数</span>
								<Users className="h-4 w-4 text-design-neutral" />
							</div>
							<p className="mt-1.5 text-2xl font-semibold tabular-nums text-design-text">
								{kpi.totalAccounts}
							</p>
							<p className="mt-1 truncate text-[12px] text-design-textSecondary">
								启用 {kpi.activeAccounts} · 停用 {kpi.disabledAccounts} · {kpi.platformsCovered} 个平台
							</p>
						</CardContent>
					</Card>

					<Card className="border-design-border bg-white">
						<CardContent className="p-4">
							<div className="flex items-center justify-between text-[12px] text-design-neutral">
								<span>认证可用率</span>
								<CheckCircle2 className="h-4 w-4 text-emerald-600" />
							</div>
							<p className="mt-1.5 text-2xl font-semibold tabular-nums text-design-text">
								{kpi.readyAccounts}/{kpi.totalAccounts}
							</p>
							<p className="mt-1 truncate text-[12px] text-design-textSecondary">
								超期 {healthBreakdown.find((b) => b.key === "stale")?.count ?? 0} · 未验证 {healthBreakdown.find((b) => b.key === "unverified")?.count ?? 0}
							</p>
						</CardContent>
					</Card>

					<Card className="border-design-border bg-white">
						<CardContent className="p-4">
							<div className="flex items-center justify-between text-[12px] text-design-neutral">
								<span>账号累计成功</span>
								<Send className="h-4 w-4 text-design-neutral" />
							</div>
							<p className="mt-1.5 text-2xl font-semibold tabular-nums text-design-text">
								{kpi.totalSuccess}
							</p>
							<p className="mt-1 truncate text-[12px] text-design-textSecondary">
								正式 {kpi.published} · 草稿 {kpi.drafts}
							</p>
						</CardContent>
					</Card>

					<Card className="border-design-border bg-white">
						<CardContent className="p-4">
							<div className="flex items-center justify-between text-[12px] text-design-neutral">
								<span>综合成功率 / 均耗</span>
								<Activity className="h-4 w-4 text-design-neutral" />
							</div>
							<p className="mt-1.5 text-2xl font-semibold tabular-nums text-design-text">
								{kpi.totalRuns > 0 ? `${kpi.successRate}%` : "-"}
							</p>
							<p className="mt-1 truncate text-[12px] text-design-textSecondary">
								单次均耗 {formatDurationCompact(kpi.avgDurationSec)} · 总尝试 {kpi.totalRuns} 次
							</p>
						</CardContent>
					</Card>
				</div>
			) : null}

			<div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,340px)_minmax(0,1fr)]">
				<Card className="border-design-border bg-white">
					<CardHeader className="space-y-1 pb-2">
						<CardTitle className="text-base">账号健康分布</CardTitle>
						<CardDescription>按启用状态、认证结果与有效期分类。</CardDescription>
					</CardHeader>
					<CardContent>
						<div className="relative h-[280px] w-full min-w-0">
							<ResponsiveContainer width="100%" height={280} minWidth={0}>
								<PieChart>
									<Pie
										data={nonZeroHealth}
										dataKey="count"
										nameKey="label"
										cx="50%"
										cy="45%"
										innerRadius={62}
										outerRadius={92}
										paddingAngle={2}
										stroke="none"
										isAnimationActive={false}
									>
										{nonZeroHealth.map((entry) => (
											<Cell key={entry.key} fill={entry.color} />
										))}
									</Pie>
									<Tooltip
										contentStyle={tooltipStyle}
										formatter={(value, name) => [`${value} 个账号`, String(name)]}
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
							<div className="pointer-events-none absolute inset-x-0 top-0 flex h-[220px] flex-col items-center justify-center">
								<p className="text-2xl font-semibold tabular-nums text-design-text">
									{kpi.readyAccounts}/{kpi.totalAccounts}
								</p>
								<p className="text-[11px] text-design-neutral">认证可用</p>
							</div>
						</div>
					</CardContent>
				</Card>

				<Card className="border-design-border bg-white">
					<CardHeader className="space-y-1 pb-2">
						<CardTitle className="text-base">各账号发布产出对比</CardTitle>
						<CardDescription>对比每个账号的正式发布、草稿与失败次数，悬停查看完整账号名与覆盖篇数。</CardDescription>
					</CardHeader>
					<CardContent>
						{scopedAnalytics.every((item) => item.totalRuns === 0) ? (
							<div className="flex h-[280px] items-center justify-center rounded-xl border border-dashed border-design-border bg-design-background text-[12px] text-design-neutral">
								暂无账号分发记录
							</div>
						) : (
							<div className="w-full min-w-0" style={{ height: outputChartHeight }}>
								<ResponsiveContainer width="100%" height={outputChartHeight} minWidth={0}>
									<BarChart
										data={scopedAnalytics}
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
											dataKey="shortLabel"
											width={148}
											tick={{ fontSize: 11, fill: "#52525b" }}
											tickLine={false}
											axisLine={false}
										/>
										<Tooltip
											contentStyle={tooltipStyle}
											labelFormatter={(label, payload) => {
												const row = payload?.[0]?.payload as AccountAnalyticsRow | undefined;
												return row
													? `${row.platformLabel} · ${row.accountName}（覆盖 ${row.articleCount} 篇 · ${row.successRate}%）`
													: String(label);
											}}
										/>
										<Legend
											verticalAlign="bottom"
											iconType="circle"
											iconSize={8}
											formatter={(value) => <span style={{ color: "#6b6b6b", fontSize: 11 }}>{value}</span>}
										/>
										<Bar dataKey="published" name="正式发布" stackId="acc" fill="#10b981" barSize={18} isAnimationActive={false} />
										<Bar dataKey="drafts" name="草稿" stackId="acc" fill="#f59e0b" barSize={18} isAnimationActive={false} />
										<Bar dataKey="failed" name="失败" stackId="acc" fill="#ef4444" radius={[0, 4, 4, 0]} barSize={18} isAnimationActive={false} />
									</BarChart>
								</ResponsiveContainer>
							</div>
						)}
					</CardContent>
				</Card>
			</div>

			<Card className="border-design-border bg-white">
				<CardHeader className="pb-2">
					<div className="flex flex-wrap items-start justify-between gap-2">
						<div className="space-y-1">
							<CardTitle className="text-base">账号稳定性与耗时排行</CardTitle>
							<CardDescription>
								{metricMode === "rate"
									? "按账号投递成功率排序，绿色 ≥85%、黄色 60%-84%、红色 <60%。"
									: metricMode === "avg"
										? "按单次分发平均耗时（秒）排序，定位较慢渠道。"
										: "按累计总耗时（分钟）排序，衡量各账号时间投入。"}
							</CardDescription>
						</div>
						<div className="inline-flex rounded-md border border-design-border bg-design-background p-0.5 text-[11px]">
							<button
								type="button"
								onClick={() => setMetricMode("rate")}
								className={`rounded px-2.5 py-1 font-medium transition-colors ${
									metricMode === "rate"
										? "bg-brand-500 text-white"
										: "text-design-textSecondary hover:text-design-text"
								}`}
							>
								成功率
							</button>
							<button
								type="button"
								onClick={() => setMetricMode("avg")}
								className={`rounded px-2.5 py-1 font-medium transition-colors ${
									metricMode === "avg"
										? "bg-brand-500 text-white"
										: "text-design-textSecondary hover:text-design-text"
								}`}
							>
								平均耗时
							</button>
							<button
								type="button"
								onClick={() => setMetricMode("total")}
								className={`rounded px-2.5 py-1 font-medium transition-colors ${
									metricMode === "total"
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
					{performanceData.length === 0 ? (
						<div className="flex h-60 items-center justify-center rounded-xl border border-dashed border-design-border bg-design-background text-[12px] text-design-neutral">
							暂无可对比的账号指标
						</div>
					) : (
						<div className="w-full min-w-0" style={{ height: performanceChartHeight }}>
							<ResponsiveContainer width="100%" height={performanceChartHeight} minWidth={0}>
								<BarChart
									data={performanceData}
									layout="vertical"
									margin={{ top: 6, right: 24, bottom: 4, left: 8 }}
								>
									<CartesianGrid strokeDasharray="3 3" horizontal={false} stroke="#f0f0f3" />
									<XAxis
										type="number"
										domain={metricMode === "rate" ? [0, 100] : [0, "auto"]}
										tick={{ fontSize: 11, fill: "#9c9c9c" }}
										tickLine={false}
										axisLine={{ stroke: "#e8e8ec" }}
										tickFormatter={(val) =>
											metricMode === "rate" ? `${val}%` : metricMode === "avg" ? `${val}s` : `${val}m`
										}
									/>
									<YAxis
										type="category"
										dataKey="name"
										width={148}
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
										formatter={(_value, _name, item) => {
											const row = item?.payload as {
												successRate?: number;
												avgDurationSec?: number;
												totalDurationSec?: number;
												articleCount?: number;
											} | undefined;
											if (metricMode === "rate") {
												return [
													`${row?.successRate ?? 0}% · 均耗 ${formatDurationCompact(row?.avgDurationSec ?? 0)} · ${row?.articleCount ?? 0} 篇`,
													"成功率",
												];
											}
											return [
												`均耗 ${formatDurationCompact(row?.avgDurationSec ?? 0)} · 总耗 ${formatDurationCompact(row?.totalDurationSec ?? 0)} · 成功率 ${row?.successRate ?? 0}%`,
												metricMode === "avg" ? "平均耗时" : "累计总耗时",
											];
										}}
									/>
									<Bar dataKey="value" radius={[0, 4, 4, 0]} barSize={18} isAnimationActive={false}>
										{performanceData.map((entry) => (
											<Cell key={entry.id} fill={entry.color} />
										))}
									</Bar>
								</BarChart>
							</ResponsiveContainer>
						</div>
					)}
				</CardContent>
			</Card>
		</div>
	);
}
