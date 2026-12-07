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
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@/components/ui/card";
import type {
	BackupOverview,
	BackupScopeKey,
	BackupScopes,
	BackupVersion,
} from "@/react-app/api";

const CATEGORY_COLORS: Record<BackupScopeKey, string> = {
	articles: "#6366f1",
	accounts: "#10b981",
	publications: "#0ea5e9",
	ai_and_settings: "#8b5cf6",
	task_logs: "#f59e0b",
	caches: "#14b8a6",
};

const EXCLUDED_COLOR = "#d4d4d8";

const tooltipStyle = {
	borderRadius: 8,
	border: "1px solid #e8e8ec",
	fontSize: 12,
	boxShadow: "0 4px 16px rgba(0,0,0,0.08)",
	backgroundColor: "#ffffff",
} as const;

function formatBytes(bytes?: number | null): string {
	if (bytes == null || !Number.isFinite(bytes)) return "未知";
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatShortDateTime(timestamp: number): string {
	return new Intl.DateTimeFormat("zh-CN", {
		timeZone: "Asia/Shanghai",
		month: "2-digit",
		day: "2-digit",
		hour: "2-digit",
		minute: "2-digit",
		hour12: false,
	}).format(timestamp);
}

const kindShortLabels: Record<BackupVersion["kind"], string> = {
	realtime: "实时",
	daily: "每日",
	manual: "手动",
};

export interface BackupInsightsChartsProps {
	overview: BackupOverview;
	draftScopes: BackupScopes;
	versions: BackupVersion[];
	cloudBytes: number | null;
}

export function BackupInsightsCharts({
	overview,
	draftScopes,
	versions,
	cloudBytes,
}: BackupInsightsChartsProps) {
	const [metricMode, setMetricMode] = useState<"bytes" | "records">("bytes");

	const categoryChartData = useMemo(
		() =>
			overview.categories.map((cat) => {
				const backupSupported = cat.backupSupported !== false && cat.key !== "task_logs";
				const enabled = backupSupported && Boolean(draftScopes[cat.key]);
				return {
					key: cat.key,
					name: cat.label,
					bytes: cat.bytes,
					kb: Number((cat.bytes / 1024).toFixed(1)),
					records: cat.records,
					enabled,
					backupSupported,
					color: enabled ? CATEGORY_COLORS[cat.key] : EXCLUDED_COLOR,
				};
			}),
		[overview.categories, draftScopes],
	);

	const pieData = useMemo(
		() => categoryChartData.filter((item) => item.bytes > 0),
		[categoryChartData],
	);

	const selectedBytes = useMemo(
		() => categoryChartData.filter((item) => item.enabled).reduce((sum, item) => sum + item.bytes, 0),
		[categoryChartData],
	);

	const totalCategoryBytes = useMemo(
		() => categoryChartData.reduce((sum, item) => sum + item.bytes, 0),
		[categoryChartData],
	);

	const selectedPercent = totalCategoryBytes > 0
		? Math.round((selectedBytes / totalCategoryBytes) * 100)
		: 0;

	const versionChartData = useMemo(() => {
		return [...versions]
			.slice(0, 12)
			.reverse()
			.map((version) => {
				const bytes = version.sqliteBytes ?? version.summary?.sqliteBytes ?? (version.parts ? Math.max(0, version.parts - 1) * 192 * 1024 : 0);
				return {
					id: version.id,
					label: formatShortDateTime(version.createdAt),
					kind: kindShortLabels[version.kind] ?? version.kind,
					mb: Number((bytes / (1024 * 1024)).toFixed(2)),
					bytes,
					articles: version.summary?.counts.articles ?? null,
					accounts: version.summary?.counts.accounts ?? null,
					isDaily: version.kind === "daily",
				};
			});
	}, [versions]);

	const quotaBytes = overview.cloudQuotaBytes || 500_000_000;
	const quotaPercent = cloudBytes != null ? Math.min(100, (cloudBytes / quotaBytes) * 100) : 0;
	const quotaBarColor =
		quotaPercent >= 80
			? "bg-red-500"
			: quotaPercent >= 60
				? "bg-amber-500"
				: "bg-emerald-500";

	return (
		<div className="space-y-4">
			<div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,360px)_minmax(0,1fr)]">
				<Card className="border-design-border bg-white">
					<CardHeader className="space-y-1 pb-2">
						<CardTitle className="text-base">备份数据体积占比</CardTitle>
						<CardDescription>灰色区域表示未纳入或已排除、不上传云端的数据。</CardDescription>
					</CardHeader>
					<CardContent>
						{pieData.length === 0 ? (
							<EmptyHint text="暂无本地数据统计" />
						) : (
							<div className="relative h-[270px] w-full min-w-0">
								<ResponsiveContainer width="100%" height={270} minWidth={0}>
									<PieChart>
										<Pie
											data={pieData}
											dataKey="bytes"
											nameKey="name"
											cx="50%"
											cy="44%"
											innerRadius={58}
											outerRadius={86}
											paddingAngle={2}
											stroke="none"
											isAnimationActive={false}
										>
											{pieData.map((entry) => (
												<Cell key={entry.key} fill={entry.color} />
											))}
										</Pie>
										<Tooltip
											contentStyle={tooltipStyle}
											formatter={(value, _name, item) => {
												const payload = item?.payload as { records?: number; enabled?: boolean; backupSupported?: boolean } | undefined;
												const statusText = payload?.backupSupported === false
													? "不纳入备份"
													: payload?.enabled
														? "纳入备份"
														: "已排除";
												return [
													`${formatBytes(Number(value ?? 0))}（${payload?.records ?? 0} 条 · ${statusText}）`,
													String(item?.name ?? ""),
												];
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
								<div className="pointer-events-none absolute inset-x-0 top-0 flex h-[206px] flex-col items-center justify-center">
									<p className="text-lg font-semibold tabular-nums text-design-text">
										{formatBytes(selectedBytes)}
									</p>
									<p className="text-[11px] text-design-neutral">
										占本地 {selectedPercent}%
									</p>
								</div>
							</div>
						)}
					</CardContent>
				</Card>

				<Card className="border-design-border bg-white">
					<CardHeader className="pb-2">
						<div className="flex flex-wrap items-start justify-between gap-2">
							<div className="space-y-1">
								<CardTitle className="text-base">各模块数据规模对比</CardTitle>
								<CardDescription>直观查看哪些模块占用空间最多，方便按需裁剪。</CardDescription>
							</div>
							<div className="inline-flex rounded-md border border-design-border bg-design-background p-0.5 text-xs">
								<button
									type="button"
									onClick={() => setMetricMode("bytes")}
									className={`rounded px-2.5 py-1 font-medium transition-colors ${
										metricMode === "bytes"
											? "bg-brand-500 text-white"
											: "text-design-textSecondary hover:text-design-text"
									}`}
								>
									按体积
								</button>
								<button
									type="button"
									onClick={() => setMetricMode("records")}
									className={`rounded px-2.5 py-1 font-medium transition-colors ${
										metricMode === "records"
											? "bg-brand-500 text-white"
											: "text-design-textSecondary hover:text-design-text"
									}`}
								>
									按条数
								</button>
							</div>
						</div>
					</CardHeader>
					<CardContent>
						<div className="h-[270px] w-full min-w-0">
							<ResponsiveContainer width="100%" height={270} minWidth={0}>
								<BarChart
									data={categoryChartData}
									layout="vertical"
									margin={{ top: 6, right: 20, bottom: 4, left: 8 }}
								>
									<CartesianGrid strokeDasharray="3 3" horizontal={false} stroke="#f0f0f3" />
									<XAxis
										type="number"
										tick={{ fontSize: 11, fill: "#9c9c9c" }}
										tickLine={false}
										axisLine={{ stroke: "#e8e8ec" }}
										tickFormatter={(val) => (metricMode === "bytes" ? `${val} KB` : String(val))}
									/>
									<YAxis
										type="category"
										dataKey="name"
										width={128}
										tick={{ fontSize: 11, fill: "#52525b" }}
										tickLine={false}
										axisLine={false}
									/>
									<Tooltip
										contentStyle={tooltipStyle}
										formatter={(_value, _name, item) => {
											const payload = item?.payload as { bytes?: number; records?: number; enabled?: boolean; backupSupported?: boolean } | undefined;
											const tag = payload?.backupSupported === false
												? "不纳入备份"
												: payload?.enabled
													? "纳入备份"
													: "已排除";
											return [
												metricMode === "bytes"
													? `${formatBytes(payload?.bytes ?? 0)}（${payload?.records ?? 0} 条 · ${tag}）`
													: `${payload?.records ?? 0} 条（${formatBytes(payload?.bytes ?? 0)} · ${tag}）`,
												metricMode === "bytes" ? "数据体积" : "记录数",
											];
										}}
									/>
									<Bar
										dataKey={metricMode === "bytes" ? "kb" : "records"}
										radius={[0, 4, 4, 0]}
										barSize={18}
										isAnimationActive={false}
									>
										{categoryChartData.map((entry) => (
											<Cell key={entry.key} fill={entry.color} />
										))}
									</Bar>
								</BarChart>
							</ResponsiveContainer>
						</div>
					</CardContent>
				</Card>
			</div>

			<Card className="border-design-border bg-white">
				<CardHeader className="space-y-1 pb-2">
					<CardTitle className="text-base">云端配额与版本体积</CardTitle>
					<CardDescription>Cloudflare D1 500 MB 免费额度与最近 7 天备份快照体积趋势。</CardDescription>
				</CardHeader>
				<CardContent className="space-y-3">
					<div className="rounded-lg border border-design-border bg-design-background p-3">
						<div className="flex items-center justify-between gap-2 text-xs">
							<span className="font-medium text-design-text">云端 D1 空间占用</span>
							<span className="font-mono tabular-nums text-design-textSecondary">
								{cloudBytes == null ? "尚未同步" : `${(cloudBytes / 1_000_000).toFixed(2)} MB / 500 MB (${quotaPercent.toFixed(1)}%)`}
							</span>
						</div>
						<div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-slate-200/80">
							<div
								className={`h-full rounded-full transition-all duration-300 ${quotaBarColor}`}
								style={{ width: `${cloudBytes == null ? 0 : Math.max(quotaPercent, cloudBytes > 0 ? 1.5 : 0)}%` }}
							/>
						</div>
					</div>
					{versionChartData.length === 0 ? (
						<EmptyHint text="暂无云端备份版本记录" heightClass="h-48" />
					) : (
						<div className="h-48 w-full min-w-0">
							<ResponsiveContainer width="100%" height={192} minWidth={0}>
								<BarChart data={versionChartData} margin={{ top: 8, right: 12, bottom: 0, left: -12 }}>
									<CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#f0f0f3" />
									<XAxis
										dataKey="label"
										tick={{ fontSize: 10, fill: "#9c9c9c" }}
										tickLine={false}
										axisLine={{ stroke: "#e8e8ec" }}
									/>
									<YAxis
										tick={{ fontSize: 10, fill: "#9c9c9c" }}
										tickLine={false}
										axisLine={false}
										width={44}
										tickFormatter={(val) => `${val}M`}
									/>
									<Tooltip
										contentStyle={tooltipStyle}
										formatter={(_value, _name, item) => {
											const payload = item?.payload as { bytes?: number; kind?: string; articles?: number | null; accounts?: number | null } | undefined;
											const extra = payload?.articles != null ? ` · ${payload.articles} 篇文章 / ${payload.accounts ?? 0} 账号` : "";
											return [`${formatBytes(payload?.bytes ?? 0)}${extra}`, `${payload?.kind ?? ""}快照`];
										}}
									/>
									<Bar dataKey="mb" radius={[4, 4, 0, 0]} maxBarSize={32} isAnimationActive={false}>
										{versionChartData.map((entry) => (
											<Cell key={entry.id} fill={entry.isDaily ? "#10b981" : "#6366f1"} />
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

function EmptyHint({ text, heightClass = "h-64" }: { text: string; heightClass?: string }) {
	return (
		<div className={`flex ${heightClass} items-center justify-center rounded-xl border border-dashed border-design-border bg-design-background text-xs text-design-neutral`}>
			{text}
		</div>
	);
}
