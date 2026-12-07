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
import { BookOpen, CheckCircle2, FileText, Layers, Loader2 } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { Article } from "@/react-app/types";
import type { ArticlePublication } from "@/react-app/types/publications";
import {
	buildArticleAnalytics,
	formatWordCountCompact,
} from "@/react-app/utils/article-analytics";

interface ArticlesInsightsChartsProps {
	articles: Article[];
	publications: ArticlePublication[];
	isLoading?: boolean;
	showKpis?: boolean;
}

const tooltipStyle = {
	borderRadius: 8,
	border: "1px solid #e8e8ec",
	fontSize: 12,
	boxShadow: "0 4px 16px rgba(0,0,0,0.08)",
	backgroundColor: "#ffffff",
} as const;

export function ArticlesInsightsCharts({
	articles,
	publications,
	isLoading = false,
	showKpis = true,
}: ArticlesInsightsChartsProps) {
	const [rightView, setRightView] = useState<"trend" | "depth" | "tags">("trend");
	const [referenceNow] = useState(() => Date.now());

	const analytics = useMemo(
		() => buildArticleAnalytics(articles, publications, referenceNow),
		[articles, publications, referenceNow],
	);

	const nonZeroDepth = useMemo(
		() => analytics.distributionDepth.filter((item) => item.count > 0),
		[analytics.distributionDepth],
	);

	if (isLoading && articles.length === 0) {
		return (
			<Card className="border-design-border bg-white">
				<CardContent className="flex h-44 items-center justify-center text-[13px] text-design-neutral">
					<Loader2 className="mr-2 h-4 w-4 animate-spin" />
					正在加载文章统计图表...
				</CardContent>
			</Card>
		);
	}

	if (articles.length === 0) return null;

	const platformChartHeight = Math.max(270, analytics.platformCoverage.length * 32 + 44);
	const tagsChartHeight = Math.max(270, analytics.topTags.length * 30 + 40);

	return (
		<div className="space-y-4">
			{showKpis ? (
				<div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
					<Card className="border-design-border bg-white">
						<CardContent className="p-4">
							<div className="flex items-center justify-between text-[12px] text-design-neutral">
								<span>文章总数</span>
								<FileText className="h-4 w-4 text-design-neutral" />
							</div>
							<p className="mt-1.5 text-2xl font-semibold tabular-nums text-design-text">
								{analytics.totalArticles}
								<span className="ml-1 text-xs font-normal text-design-textSecondary">篇</span>
							</p>
							<p className="mt-1 truncate text-[12px] text-design-textSecondary">
								近 30 天新增 {analytics.recent30dArticles} 篇
							</p>
						</CardContent>
					</Card>

					<Card className="border-design-border bg-white">
						<CardContent className="p-4">
							<div className="flex items-center justify-between text-[12px] text-design-neutral">
								<span>已分发覆盖率</span>
								<CheckCircle2 className="h-4 w-4 text-emerald-600" />
							</div>
							<p className="mt-1.5 text-2xl font-semibold tabular-nums text-design-text">
								{analytics.coverageRate}%
							</p>
							<p className="mt-1 truncate text-[12px] text-design-textSecondary">
								已分发 {analytics.publishedArticles} 篇 · 未分发 {analytics.unpublishedArticles} 篇
							</p>
						</CardContent>
					</Card>

					<Card className="border-design-border bg-white">
						<CardContent className="p-4">
							<div className="flex items-center justify-between text-[12px] text-design-neutral">
								<span>篇均覆盖平台</span>
								<Layers className="h-4 w-4 text-design-neutral" />
							</div>
							<p className="mt-1.5 text-2xl font-semibold tabular-nums text-design-text">
								{analytics.avgPlatformsPerPublished}
								<span className="ml-1 text-xs font-normal text-design-textSecondary">个</span>
							</p>
							<p className="mt-1 truncate text-[12px] text-design-textSecondary">
								单篇最高覆盖 {analytics.maxPlatformsOnSingleArticle} 个平台
							</p>
						</CardContent>
					</Card>

					<Card className="border-design-border bg-white">
						<CardContent className="p-4">
							<div className="flex items-center justify-between text-[12px] text-design-neutral">
								<span>累计创作字数</span>
								<BookOpen className="h-4 w-4 text-design-neutral" />
							</div>
							<p className="mt-1.5 text-2xl font-semibold tabular-nums text-design-text">
								{formatWordCountCompact(analytics.totalWords)}
							</p>
							<p className="mt-1 truncate text-[12px] text-design-textSecondary">
								篇均 {formatWordCountCompact(analytics.avgWords)}
							</p>
						</CardContent>
					</Card>
				</div>
			) : null}

			<div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
				<Card className="border-design-border bg-white">
					<CardHeader className="space-y-1 pb-2">
						<CardTitle className="text-base">各平台文章覆盖数</CardTitle>
						<CardDescription>仅统计已正式发布的文章（公众号含草稿箱），排除失败记录。</CardDescription>
					</CardHeader>
					<CardContent>
						{analytics.platformCoverage.length === 0 ? (
							<div className="flex h-[270px] items-center justify-center rounded-xl border border-dashed border-design-border bg-design-background text-[12px] text-design-neutral">
								暂无已分发到平台的文章
							</div>
						) : (
							<div className="w-full min-w-0" style={{ height: platformChartHeight }}>
								<ResponsiveContainer width="100%" height={platformChartHeight} minWidth={0}>
									<BarChart
										data={analytics.platformCoverage}
										layout="vertical"
										margin={{ top: 6, right: 20, bottom: 4, left: 8 }}
									>
										<CartesianGrid strokeDasharray="3 3" horizontal={false} stroke="#f0f0f3" />
										<XAxis
											type="number"
											allowDecimals={false}
											tick={{ fontSize: 11, fill: "#9c9c9c" }}
											tickLine={false}
											axisLine={{ stroke: "#e8e8ec" }}
										/>
										<YAxis
											type="category"
											dataKey="label"
											width={96}
											tick={{ fontSize: 11, fill: "#52525b" }}
											tickLine={false}
											axisLine={false}
										/>
										<Tooltip
											contentStyle={tooltipStyle}
											formatter={(_val, _name, item) => {
												const row = item?.payload as { articleCount?: number; coverageRate?: number } | undefined;
												return [`${row?.articleCount ?? 0} 篇（占总文章 ${row?.coverageRate ?? 0}%）`, "已覆盖文章"];
											}}
										/>
										<Bar dataKey="articleCount" radius={[0, 4, 4, 0]} barSize={18} isAnimationActive={false}>
											{analytics.platformCoverage.map((entry) => (
												<Cell key={entry.platform} fill={entry.color} />
											))}
										</Bar>
									</BarChart>
								</ResponsiveContainer>
							</div>
						)}
					</CardContent>
				</Card>

				<Card className="border-design-border bg-white">
					<CardHeader className="pb-2">
						<div className="flex flex-wrap items-start justify-between gap-2">
							<div className="space-y-1">
								<CardTitle className="text-base">创作与内容维度分析</CardTitle>
								<CardDescription>
									{rightView === "trend"
										? "近期文章新增节奏与字数产出。"
										: rightView === "depth"
											? "按文章已覆盖的平台数量分层统计。"
											: "高频文章标签分布（Top 10）。"}
								</CardDescription>
							</div>
							<div className="inline-flex rounded-md border border-design-border bg-design-background p-0.5 text-[11px]">
								<button
									type="button"
									onClick={() => setRightView("trend")}
									className={`rounded px-2 py-1 font-medium transition-colors ${
										rightView === "trend"
											? "bg-brand-500 text-white"
											: "text-design-textSecondary hover:text-design-text"
									}`}
								>
									创作趋势
								</button>
								<button
									type="button"
									onClick={() => setRightView("depth")}
									className={`rounded px-2 py-1 font-medium transition-colors ${
										rightView === "depth"
											? "bg-brand-500 text-white"
											: "text-design-textSecondary hover:text-design-text"
									}`}
								>
									分发深度
								</button>
								<button
									type="button"
									onClick={() => setRightView("tags")}
									className={`rounded px-2 py-1 font-medium transition-colors ${
										rightView === "tags"
											? "bg-brand-500 text-white"
											: "text-design-textSecondary hover:text-design-text"
									}`}
								>
									热门标签
								</button>
							</div>
						</div>
					</CardHeader>
					<CardContent>
						{rightView === "trend" ? (
							analytics.creationTrend.length === 0 ? (
								<EmptyBox text="暂无文章创建时间数据" />
							) : (
								<div className="w-full min-w-0" style={{ height: platformChartHeight }}>
									<ResponsiveContainer width="100%" height={platformChartHeight} minWidth={0}>
										<BarChart data={analytics.creationTrend} margin={{ top: 10, right: 16, bottom: 4, left: -12 }}>
											<CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#f0f0f3" />
											<XAxis
												dataKey="label"
												tick={{ fontSize: 11, fill: "#9c9c9c" }}
												tickLine={false}
												axisLine={{ stroke: "#e8e8ec" }}
											/>
											<YAxis
												allowDecimals={false}
												tick={{ fontSize: 11, fill: "#9c9c9c" }}
												tickLine={false}
												axisLine={false}
												width={36}
											/>
											<Tooltip
												contentStyle={tooltipStyle}
												formatter={(_val, _name, item) => {
													const row = item?.payload as { count?: number; wordsK?: number } | undefined;
													return [`${row?.count ?? 0} 篇（约 ${row?.wordsK ?? 0} 千字）`, "新建文章"];
												}}
											/>
											<Bar dataKey="count" name="新建文章" fill="#6366f1" radius={[4, 4, 0, 0]} maxBarSize={36} isAnimationActive={false} />
										</BarChart>
									</ResponsiveContainer>
								</div>
							)
						) : rightView === "depth" ? (
							nonZeroDepth.length === 0 ? (
								<EmptyBox text="暂无分发深度数据" />
							) : (
								<div className="relative w-full min-w-0" style={{ height: platformChartHeight }}>
									<ResponsiveContainer width="100%" height={platformChartHeight} minWidth={0}>
										<PieChart>
											<Pie
												data={nonZeroDepth}
												dataKey="count"
												nameKey="label"
												cx="50%"
												cy="45%"
												innerRadius={64}
												outerRadius={94}
												paddingAngle={2}
												stroke="none"
												isAnimationActive={false}
											>
												{nonZeroDepth.map((entry) => (
													<Cell key={entry.key} fill={entry.color} />
												))}
											</Pie>
											<Tooltip
												contentStyle={tooltipStyle}
												formatter={(value, name) => [`${value} 篇文章`, String(name)]}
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
									<div
										className="pointer-events-none absolute inset-x-0 top-0 flex flex-col items-center justify-center"
										style={{ height: Math.round(platformChartHeight * 0.84) }}
									>
										<p className="text-2xl font-semibold tabular-nums text-design-text">
											{analytics.publishedArticles}
										</p>
										<p className="text-[11px] text-design-neutral">已分发文章</p>
									</div>
								</div>
							)
						) : analytics.topTags.length === 0 ? (
							<EmptyBox text="文章暂未设置标签" />
						) : (
							<div className="w-full min-w-0" style={{ height: tagsChartHeight }}>
								<ResponsiveContainer width="100%" height={tagsChartHeight} minWidth={0}>
									<BarChart
										data={analytics.topTags}
										layout="vertical"
										margin={{ top: 6, right: 20, bottom: 4, left: 8 }}
									>
										<CartesianGrid strokeDasharray="3 3" horizontal={false} stroke="#f0f0f3" />
										<XAxis
											type="number"
											allowDecimals={false}
											tick={{ fontSize: 11, fill: "#9c9c9c" }}
											tickLine={false}
											axisLine={{ stroke: "#e8e8ec" }}
										/>
										<YAxis
											type="category"
											dataKey="shortTag"
											width={118}
											tick={{ fontSize: 11, fill: "#52525b" }}
											tickLine={false}
											axisLine={false}
										/>
										<Tooltip
											contentStyle={tooltipStyle}
											labelFormatter={(label, payload) => {
												const row = payload?.[0]?.payload as { tag?: string } | undefined;
												return row?.tag || String(label);
											}}
											formatter={(value) => [`${value} 篇`, "文章数"]}
										/>
										<Bar dataKey="count" fill="#6366f1" radius={[0, 4, 4, 0]} barSize={16} isAnimationActive={false} />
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

function EmptyBox({ text }: { text: string }) {
	return (
		<div className="flex h-[270px] items-center justify-center rounded-xl border border-dashed border-design-border bg-design-background text-[12px] text-design-neutral">
			{text}
		</div>
	);
}
