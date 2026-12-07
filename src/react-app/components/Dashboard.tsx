import { useEffect, useMemo, useState } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  AlertCircle,
  ArrowRight,
  BarChart3,
  Clipboard,
  ExternalLink,
  FileText,
  Link2,
  RefreshCw,
  Send,
  Sparkles,
  TrendingUp,
  Users,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { getAccountStatistics, getPlatformAccounts, getPublications, getPublishTasks } from "@/react-app/api";
import type { Article, PlatformAccount, PlatformType } from "@/react-app/types";
import type { AccountStatistics, ArticlePublication, PublicationStatus, PublishTask } from "@/react-app/types/publications";
import { PlatformBadge, PlatformLogo } from "@/react-app/components/PlatformBrand";
import { DashboardInsights } from "@/react-app/components/DashboardInsights";
import { getPlatformBrand, getPlatformDisplayName } from "@/react-app/components/platform-brand-data";
import { buildAccountAnalytics, buildPlatformAnalytics } from "@/react-app/utils/publish-analytics";
import { PUBLISHABLE_PLATFORMS, isPublishablePlatform } from "@/shared/platform-settings";
import type { PublishablePlatformType } from "@/shared/types";

interface DashboardProps {
  articles: Article[];
  onNavigate?: (tab: string) => void;
}

type PlatformFilter = "all" | PublishablePlatformType;
type ActivityFilter = "all" | "published" | "draft_created" | "failed";
type TrendRange = 7 | 14 | 30;

export type PlatformRollup = {
  platform: PublishablePlatformType;
  published: number;
  drafts: number;
  failed: number;
  total: number;
  successRate: number;
  lastPublishedAt: number | null;
  accounts: number;
  verifiedAccounts: number;
};

type ActivityItem = {
  id: string;
  platform: PlatformType;
  status: PublicationStatus;
  articleTitle: string;
  time: number;
  publishedUrl?: string | null;
  errorMessage?: string | null;
};

const activityFilters: Array<{ value: ActivityFilter; label: string }> = [
  { value: "all", label: "全部" },
  { value: "published", label: "正式" },
  { value: "draft_created", label: "草稿" },
  { value: "failed", label: "失败" },
];

const trendRanges: Array<{ value: TrendRange; label: string }> = [
  { value: 7, label: "7 天" },
  { value: 14, label: "14 天" },
  { value: 30, label: "30 天" },
];

function getRelativeTime(timestamp?: number | null): string {
  if (!timestamp) return "暂无记录";
  const diff = Date.now() - timestamp;
  const minutes = Math.max(0, Math.floor(diff / 60000));
  const hours = Math.floor(diff / 3600000);
  const days = Math.floor(diff / 86400000);
  if (minutes < 1) return "刚刚";
  if (minutes < 60) return `${minutes} 分钟前`;
  if (hours < 24) return `${hours} 小时前`;
  if (days < 30) return `${days} 天前`;
  return new Date(timestamp).toLocaleDateString("zh-CN");
}

function formatDateKey(date: Date): string {
  const year = date.getFullYear();
  const month = `${date.getMonth() + 1}`.padStart(2, "0");
  const day = `${date.getDate()}`.padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function getStatusLabel(status: PublicationStatus | string): string {
  const labels: Record<string, string> = {
    pending: "等待中",
    draft_created: "草稿成功",
    publishing: "发布中",
    published: "正式发布",
    failed: "失败",
    cancelled: "已取消",
  };
  return labels[status] ?? status;
}

function getStatusTone(status: PublicationStatus | string): string {
  if (status === "published") return "border-emerald-200 bg-emerald-50 text-emerald-700";
  if (status === "draft_created") return "border-amber-200 bg-amber-50 text-amber-700";
  if (status === "failed") return "border-rose-200 bg-rose-50 text-rose-700";
  if (status === "publishing") return "border-blue-200 bg-blue-50 text-blue-700";
  return "border-design-border bg-design-background text-design-textSecondary";
}

function getArticleTitle(articleId: string, articles: Article[]): string {
  return articles.find((article) => article.id === articleId)?.title || articleId;
}

function getTaskDuration(task: PublishTask): number {
  const start = task.startedAt || task.createdAt;
  const end = task.completedAt || task.updatedAt || Date.now();
  return Math.max(0, end - start);
}

function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0s";
  if (ms < 1000) return `${ms}ms`;
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  if (minutes < 60) return rest ? `${minutes}m ${rest}s` : `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${minutes % 60}m`;
}

function getTrend(publications: ArticlePublication[], range: TrendRange, platform: PlatformFilter) {
  const days = Array.from({ length: range }, (_, index) => {
    const date = new Date();
    date.setDate(date.getDate() - (range - 1 - index));
    date.setHours(0, 0, 0, 0);
    return {
      key: formatDateKey(date),
      label: date.toLocaleDateString("zh-CN", { month: "2-digit", day: "2-digit" }),
      published: 0,
      drafts: 0,
      failed: 0,
    };
  });
  const indexByKey = new Map(days.map((day, index) => [day.key, index]));

  for (const publication of publications) {
    if (platform !== "all" && publication.platform !== platform) continue;
    const timestamp = publication.completedAt || publication.updatedAt || publication.createdAt;
    const date = new Date(timestamp);
    date.setHours(0, 0, 0, 0);
    const dayIndex = indexByKey.get(formatDateKey(date));
    if (dayIndex === undefined) continue;
    if (publication.status === "published") days[dayIndex].published += 1;
    if (publication.status === "draft_created") days[dayIndex].drafts += 1;
    if (publication.status === "failed") days[dayIndex].failed += 1;
  }

  const totals = days.reduce(
    (acc, day) => ({
      published: acc.published + day.published,
      drafts: acc.drafts + day.drafts,
      failed: acc.failed + day.failed,
    }),
    { published: 0, drafts: 0, failed: 0 },
  );
  const max = Math.max(1, ...days.map((day) => day.published + day.drafts + day.failed));
  return { days, max, totals };
}

function copyText(value?: string | null) {
  if (!value) return;
  void navigator.clipboard?.writeText(value).catch(() => undefined);
}

export function Dashboard({ articles, onNavigate }: DashboardProps) {
  const [accountStats, setAccountStats] = useState<AccountStatistics[]>([]);
  const [accounts, setAccounts] = useState<PlatformAccount[]>([]);
  const [publications, setPublications] = useState<ArticlePublication[]>([]);
  const [tasks, setTasks] = useState<PublishTask[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [trendRange, setTrendRange] = useState<TrendRange>(7);
  const [trendPlatform, setTrendPlatform] = useState<PlatformFilter>("all");
  const [linkPlatform, setLinkPlatform] = useState<PlatformFilter>("all");
  const [activityFilter, setActivityFilter] = useState<ActivityFilter>("all");

  useEffect(() => {
    void (async () => {
      setIsLoading(true);
      try {
        const [stats, platformAccounts, publicationHistory, recentTasks] = await Promise.all([
          getAccountStatistics(),
          getPlatformAccounts(),
          getPublications(),
          getPublishTasks(undefined, 80),
        ]);
        setAccountStats(stats);
        setAccounts(platformAccounts);
        setPublications(publicationHistory);
        setTasks(recentTasks);
      } catch (error) {
        console.error("加载 Dashboard 数据失败", error);
      } finally {
        setIsLoading(false);
      }
    })();
  }, []);

  const summary = useMemo(() => {
    const totalArticles = articles.length;
    const totalFormalPublished = publications.filter((item) => item.status === "published").length;
    const totalDraftPublished = publications.filter((item) => item.status === "draft_created").length;
    const totalFailed = publications.filter((item) => item.status === "failed").length;
    const activePlatforms = new Set(publications.map((item) => item.platform).filter(isPublishablePlatform)).size;

    const platformRows: PlatformRollup[] = PUBLISHABLE_PLATFORMS.map((platform) => {
      const platformPublications = publications.filter((item) => item.platform === platform);
      const published = platformPublications.filter((item) => item.status === "published").length;
      const drafts = platformPublications.filter((item) => item.status === "draft_created").length;
      const failed = platformPublications.filter((item) => item.status === "failed").length;
      const total = published + drafts + failed;
      const accountList = accounts.filter((account) => account.platform === platform);
      const lastStat = accountStats
        .filter((item) => item.platform === platform)
        .map((item) => item.lastPublishedAt || 0)
        .sort((a, b) => b - a)[0] || null;

      return {
        platform,
        published,
        drafts,
        failed,
        total,
        successRate: total > 0 ? Math.round(((published + drafts) / total) * 100) : 0,
        lastPublishedAt: lastStat,
        accounts: accountList.length,
        verifiedAccounts: accountList.filter((account) => account.isActive && account.isVerified).length,
      };
    }).sort((a, b) => b.total - a.total || b.successRate - a.successRate);

    const allActivity: ActivityItem[] = publications
      .map((publication) => ({
        id: publication.id,
        platform: publication.platform,
        status: publication.status,
        articleTitle: getArticleTitle(publication.articleId, articles),
        time: publication.completedAt || publication.updatedAt || publication.createdAt,
        publishedUrl: publication.publishedUrl,
        errorMessage: publication.errorMessage,
      }))
      .sort((a, b) => b.time - a.time);

    const recentActivity = allActivity
      .filter((activity) => activityFilter === "all" || activity.status === activityFilter)
      .slice(0, 10);

    const recentPublishedLinks = publications
      .filter((publication) => publication.status === "published" && Boolean(publication.publishedUrl?.trim()))
      .filter((publication) => linkPlatform === "all" || publication.platform === linkPlatform)
      .sort((a, b) => (b.completedAt || b.updatedAt) - (a.completedAt || a.updatedAt))
      .slice(0, 8)
      .map((publication) => ({
        ...publication,
        articleTitle: getArticleTitle(publication.articleId, articles),
      }));

    const averageTaskDuration = tasks.length > 0 ? Math.round(tasks.reduce((sum, task) => sum + getTaskDuration(task), 0) / tasks.length) : 0;
    const trend = getTrend(publications, trendRange, trendPlatform);

    const recentTaskDurations = [...tasks]
      .sort((a, b) => (b.completedAt || b.updatedAt) - (a.completedAt || a.updatedAt))
      .slice(0, 20)
      .reverse()
      .map((task) => ({
        label: formatDateKey(new Date(task.completedAt || task.updatedAt || task.createdAt)),
        minutes: Math.round((getTaskDuration(task) / 60000) * 10) / 10,
      }));

    const platformAnalytics = buildPlatformAnalytics(publications, accounts);
    const accountAnalytics = buildAccountAnalytics(accounts, publications, accountStats);

    return {
      totalArticles,
      totalFormalPublished,
      totalDraftPublished,
      totalSuccessful: totalFormalPublished + totalDraftPublished,
      totalFailed,
      activePlatforms,
      platformRows,
      platformAnalytics,
      accountAnalytics,
      recentActivity,
      recentPublishedLinks,
      trend,
      verifiedAccounts: accounts.filter((account) => account.isActive && account.isVerified).length,
      totalAccounts: accounts.length,
      averageTaskDuration,
      recentTaskDurations,
    };
  }, [accountStats, accounts, activityFilter, articles, linkPlatform, publications, tasks, trendPlatform, trendRange]);

  const statCards = [
    {
      label: "文章总数",
      value: summary.totalArticles,
      detail: "本地工作台已保存的文章",
      icon: FileText,
      color: "text-blue-600",
    },
    {
      label: "正式发布",
      value: summary.totalFormalPublished,
      detail: `草稿成功 ${summary.totalDraftPublished} · 总成功 ${summary.totalSuccessful}`,
      icon: Send,
      color: "text-emerald-600",
    },
    {
      label: "活跃平台",
      value: summary.activePlatforms,
      detail: `可用账号 ${summary.verifiedAccounts}/${summary.totalAccounts}`,
      icon: Users,
      color: "text-orange-600",
    },
    {
      label: "失败记录",
      value: summary.totalFailed,
      detail: `平均任务耗时 ${formatDuration(summary.averageTaskDuration)}`,
      icon: AlertCircle,
      color: "text-rose-600",
    },
  ];

  const platformFilterOptions: Array<{ value: PlatformFilter; label: string }> = [
    { value: "all", label: "全部平台" },
    ...PUBLISHABLE_PLATFORMS.map((platform) => ({ value: platform, label: getPlatformDisplayName(platform) })),
  ];

  return (
    <div className="space-y-4 page-enter">
      <section className="rounded-xl border border-design-border bg-white p-4 sm:p-5">
        <div className="flex flex-col gap-4 xl:flex-row xl:items-center xl:justify-between">
          <div className="min-w-0">
            <Badge variant="outline" className="mb-3 border-brand-200 bg-brand-50 text-brand-700">
              <Sparkles className="mr-1 h-3 w-3" />
              内容分发驾驶舱
            </Badge>
            <h1 className="font-display text-2xl font-semibold tracking-normal text-design-text">内容分发工作台</h1>
            <p className="mt-2 text-[13px] leading-6 text-design-textSecondary">
              聚焦最近分发趋势、正式发布成果和平台健康状态，把真正需要看的信息放在第一屏。
            </p>
          </div>
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center xl:justify-end">
            <div className="grid grid-cols-3 gap-2 rounded-lg border border-design-border bg-design-background p-2 text-center">
              <div className="min-w-16 px-2">
                <p className="text-[10px] text-design-neutral">成功</p>
                <p className="text-[15px] font-semibold tabular-nums text-design-text">{summary.totalSuccessful}</p>
              </div>
              <div className="min-w-16 border-x border-design-border px-2">
                <p className="text-[10px] text-design-neutral">平台</p>
                <p className="text-[15px] font-semibold tabular-nums text-design-text">{summary.activePlatforms}</p>
              </div>
              <div className="min-w-16 px-2">
                <p className="text-[10px] text-design-neutral">失败</p>
                <p className="text-[15px] font-semibold tabular-nums text-rose-600">{summary.totalFailed}</p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2 sm:justify-end">
              <Button variant="outline" size="sm" className="w-fit gap-1.5 bg-white" onClick={() => onNavigate?.("articles")}>文章列表</Button>
              <Button variant="outline" size="sm" className="w-fit gap-1.5 bg-white" onClick={() => onNavigate?.("distribution")}>
                查看分发任务
                <ArrowRight className="h-3.5 w-3.5" />
              </Button>
            </div>
          </div>
        </div>
      </section>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {statCards.map((card) => {
          const Icon = card.icon;
          return (
            <Card key={card.label} className="overflow-hidden border-design-border bg-white">
              <CardContent className="flex items-start justify-between p-4">
                <div className="min-w-0">
                  <p className="text-[12px] font-medium text-design-neutral">{card.label}</p>
                  <p className="mt-1.5 text-2xl font-semibold tabular-nums text-design-text">{card.value}</p>
                  <p className="mt-1.5 line-clamp-1 text-[11px] text-design-textSecondary">{card.detail}</p>
                </div>
                <div className="flex h-10 w-10 items-center justify-center rounded-lg border border-design-border bg-white">
                  <Icon className={cn("h-4 w-4", card.color)} />
                </div>
              </CardContent>
            </Card>
          );
        })}
      </div>

      <DashboardInsights
        platformRows={summary.platformRows}
        totals={{
          published: summary.totalFormalPublished,
          drafts: summary.totalDraftPublished,
          failed: summary.totalFailed,
        }}
        taskDurations={summary.recentTaskDurations}
        averageDurationMinutes={Math.round((summary.averageTaskDuration / 60000) * 10) / 10}
        platformAnalytics={summary.platformAnalytics}
        accountAnalytics={summary.accountAnalytics}
      />

      <div className="grid grid-cols-1 gap-4 2xl:grid-cols-[minmax(0,1.2fr)_minmax(420px,0.8fr)]">
        <Card className="border-design-border bg-white">
          <CardHeader className="space-y-3 pb-3">
            <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
              <div>
                <CardTitle className="flex items-center gap-2 text-base">
                  <TrendingUp className="h-4 w-4 text-emerald-500" />
                  分发趋势
                </CardTitle>
                <CardDescription className="mt-1">可按时间范围和平台查看正式、草稿、失败走势。</CardDescription>
              </div>
              <div className="flex flex-wrap justify-start gap-1.5 lg:justify-end">
                {trendRanges.map((item) => (
                  <Button key={item.value} type="button" size="xs" variant={trendRange === item.value ? "default" : "outline"} onClick={() => setTrendRange(item.value)}>
                    {item.label}
                  </Button>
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
                    "inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors",
                    trendPlatform === item.value ? "border-brand-500 bg-brand-500 text-white" : "border-design-border bg-white text-design-textSecondary hover:bg-design-background",
                  )}
                >
                  {item.value !== "all" ? <PlatformLogo platform={item.value} size="xs" className="ring-0 shadow-none" /> : null}
                  {item.label}
                </button>
              ))}
            </div>
          </CardHeader>
          <CardContent>
            <div className="grid gap-3 lg:grid-cols-[1fr_180px]">
              <div className="h-64 rounded-xl border border-design-border bg-white p-3">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={summary.trend.days} margin={{ top: 8, right: 8, bottom: 0, left: -18 }}>
                    <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#f0f0f3" />
                    <XAxis
                      dataKey="label"
                      tick={{ fontSize: 10, fill: "#9c9c9c" }}
                      interval={trendRange === 30 ? 4 : "preserveStartEnd"}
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
                    <Tooltip
                      contentStyle={{
                        borderRadius: 8,
                        border: "1px solid #e8e8ec",
                        fontSize: 12,
                        boxShadow: "0 4px 16px rgba(0,0,0,0.08)",
                        backgroundColor: "#ffffff",
                      }}
                    />
                    <Legend
                      verticalAlign="bottom"
                      iconType="circle"
                      iconSize={8}
                      formatter={(value) => <span style={{ color: "#6b6b6b", fontSize: 11 }}>{value}</span>}
                    />
                    <Bar dataKey="published" name="正式发布" stackId="trend" fill="#10b981" maxBarSize={24} />
                    <Bar dataKey="drafts" name="草稿成功" stackId="trend" fill="#f59e0b" maxBarSize={24} />
                    <Bar dataKey="failed" name="失败" stackId="trend" fill="#ef4444" radius={[3, 3, 0, 0]} maxBarSize={24} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
              <div className="grid grid-cols-3 gap-2 lg:grid-cols-1">
                <div className="rounded-xl border border-emerald-100 bg-emerald-50/70 p-3">
                  <p className="text-[11px] text-emerald-600">正式发布</p>
                  <p className="mt-1 text-xl font-semibold text-emerald-700">{summary.trend.totals.published}</p>
                </div>
                <div className="rounded-xl border border-amber-100 bg-amber-50/70 p-3">
                  <p className="text-[11px] text-amber-600">草稿成功</p>
                  <p className="mt-1 text-xl font-semibold text-amber-700">{summary.trend.totals.drafts}</p>
                </div>
                <div className="rounded-xl border border-rose-100 bg-rose-50/70 p-3">
                  <p className="text-[11px] text-rose-600">失败记录</p>
                  <p className="mt-1 text-xl font-semibold text-rose-700">{summary.trend.totals.failed}</p>
                </div>
              </div>
            </div>
          </CardContent>
        </Card>

        <Card className="border-design-border bg-white">
          <CardHeader className="space-y-3 pb-3">
            <div className="flex items-start justify-between gap-3">
              <div>
                <CardTitle className="flex items-center gap-2 text-base">
                  <Link2 className="h-4 w-4 text-blue-500" />
                  近期正式发布链接
                </CardTitle>
                <CardDescription className="mt-1">只展示线上发布成功且可打开的 URL。</CardDescription>
              </div>
              <Badge variant="outline" className="text-[10px]">{summary.recentPublishedLinks.length} 条</Badge>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {platformFilterOptions.map((item) => (
                <button
                  key={item.value}
                  type="button"
                  onClick={() => setLinkPlatform(item.value)}
                  className={cn(
                    "inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium transition-colors",
                    linkPlatform === item.value ? "border-brand-500 bg-brand-500 text-white" : "border-design-border bg-white text-design-textSecondary hover:bg-design-background",
                  )}
                >
                  {item.value !== "all" ? <PlatformLogo platform={item.value} size="xs" className="ring-0 shadow-none" /> : null}
                  {item.label.replace("平台", "")}
                </button>
              ))}
            </div>
          </CardHeader>
          <CardContent>
            <div className="max-h-[332px] space-y-2 overflow-y-auto pr-1">
              {summary.recentPublishedLinks.length === 0 ? (
                <div className="flex min-h-[220px] items-center justify-center rounded-xl border border-dashed border-design-border bg-design-background text-[13px] text-design-neutral">暂无正式发布链接</div>
              ) : summary.recentPublishedLinks.map((publication) => (
                <div key={publication.id} className="group rounded-xl border border-design-border bg-white p-3">
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <PlatformBadge platform={publication.platform} size="xs" />
                    <span className="text-[11px] text-design-neutral">{getRelativeTime(publication.completedAt || publication.updatedAt)}</span>
                  </div>
                  <p className="line-clamp-2 text-[13px] font-medium leading-snug text-design-text">{publication.articleTitle}</p>
                  <div className="mt-2 flex items-center justify-between gap-2">
                    <span className="min-w-0 truncate text-[11px] text-design-neutral">{publication.publishedUrl}</span>
                    <div className="flex shrink-0 items-center gap-1 opacity-80 transition-opacity group-hover:opacity-100">
                      <Button type="button" variant="ghost" size="icon" className="h-7 w-7" title="复制链接" onClick={() => copyText(publication.publishedUrl)}>
                        <Clipboard className="h-3.5 w-3.5" />
                      </Button>
                      <a href={publication.publishedUrl ?? undefined} target="_blank" rel="noopener noreferrer" className="inline-flex h-7 w-7 items-center justify-center rounded-md text-design-textSecondary transition-colors hover:bg-brand-50 hover:text-brand-600" title="打开链接">
                        <ExternalLink className="h-3.5 w-3.5" />
                      </a>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      </div>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,0.95fr)_minmax(0,1.05fr)]">
        <Card className="border-design-border bg-white">
          <CardHeader className="flex-row items-center justify-between space-y-0 pb-3">
            <div>
              <CardTitle className="flex items-center gap-2 text-base">
                <BarChart3 className="h-4 w-4 text-blue-500" />
                平台健康排行
              </CardTitle>
              <CardDescription className="mt-1">按发布量、成功率和账号可用性查看平台状态。</CardDescription>
            </div>
            <Badge variant="secondary" className="gap-1.5 text-[10px]">
              <RefreshCw className="h-3 w-3" />
              实时
            </Badge>
          </CardHeader>
          <CardContent>
            {isLoading ? (
              <div className="flex min-h-[220px] items-center justify-center rounded-xl border border-dashed border-design-border bg-design-background text-[13px] text-design-neutral">正在加载统计数据...</div>
            ) : (
              <div className="grid gap-2 md:grid-cols-2">
                {summary.platformRows.map((row) => {
                  const brand = getPlatformBrand(row.platform);
                  return (
                    <div key={row.platform} className="rounded-xl border border-design-border bg-white p-3">
                      <div className="mb-2 flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2">
                          <PlatformLogo platform={row.platform} size="sm" />
                          <div className="min-w-0">
                            <p className="truncate text-[13px] font-semibold text-design-text">{getPlatformDisplayName(row.platform)}</p>
                            <p className="text-[11px] text-design-neutral">账号 {row.verifiedAccounts}/{row.accounts} · {getRelativeTime(row.lastPublishedAt)}</p>
                          </div>
                        </div>
                        <span className="text-[12px] font-semibold text-design-textSecondary">{row.successRate}%</span>
                      </div>
                      <div className="mb-2 flex flex-wrap gap-1">
                        <span className="rounded-md bg-emerald-50 px-1.5 py-0.5 text-[10px] font-medium text-emerald-600">正式 {row.published}</span>
                        <span className="rounded-md bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium text-amber-600">草稿 {row.drafts}</span>
                        <span className="rounded-md bg-rose-50 px-1.5 py-0.5 text-[10px] font-medium text-rose-600">失败 {row.failed}</span>
                      </div>
                      <div className="h-1.5 overflow-hidden rounded-full bg-design-background">
                        <div className={cn("h-full rounded-full transition-all duration-700", brand?.logoClass ?? "bg-design-text")} style={{ width: `${Math.max(3, row.successRate)}%` }} />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </CardContent>
        </Card>

        <Card className="border-design-border bg-white">
          <CardHeader className="space-y-3 pb-3">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div>
                <CardTitle className="text-base">最近动态</CardTitle>
                <CardDescription className="mt-1">按状态筛选最新分发记录，失败会展示错误摘要。</CardDescription>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {activityFilters.map((item) => (
                  <Button key={item.value} type="button" size="xs" variant={activityFilter === item.value ? "default" : "outline"} onClick={() => setActivityFilter(item.value)}>
                    {item.label}
                  </Button>
                ))}
              </div>
            </div>
          </CardHeader>
          <CardContent>
            <div className="max-h-[500px] space-y-2 overflow-y-auto pr-1">
              {summary.recentActivity.length === 0 ? (
                <div className="flex min-h-[220px] items-center justify-center rounded-xl border border-dashed border-design-border bg-design-background text-[13px] text-design-neutral">当前筛选下暂无动态</div>
              ) : summary.recentActivity.map((activity) => (
                <div key={activity.id} className="rounded-xl border border-design-border bg-white p-3">
                  <div className="flex items-start gap-2.5">
                    <PlatformLogo platform={activity.platform} size="sm" />
                    <div className="min-w-0 flex-1">
                      <div className="mb-1 flex flex-wrap items-center gap-1.5">
                        <Badge variant="outline" className={cn("text-[10px]", getStatusTone(activity.status))}>{getStatusLabel(activity.status)}</Badge>
                        <span className="text-[12px] text-design-neutral">{getRelativeTime(activity.time)}</span>
                        {activity.publishedUrl ? (
                          <a href={activity.publishedUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-[11px] text-blue-600 hover:text-blue-700">
                            链接
                            <ExternalLink className="h-3 w-3" />
                          </a>
                        ) : null}
                      </div>
                      <p className="line-clamp-2 text-[13px] font-medium leading-snug text-design-text">{activity.articleTitle}</p>
                      {activity.errorMessage ? <p className="mt-1 line-clamp-1 text-[11px] text-rose-500">{activity.errorMessage}</p> : null}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
