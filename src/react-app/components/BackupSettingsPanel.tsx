import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
	Cloud,
	CloudDownload,
	Database,
	FileText,
	HardDrive,
	Pause,
	Play,
	RefreshCw,
	RotateCcw,
	Search,
	ShieldCheck,
	SlidersHorizontal,
	Trash2,
	Users,
} from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
	bootstrapRestoreBackup,
	clearCloudBackups,
	configureBackup,
	deleteBackupVersion,
	discoverCloudBackups,
	getBackupOverview,
	getBackupStatus,
	getBackupVersions,
	restoreBackup,
	runBackup,
	setBackupPaused,
	updateBackupScopes,
	verifyBackup,
	type BackupDiscoverResult,
	type BackupOverview,
	type BackupScopeKey,
	type BackupScopes,
	type BackupStatus,
	type BackupVersion,
} from "@/react-app/api";
import { BackupInsightsCharts } from "@/react-app/components/BackupInsightsCharts";

function formatBytes(bytes?: number | null): string {
	if (bytes == null || !Number.isFinite(bytes)) return "未知";
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatTime(value?: number | null): string {
	if (!value) return "尚无";
	return new Intl.DateTimeFormat("zh-CN", {
		timeZone: "Asia/Shanghai",
		dateStyle: "medium",
		timeStyle: "medium",
	}).format(value);
}

const DEFAULT_SCOPES: BackupScopes = {
	articles: true,
	accounts: true,
	publications: true,
	ai_and_settings: true,
	task_logs: false,
	caches: true,
};

const CORE_ONLY_SCOPES: BackupScopes = {
	articles: true,
	accounts: true,
	publications: true,
	ai_and_settings: true,
	task_logs: false,
	caches: false,
};

const SCOPE_LABELS: Record<BackupScopeKey, string> = {
	articles: "文章与草稿",
	accounts: "平台账号与统计",
	publications: "发布记录与外链",
	ai_and_settings: "AI 与系统设置",
	task_logs: "发布任务与步骤日志",
	caches: "缓存与链接巡检",
};

const kindLabels: Record<BackupVersion["kind"], string> = {
	realtime: "实时同步",
	daily: "每日备份",
	manual: "手动备份",
};

const stageLabels: Record<string, string> = {
	uploading: "正在上传分片",
	verifying: "正在校验备份",
	restoring: "正在恢复数据",
};

function normalizeDraftScopes(next: BackupScopes): BackupScopes {
	const normalized: BackupScopes = { ...next, task_logs: false };
	if (!normalized.articles || !normalized.accounts) {
		return { ...normalized, publications: false };
	}
	return normalized;
}

function scopesEqual(a: BackupScopes, b: BackupScopes): boolean {
	return (
		a.articles === b.articles
		&& a.accounts === b.accounts
		&& a.publications === b.publications
		&& a.ai_and_settings === b.ai_and_settings
		&& a.task_logs === b.task_logs
		&& a.caches === b.caches
	);
}

function excludedScopeLabels(scopes?: BackupScopes | null): string[] {
	if (!scopes) return [];
	return (Object.keys(SCOPE_LABELS) as BackupScopeKey[])
		.filter((key) => key !== "task_logs" && scopes[key] === false)
		.map((key) => SCOPE_LABELS[key]);
}

function versionsSyncKey(status: BackupStatus): string {
	return `${status.lastVersionId ?? ""}:${status.lastSuccess ?? ""}:${status.lastRestore?.completedAt ?? ""}`;
}

export function BackupSettingsPanel() {
	const [status, setStatus] = useState<BackupStatus | null>(null);
	const [overview, setOverview] = useState<BackupOverview | null>(null);
	const [versions, setVersions] = useState<BackupVersion[]>([]);
	const [loadingVersions, setLoadingVersions] = useState(false);
	const [versionsError, setVersionsError] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [accountId, setAccountId] = useState("");
	const [databaseId, setDatabaseId] = useState("");
	const [token, setToken] = useState("");
	const [draftScopes, setDraftScopes] = useState<BackupScopes>(DEFAULT_SCOPES);
	const [scopesDirty, setScopesDirty] = useState(false);
	const [busy, setBusy] = useState(false);
	const [restoreVersion, setRestoreVersion] = useState<BackupVersion | null>(null);
	const [deleteTarget, setDeleteTarget] = useState<BackupVersion | null>(null);
	const [clearMode, setClearMode] = useState<"clear_only" | "rebuild" | null>(null);
	const [discovering, setDiscovering] = useState(false);
	const [discovered, setDiscovered] = useState<BackupDiscoverResult | null>(null);
	const [bootstrapTarget, setBootstrapTarget] = useState<BackupVersion | null>(null);
	const pendingBootstrapRef = useRef<string | null>(null);
	const versionsSyncKeyRef = useRef<string | null>(null);
	const scopesDirtyRef = useRef(false);

	useEffect(() => {
		scopesDirtyRef.current = scopesDirty;
	}, [scopesDirty]);

	const loadVersions = useCallback(async (options?: { fresh?: boolean }) => {
		setLoadingVersions(true);
		try {
			const items = await getBackupVersions(options);
			setVersions(items);
			setVersionsError(null);
		} catch (cause) {
			setVersionsError(cause instanceof Error ? cause.message : "无法读取备份版本列表");
		} finally {
			setLoadingVersions(false);
		}
	}, []);

	const loadOverview = useCallback(async () => {
		try {
			const data = await getBackupOverview();
			setOverview(data);
			if (!scopesDirtyRef.current) {
				setDraftScopes(normalizeDraftScopes(data.scopes));
			}
		} catch {
			// Overview failures surface through status banner when runtime is unavailable
		}
	}, []);

	const refresh = useCallback(async (forceAll = false) => {
		try {
			const next = await getBackupStatus();
			setStatus(next);
			setError(null);
			if (next.scopes && !scopesDirtyRef.current) {
				setDraftScopes(normalizeDraftScopes(next.scopes));
			}
			const syncKey = versionsSyncKey(next);
			const changed = versionsSyncKeyRef.current !== syncKey;
			if (pendingBootstrapRef.current && !next.running) {
				if (next.lastRestore?.versionId === pendingBootstrapRef.current) {
					pendingBootstrapRef.current = null;
					toast.success("云端数据已恢复完成！全部文章、账号与配置已生效");
					void loadOverview();
				} else if (next.lastError) {
					pendingBootstrapRef.current = null;
				}
			}
			if (forceAll || changed) {
				void loadOverview();
			}
			if (next.configured) {
				if (forceAll || changed) {
					versionsSyncKeyRef.current = syncKey;
					await loadVersions({ fresh: forceAll });
				}
			} else {
				versionsSyncKeyRef.current = null;
				setVersions([]);
				setVersionsError(null);
			}
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : "无法读取备份状态");
		}
	}, [loadOverview, loadVersions]);

	useEffect(() => {
		let active = true;
		void Promise.all([
			getBackupStatus(),
			getBackupOverview().catch(() => null),
		]).then(([initial, initialOverview]) => {
			if (!active) return;
			setStatus(initial);
			setError(null);
			setAccountId(initial.accountId ?? "");
			setDatabaseId(initial.databaseId ?? "");
			if (initialOverview) {
				setOverview(initialOverview);
				setDraftScopes(normalizeDraftScopes(initialOverview.scopes));
			} else if (initial.scopes) {
				setDraftScopes(normalizeDraftScopes(initial.scopes));
			}
			if (initial.configured) {
				versionsSyncKeyRef.current = versionsSyncKey(initial);
				void loadVersions();
			}
		}).catch((cause: unknown) => {
			if (active) setError(cause instanceof Error ? cause.message : "无法读取备份状态");
		});
		const timer = window.setInterval(() => { if (active) void refresh(false); }, 5000);
		return () => { active = false; window.clearInterval(timer); };
	}, [loadVersions, refresh]);

	const savedScopes = useMemo(
		() => normalizeDraftScopes(status?.scopes ?? overview?.scopes ?? DEFAULT_SCOPES),
		[status?.scopes, overview?.scopes],
	);

	const backupableCategoryCount = useMemo(
		() => overview?.categories.filter((cat) => cat.backupSupported !== false).length ?? 5,
		[overview],
	);

	const enabledScopeCount = useMemo(
		() => (Object.keys(SCOPE_LABELS) as BackupScopeKey[]).filter((key) => key !== "task_logs" && draftScopes[key]).length,
		[draftScopes],
	);

	const liveSelectedBytes = useMemo(() => {
		if (!overview) return 0;
		return overview.categories.filter((c) => draftScopes[c.key]).reduce((sum, c) => sum + c.bytes, 0);
	}, [overview, draftScopes]);

	const liveExcludedBytes = useMemo(() => {
		if (!overview) return 0;
		return overview.categories.filter((c) => !draftScopes[c.key]).reduce((sum, c) => sum + c.bytes, 0);
	}, [overview, draftScopes]);

	const toggleScope = (key: BackupScopeKey, checked: boolean) => {
		const next = normalizeDraftScopes({ ...draftScopes, [key]: checked });
		setDraftScopes(next);
		setScopesDirty(!scopesEqual(next, savedScopes));
	};

	const applyPreset = (preset: BackupScopes) => {
		const next = normalizeDraftScopes(preset);
		setDraftScopes(next);
		setScopesDirty(!scopesEqual(next, savedScopes));
	};

	const saveScopes = async () => {
		if (enabledScopeCount === 0) {
			toast.error("请至少保留一项需要备份的数据，如无需备份请使用清空功能");
			return;
		}
		setBusy(true);
		try {
			const next = await updateBackupScopes(draftScopes);
			setStatus(next);
			setScopesDirty(false);
			toast.success(next.configured && !next.paused ? "备份范围已保存，将在数秒后按新范围同步" : "备份范围已保存");
			await loadOverview();
		} catch (cause) {
			toast.error(cause instanceof Error ? cause.message : "保存备份范围失败");
		} finally {
			setBusy(false);
		}
	};

	const togglePause = async () => {
		setBusy(true);
		try {
			const nextPaused = !status?.paused;
			const next = await setBackupPaused(nextPaused);
			setStatus(next);
			toast.success(nextPaused ? "已暂停自动云端同步" : "已恢复自动云端同步");
			await loadOverview();
		} catch (cause) {
			toast.error(cause instanceof Error ? cause.message : "切换自动同步状态失败");
		} finally {
			setBusy(false);
		}
	};

	const discoverCloud = useCallback(async () => {
		const trimmedAccount = accountId.trim();
		const trimmedDatabase = databaseId.trim();
		const trimmedToken = token.trim();
		if (!trimmedAccount || !trimmedDatabase || (!trimmedToken && !status?.configured)) {
			toast.error("请先填写 Cloudflare 账号 ID、D1 数据库 ID 与 API Token");
			return;
		}
		setDiscovering(true);
		try {
			const result = await discoverCloudBackups({
				accountId: trimmedAccount,
				databaseId: trimmedDatabase,
				token: trimmedToken || undefined,
			});
			setDiscovered(result);
			if (result.versions.length > 0) {
				toast.success(`检测到云端已有 ${result.versions.length} 个可用备份，可直接一键拉取恢复`);
			} else {
				toast.info("该云端 D1 尚无备份记录，可直接保存为新备份目标");
			}
		} catch (cause) {
			toast.error(cause instanceof Error ? cause.message : "查询云端备份失败");
		} finally {
			setDiscovering(false);
		}
	}, [accountId, databaseId, status?.configured, token]);

	const confirmBootstrapRestore = async () => {
		if (!bootstrapTarget) return;
		setBusy(true);
		try {
			const result = await bootstrapRestoreBackup({
				accountId: (discovered?.accountId ?? accountId).trim(),
				databaseId: (discovered?.databaseId ?? databaseId).trim(),
				token: token.trim() || undefined,
				versionId: bootstrapTarget.id,
			});
			pendingBootstrapRef.current = result.versionId;
			setStatus(result.status);
			setBootstrapTarget(null);
			setDiscovered(null);
			setToken("");
			toast.success("已开始从云端拉取并恢复数据，请留意进度条");
			await refresh(false);
		} catch (cause) {
			toast.error(cause instanceof Error ? cause.message : "启动一键恢复失败");
		} finally {
			setBusy(false);
		}
	};

	const configure = async (event: FormEvent) => {
		event.preventDefault();
		setBusy(true);
		try {
			const result = await configureBackup({ accountId: accountId.trim(), databaseId: databaseId.trim(), token: token.trim() || undefined });
			setStatus(result);
			setToken("");
			setDiscovered(null);
			versionsSyncKeyRef.current = versionsSyncKey(result);
			toast.success("备份配置已保存，即将开始后台同步");
			void Promise.all([loadVersions(), loadOverview()]);
		} catch (cause) {
			const message = cause instanceof Error ? cause.message : "保存备份配置失败";
			toast.error(message);
			if (!status?.configured && message.includes("云端已有备份")) {
				void discoverCloud();
			}
		}
		finally { setBusy(false); }
	};

	const startBackup = async () => {
		setBusy(true);
		try {
			await runBackup();
			toast.success("备份任务已开始");
			await refresh(false);
		} catch (cause) { toast.error(cause instanceof Error ? cause.message : "无法启动备份"); }
		finally { setBusy(false); }
	};

	const verify = async (version: BackupVersion) => {
		setBusy(true);
		try { await verifyBackup(version.id); toast.success("备份完整性校验通过"); }
		catch (cause) { toast.error(cause instanceof Error ? cause.message : "备份校验失败"); }
		finally { setBusy(false); }
	};

	const restore = async () => {
		if (!restoreVersion) return;
		setBusy(true);
		try {
			await restoreBackup(restoreVersion.id);
			setRestoreVersion(null);
			toast.success("恢复任务已开始，请留意备份状态");
			await refresh(false);
		} catch (cause) { toast.error(cause instanceof Error ? cause.message : "无法启动恢复"); }
		finally { setBusy(false); }
	};

	const confirmDeleteVersion = async () => {
		if (!deleteTarget) return;
		setBusy(true);
		try {
			const result = await deleteBackupVersion(deleteTarget.id);
			setStatus(result.status);
			setVersions(result.versions);
			setDeleteTarget(null);
			toast.success("已删除该云端备份版本并释放未引用分片");
			await loadOverview();
		} catch (cause) {
			toast.error(cause instanceof Error ? cause.message : "删除备份版本失败");
		} finally {
			setBusy(false);
		}
	};

	const confirmClearCloud = async () => {
		if (!clearMode) return;
		const mode = clearMode;
		setBusy(true);
		try {
			if (mode === "rebuild" && scopesDirty) {
				await updateBackupScopes(draftScopes);
				setScopesDirty(false);
			}
			const result = await clearCloudBackups(mode);
			setStatus(result.status);
			if (result.versions) setVersions(result.versions);
			setClearMode(null);
			if (mode === "clear_only") {
				toast.success("已清空全部云端备份数据并暂停自动同步（本地数据未受影响）");
			} else {
				toast.success("已清空云端旧历史，正在按当前范围重建干净备份");
			}
			await refresh(true);
		} catch (cause) {
			toast.error(cause instanceof Error ? cause.message : "清空云端备份失败");
		} finally {
			setBusy(false);
		}
	};

	const statusBadge = useMemo(() => {
		if (!status) return { label: "读取中", className: "border-design-border bg-design-background text-design-textSecondary" };
		if (status.running) return { label: "同步中", className: "border-brand-200 bg-brand-50 text-brand-700" };
		if (status.paused) return { label: "已暂停", className: "border-amber-200 bg-amber-50 text-amber-700" };
		if (!status.configured) return { label: "未配置", className: "border-design-border bg-design-background text-design-textSecondary" };
		if (status.pending) return { label: "等待同步", className: "border-amber-200 bg-amber-50 text-amber-700" };
		if (status.lastError) return { label: "同步异常", className: "border-red-200 bg-red-50 text-red-700" };
		return { label: "已同步", className: "border-emerald-200 bg-emerald-50 text-emerald-700" };
	}, [status]);

	const progressPercent = status?.progress && status.progress.total > 0
		? Math.min(100, Math.round((status.progress.completed / status.progress.total) * 100))
		: 0;

	const restoreExcluded = excludedScopeLabels(restoreVersion?.scopes ?? restoreVersion?.summary?.scopes);
	const bootstrapExcluded = excludedScopeLabels(bootstrapTarget?.scopes ?? bootstrapTarget?.summary?.scopes);

	const cloudConnectCard = (
		<Card className="border-design-border bg-white">
			<CardHeader className="pb-3">
				<CardTitle className="flex items-center gap-2 text-base">
					<CloudDownload className="h-4 w-4 text-design-textSecondary" />
					{status?.configured ? "Cloudflare 备份配置与跨库拉取" : "连接 Cloudflare D1 / 新机一键恢复"}
				</CardTitle>
				<CardDescription>
					{status?.configured
						? "Token 使用服务端密钥加密保存，不会回传浏览器。也可输入目标 D1 信息直接查询并一键拉取恢复。"
						: "新服务器只需输入原有的 Cloudflare 账号 ID、D1 数据库 ID 和 API Token，即可直接查询云端备份并一键拉取恢复全部文章、账号与加密密钥。"}
				</CardDescription>
			</CardHeader>
			<CardContent className="space-y-4">
				<form className="grid gap-3" onSubmit={(event) => void configure(event)}>
					<div className="grid gap-3 md:grid-cols-2">
						<div className="space-y-1.5">
							<Label htmlFor="backup-account">Cloudflare 账号 ID</Label>
							<Input
								id="backup-account"
								value={accountId}
								onChange={(event) => { setAccountId(event.target.value); setDiscovered(null); }}
								placeholder="可在 Cloudflare 账户主页查看"
								required
							/>
						</div>
						<div className="space-y-1.5">
							<Label htmlFor="backup-database">D1 数据库 ID</Label>
							<Input
								id="backup-database"
								value={databaseId}
								onChange={(event) => { setDatabaseId(event.target.value); setDiscovered(null); }}
								required
							/>
						</div>
					</div>
					<div className="space-y-1.5">
						<Label htmlFor="backup-token">Cloudflare API Token</Label>
						<Input
							id="backup-token"
							type="password"
							value={token}
							onChange={(event) => setToken(event.target.value)}
							placeholder={status?.configured ? "留空以保留当前 Token" : "输入具有 D1 读写权限的 Token"}
							autoComplete="off"
							required={!status?.configured}
						/>
					</div>
					<div className="flex flex-wrap items-center gap-2">
						<Button
							type="button"
							size="sm"
							variant={!status?.configured ? "default" : "outline"}
							disabled={busy || discovering || status?.running}
							onClick={() => void discoverCloud()}
						>
							<Search className="mr-1 h-3.5 w-3.5" />
							{discovering ? "正在查询云端备份…" : "查询云端备份（一键恢复）"}
						</Button>
						<Button
							type="submit"
							size="sm"
							variant="outline"
							disabled={busy || discovering || status?.running}
						>
							{status?.configured ? "保存配置" : "保存为新备份目标"}
						</Button>
					</div>
				</form>

				{discovered ? (
					<div className="rounded-lg border border-design-border bg-design-background p-4">
						{discovered.versions.length > 0 ? (
							<div className="space-y-3">
								<div className="flex flex-wrap items-center justify-between gap-3">
									<div>
										<p className="text-sm font-medium text-design-text">
											检测到云端 D1 共有 {discovered.versions.length} 个可用备份
											{discovered.cloudBytes != null ? `（云端占用 ${(discovered.cloudBytes / 1_000_000).toFixed(1)} MB）` : ""}
										</p>
										<p className="mt-0.5 text-xs text-design-textSecondary">
											点击一键恢复将自动下载校验数据、还原原加密密钥并接入后续自动备份，无需任何命令行操作。
										</p>
									</div>
									<Button
										size="sm"
										disabled={busy || status?.running}
										onClick={() => setBootstrapTarget(discovered.versions[0])}
									>
										<CloudDownload className="mr-1 h-3.5 w-3.5" />
										一键恢复最新版本
									</Button>
								</div>
								<div className="divide-y divide-design-border rounded-md border border-design-border bg-white">
									{discovered.versions.map((version) => {
										const excluded = excludedScopeLabels(version.scopes ?? version.summary?.scopes);
										const sizeBytes = version.sqliteBytes ?? version.summary?.sqliteBytes ?? null;
										const counts = version.summary?.counts;
										return (
											<div key={version.id} className="flex flex-wrap items-center justify-between gap-3 px-3 py-2.5">
												<div className="min-w-0 space-y-1">
													<div className="flex flex-wrap items-center gap-2">
														<Badge
															variant="outline"
															className={
																version.kind === "daily"
																	? "border-emerald-200 bg-emerald-50 text-emerald-700"
																	: "border-design-border bg-design-background text-design-textSecondary"
															}
														>
															{kindLabels[version.kind] ?? version.kind}
														</Badge>
														<span className="text-sm font-medium tabular-nums text-design-text">
															{formatTime(version.createdAt)}
														</span>
														{sizeBytes != null ? (
															<span className="font-mono text-xs tabular-nums text-design-textSecondary">
																{formatBytes(sizeBytes)}
															</span>
														) : null}
													</div>
													{counts ? (
														<div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-design-textSecondary">
															<span>文章 {counts.articles} 篇</span>
															<span>账号 {counts.accounts} 个</span>
															<span>发布记录 {counts.publications} 条</span>
														</div>
													) : null}
													{excluded.length > 0 ? (
														<p className="text-xs text-amber-700">部分备份 · 未包含：{excluded.join("、")}</p>
													) : null}
												</div>
												<Button
													variant="outline"
													size="sm"
													disabled={busy || status?.running}
													onClick={() => setBootstrapTarget(version)}
												>
													拉取并恢复
												</Button>
											</div>
										);
									})}
								</div>
							</div>
						) : (
							<p className="text-xs text-design-textSecondary">
								该 Cloudflare D1 数据库中尚无备份记录，可直接点击「保存为新备份目标」开始自动备份。
							</p>
						)}
					</div>
				) : null}
			</CardContent>
		</Card>
	);

	return (
		<div className="space-y-4">
			{error ? (
				<Card className="border-red-200 bg-white">
					<CardContent className="py-3 text-sm text-red-600" role="alert">
						{error}
					</CardContent>
				</Card>
			) : null}

			{!status?.configured ? cloudConnectCard : null}

			{overview ? (
				<div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
					<Card className="border-design-border bg-white">
						<CardContent className="pt-5">
							<div className="flex items-center justify-between text-xs text-design-textSecondary">
								<span>文章与草稿</span>
								<FileText className="h-4 w-4 text-design-neutral" />
							</div>
							<p className="mt-2 text-2xl font-semibold tabular-nums text-design-text">
								{overview.highlights.articlesTotal}
								<span className="ml-1 text-xs font-normal text-design-textSecondary">篇</span>
							</p>
							<p className="mt-1 truncate text-xs text-design-textSecondary">
								已发布 {overview.highlights.articlesPublished} · 草稿 {overview.highlights.articlesDraft} · 附件 {overview.highlights.draftsBlobsTotal}
							</p>
						</CardContent>
					</Card>

					<Card className="border-design-border bg-white">
						<CardContent className="pt-5">
							<div className="flex items-center justify-between text-xs text-design-textSecondary">
								<span>平台账号与发布</span>
								<Users className="h-4 w-4 text-design-neutral" />
							</div>
							<p className="mt-2 text-2xl font-semibold tabular-nums text-design-text">
								{overview.highlights.accountsTotal}
								<span className="ml-1 text-xs font-normal text-design-textSecondary">个账号</span>
							</p>
							<p className="mt-1 truncate text-xs text-design-textSecondary">
								已启用 {overview.highlights.accountsActive} · 发布记录 {overview.highlights.publicationsTotal} 条
							</p>
						</CardContent>
					</Card>

					<Card className="border-design-border bg-white">
						<CardContent className="pt-5">
							<div className="flex items-center justify-between text-xs text-design-textSecondary">
								<span>当前备份范围</span>
								<HardDrive className="h-4 w-4 text-design-neutral" />
							</div>
							<p className="mt-2 text-2xl font-semibold tabular-nums text-design-text">
								{formatBytes(liveSelectedBytes)}
							</p>
							<p className="mt-1 truncate text-xs text-design-textSecondary">
								已选 {enabledScopeCount}/{backupableCategoryCount} 类可备份数据{liveExcludedBytes > 0 ? ` · 排除节省 ${formatBytes(liveExcludedBytes)}` : " · 全量覆盖"}
							</p>
						</CardContent>
					</Card>

					<Card className="border-design-border bg-white">
						<CardContent className="pt-5">
							<div className="flex items-center justify-between text-xs text-design-textSecondary">
								<span>云端备份状态</span>
								<Cloud className="h-4 w-4 text-design-neutral" />
							</div>
							<div className="mt-2 flex items-center gap-2">
								<Badge variant="outline" className={statusBadge.className}>
									{statusBadge.label}
								</Badge>
								<span className="text-sm font-medium tabular-nums text-design-text">
									{status?.cloudBytes == null ? "0 MB" : `${(status.cloudBytes / 1_000_000).toFixed(1)} MB`}
								</span>
							</div>
							<p className="mt-1.5 truncate text-xs text-design-textSecondary">
								版本 {versions.length} 个 · {status?.lastSuccess ? formatTime(status.lastSuccess) : "尚无成功记录"}
							</p>
						</CardContent>
					</Card>
				</div>
			) : null}

			{overview ? (
				<BackupInsightsCharts
					overview={overview}
					draftScopes={draftScopes}
					versions={versions}
					cloudBytes={status?.cloudBytes ?? overview.cloudBytes}
				/>
			) : null}

			<Card className="border-design-border bg-white">
				<CardHeader className="pb-3">
					<div className="flex flex-wrap items-start justify-between gap-3">
						<div>
							<CardTitle className="flex items-center gap-2 text-base">
								<Database className="h-4 w-4 text-design-textSecondary" />
								同步状态与控制
							</CardTitle>
							<CardDescription className="mt-1">
								所选数据变更后自动同步到 Cloudflare D1，每天北京时间 00:00 保留一个每日版本，自动保留最近 7 天。
							</CardDescription>
						</div>
						<div className="flex flex-wrap items-center gap-2">
							<Button
								variant="ghost"
								size="sm"
								onClick={() => void refresh(true)}
								disabled={busy || loadingVersions}
							>
								<RefreshCw className="mr-1 h-3.5 w-3.5" />
								刷新
							</Button>
							{status?.configured ? (
								<Button
									variant="outline"
									size="sm"
									onClick={() => void togglePause()}
									disabled={busy || status.running}
								>
									{status.paused ? (
										<>
											<Play className="mr-1 h-3.5 w-3.5" />
											恢复自动同步
										</>
									) : (
										<>
											<Pause className="mr-1 h-3.5 w-3.5" />
											暂停自动同步
										</>
									)}
								</Button>
							) : null}
							<Button
								size="sm"
								onClick={() => void startBackup()}
								disabled={!status?.configured || status.running || busy || enabledScopeCount === 0}
							>
								立即备份
							</Button>
						</div>
					</div>
				</CardHeader>
				<CardContent className="space-y-3 text-sm">
					{status ? (
						<div className="grid gap-2 text-design-textSecondary sm:grid-cols-2 lg:grid-cols-4">
							<p>当前状态：<span className="font-medium text-design-text">{statusBadge.label}</span></p>
							<p>最近成功：<span className="tabular-nums text-design-text">{formatTime(status.lastSuccess)}</span></p>
							<p>快照时间：<span className="tabular-nums text-design-text">{formatTime(status.lastSnapshotAt)}</span></p>
							<p>每日版本：<span className="tabular-nums text-design-text">{status.lastDaily ?? "尚无"}</span></p>
						</div>
					) : (
						<p className="text-design-neutral">正在读取备份状态…</p>
					)}

					{status?.progress ? (
						<div className="space-y-1.5 rounded-lg border border-design-border bg-design-background p-3">
							<div className="flex items-center justify-between text-xs">
								<span className="font-medium text-design-text">
									{stageLabels[status.progress.stage] ?? status.progress.stage}
								</span>
								<span className="font-mono tabular-nums text-design-textSecondary">
									{status.progress.completed}/{status.progress.total} ({progressPercent}%)
								</span>
							</div>
							<div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-200">
								<div
									className="h-full rounded-full bg-brand-500 transition-all duration-200"
									style={{ width: `${progressPercent}%` }}
								/>
							</div>
						</div>
					) : null}

					{status?.lastError ? <p role="alert" className="text-red-600">{status.lastError}</p> : null}
					{status?.cloudBytes != null && status.cloudBytes >= 400_000_000 ? (
						<p className="text-amber-700">云端数据库容量接近免费套餐上限（500 MB），建议排除任务日志或清理历史版本。</p>
					) : null}
				</CardContent>
			</Card>

			<Card className="border-design-border bg-white">
				<CardHeader className="pb-3">
					<div className="flex flex-wrap items-start justify-between gap-3">
						<div>
							<CardTitle className="flex items-center gap-2 text-base">
								<SlidersHorizontal className="h-4 w-4 text-design-textSecondary" />
								备份数据范围与云端清理
							</CardTitle>
							<CardDescription className="mt-1">
								自由勾选需要同步到云端的数据类别；不需要的数据取消勾选后不会上传，并可一键清理云端历史备份（绝不影响本地数据）。
							</CardDescription>
						</div>
						<div className="flex flex-wrap gap-2">
							<Button
								variant="outline"
								size="sm"
								disabled={busy || status?.running}
								onClick={() => applyPreset(DEFAULT_SCOPES)}
							>
								全选可备份项
							</Button>
							<Button
								variant="outline"
								size="sm"
								disabled={busy || status?.running}
								onClick={() => applyPreset(CORE_ONLY_SCOPES)}
							>
								仅核心数据
							</Button>
						</div>
					</div>
				</CardHeader>
				<CardContent className="space-y-4">
					{overview ? (
						<div className="divide-y divide-design-border rounded-lg border border-design-border">
							{overview.categories.map((cat) => {
								const supported = cat.backupSupported !== false && cat.key !== "task_logs";
								const checked = supported && Boolean(draftScopes[cat.key]);
								const dependencyBlocked = supported && cat.dependsOn.some((dep) => !draftScopes[dep]);
								return (
									<div
										key={cat.key}
										className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
									>
										<div className="min-w-0 flex-1 space-y-1">
											<div className="flex flex-wrap items-center gap-2">
												<span className="text-sm font-medium text-design-text">{cat.label}</span>
												<Badge
													variant="outline"
													className={
														checked
															? "border-emerald-200 bg-emerald-50 text-emerald-700"
															: "border-design-border bg-design-background text-design-neutral"
													}
												>
													{!supported ? "不纳入备份" : checked ? "纳入备份" : "已排除"}
												</Badge>
												{!supported ? (
													<Badge variant="secondary">仅本地保留 7 天</Badge>
												) : null}
												{cat.recreatable ? (
													<Badge variant="secondary">可自动重建</Badge>
												) : null}
											</div>
											<p className="text-xs text-design-textSecondary">{cat.description}</p>
											<div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-design-neutral">
												{cat.details.map((detail) => (
													<span key={detail.label} className="tabular-nums">
														{detail.label}：{detail.count}
													</span>
												))}
											</div>
											{dependencyBlocked ? (
												<p className="text-xs text-amber-700">
													需要先开启「文章与草稿」与「平台账号与统计」才能单独备份发布记录。
												</p>
											) : null}
										</div>
										<div className="flex shrink-0 items-center justify-between gap-4 sm:justify-end">
											<div className="text-right">
												<p className="font-mono text-sm font-medium tabular-nums text-design-text">
													{formatBytes(cat.bytes)}
												</p>
												<p className="text-xs tabular-nums text-design-neutral">
													共 {cat.records} 条
												</p>
											</div>
											{supported ? (
												<Switch
													aria-label={`切换${cat.label}备份`}
													checked={checked}
													disabled={busy || status?.running || dependencyBlocked}
													onCheckedChange={(val) => toggleScope(cat.key, val)}
												/>
											) : (
												<span className="rounded-md border border-design-border bg-design-background px-2 py-1 text-[11px] text-design-neutral">
													仅本地保留
												</span>
											)}
										</div>
									</div>
								);
							})}
						</div>
					) : (
						<p className="text-sm text-design-neutral">正在加载数据分类明细…</p>
					)}

					<div className="flex flex-wrap items-center justify-between gap-3 border-t border-design-border pt-3">
						<div className="text-xs text-design-textSecondary">
							{enabledScopeCount === 0 ? (
								<span className="text-red-600">未选择任何数据项。如不再需要云端备份，请点击右侧“清空云端全部备份”。</span>
							) : (
								<span>
									预计备份 <strong className="font-mono text-design-text">{formatBytes(liveSelectedBytes)}</strong>
									{liveExcludedBytes > 0 ? `，已排除节省 ${formatBytes(liveExcludedBytes)}` : ""}
									{scopesDirty ? "（有未保存的更改）" : ""}
								</span>
							)}
						</div>
						<div className="flex flex-wrap items-center gap-2">
							<Button
								size="sm"
								variant={scopesDirty ? "default" : "outline"}
								disabled={busy || status?.running || !scopesDirty || enabledScopeCount === 0}
								onClick={() => void saveScopes()}
							>
								保存备份范围
							</Button>
							{status?.configured ? (
								<>
									<Button
										size="sm"
										variant="outline"
										disabled={busy || status.running || enabledScopeCount === 0}
										onClick={() => setClearMode("rebuild")}
									>
										<RotateCcw className="mr-1 h-3.5 w-3.5" />
										按当前范围重建云端备份
									</Button>
									<Button
										size="sm"
										variant="outline"
										className="border-red-200 text-red-600 hover:bg-red-50 hover:text-red-700"
										disabled={busy || status.running}
										onClick={() => setClearMode("clear_only")}
									>
										<Trash2 className="mr-1 h-3.5 w-3.5" />
										清空云端全部备份
									</Button>
								</>
							) : null}
						</div>
					</div>
				</CardContent>
			</Card>

			<Card className="border-design-border bg-white">
				<CardHeader className="pb-3">
					<CardTitle className="flex items-center gap-2 text-base">
						<ShieldCheck className="h-4 w-4 text-design-textSecondary" />
						云端可恢复版本
					</CardTitle>
					<CardDescription>
						每日版本保留 7 天，超期旧备份与未引用分片将自动删除以节省 D1 空间。恢复前会校验数据完整性并自动保留服务器本地回滚副本。
					</CardDescription>
				</CardHeader>
				<CardContent className="space-y-3">
					{versionsError ? <p role="alert" className="text-sm text-red-600">{versionsError}</p> : null}
					{versions.length ? (
						<div className="divide-y divide-design-border">
							{versions.map((version) => {
								const excluded = excludedScopeLabels(version.scopes ?? version.summary?.scopes);
								const sizeBytes = version.sqliteBytes ?? version.summary?.sqliteBytes ?? null;
								const counts = version.summary?.counts;
								return (
									<div key={version.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
										<div className="min-w-0 space-y-1">
											<div className="flex flex-wrap items-center gap-2">
												<Badge
													variant="outline"
													className={
														version.kind === "daily"
															? "border-emerald-200 bg-emerald-50 text-emerald-700"
															: "border-design-border bg-design-background text-design-textSecondary"
													}
												>
													{kindLabels[version.kind] ?? version.kind}
												</Badge>
												<span className="text-sm font-medium tabular-nums text-design-text">
													{formatTime(version.createdAt)}
												</span>
												{sizeBytes != null ? (
													<span className="font-mono text-xs tabular-nums text-design-textSecondary">
														{formatBytes(sizeBytes)}
													</span>
												) : null}
											</div>
											{counts ? (
												<div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-design-textSecondary">
													<span>文章 {counts.articles} 篇</span>
													<span>账号 {counts.accounts} 个</span>
													<span>发布记录 {counts.publications} 条</span>
													{counts.publishTaskSteps > 0 ? <span>任务日志 {counts.publishTaskSteps} 步</span> : null}
													<span>缓存 {counts.cacheEntries} 条</span>
												</div>
											) : (
												<p className="text-xs text-design-neutral">全量备份（旧格式快照）</p>
											)}
											{excluded.length > 0 ? (
												<p className="text-xs text-amber-700">
													部分备份 · 未包含：{excluded.join("、")}
												</p>
											) : null}
										</div>
										<div className="flex shrink-0 gap-2">
											<Button
												variant="outline"
												size="sm"
												disabled={busy || status?.running}
												onClick={() => void verify(version)}
											>
												校验
											</Button>
											<Button
												variant="outline"
												size="sm"
												disabled={busy || status?.running}
												onClick={() => setRestoreVersion(version)}
											>
												恢复
											</Button>
											<Button
												variant="ghost"
												size="sm"
												className="text-red-600 hover:bg-red-50 hover:text-red-700"
												disabled={busy || status?.running}
												onClick={() => setDeleteTarget(version)}
											>
												删除
											</Button>
										</div>
									</div>
								);
							})}
						</div>
					) : loadingVersions ? (
						<p className="text-sm text-design-textSecondary">正在加载版本列表…</p>
					) : (
						<p className="text-sm text-design-textSecondary">暂无可恢复版本。</p>
					)}
				</CardContent>
			</Card>

			{status?.configured ? cloudConnectCard : null}

			<ConfirmDialog
				open={Boolean(bootstrapTarget)}
				onOpenChange={(open) => { if (!open) setBootstrapTarget(null); }}
				title="一键拉取并恢复云端数据"
				description={
					bootstrapExcluded.length > 0
						? `将从 Cloudflare D1 拉取并恢复 ${formatTime(bootstrapTarget?.createdAt)} 的备份（该版本未包含「${bootstrapExcluded.join("、")}」）。恢复过程会自动还原原加密密钥、保存当前数据本地回滚副本，并在恢复后自动续接云端同步。`
						: `将从 Cloudflare D1 拉取并恢复 ${formatTime(bootstrapTarget?.createdAt)} 的完整备份。恢复过程会自动校验分片、还原原加密密钥（所有平台账号与 AI 密钥立即可用）、保留当前本地回滚副本，并在完成后自动续接云端同步。`
				}
				confirmLabel="确认一键恢复"
				variant="destructive"
				isLoading={busy}
				onConfirm={() => void confirmBootstrapRestore()}
			/>

			<ConfirmDialog
				open={Boolean(restoreVersion)}
				onOpenChange={(open) => { if (!open) setRestoreVersion(null); }}
				title="恢复备份"
				description={
					restoreExcluded.length > 0
						? `将服务器数据恢复到 ${formatTime(restoreVersion?.createdAt)}。注意：该版本未包含「${restoreExcluded.join("、")}」，恢复后这些模块数据将为空。当前服务器数据会先保存为本地回滚副本。`
						: `将服务器数据恢复到 ${formatTime(restoreVersion?.createdAt)}。当前服务器数据会先保存为本地回滚副本。`
				}
				confirmLabel="确认恢复"
				variant="destructive"
				isLoading={busy}
				onConfirm={() => void restore()}
			/>

			<ConfirmDialog
				open={Boolean(deleteTarget)}
				onOpenChange={(open) => { if (!open) setDeleteTarget(null); }}
				title="删除云端备份版本"
				description={`确定删除 ${formatTime(deleteTarget?.createdAt)} 的云端备份版本吗？删除后将自动清理云端未引用分片以释放 D1 空间，不会影响本地服务器数据。`}
				confirmLabel="确认删除"
				variant="destructive"
				isLoading={busy}
				onConfirm={() => void confirmDeleteVersion()}
			/>

			<ConfirmDialog
				open={Boolean(clearMode)}
				onOpenChange={(open) => { if (!open) setClearMode(null); }}
				title={clearMode === "rebuild" ? "按当前范围重建云端备份" : "清空全部云端备份数据"}
				description={
					clearMode === "rebuild"
						? `将先清空 Cloudflare 云端所有历史备份与旧分片（彻底清除之前备份过的已排除数据），然后立即按当前勾选的 ${enabledScopeCount} 项数据范围重新上传一份干净的精简备份。本地服务器数据不会被删除。`
						: "将清空 Cloudflare D1 中的所有备份版本与分片以彻底释放云端空间，并暂停自动同步（避免立即重新上传）。您的 Cloudflare 连接配置与服务器本地所有文章/账号数据均不会被删除。"
				}
				confirmLabel={clearMode === "rebuild" ? "确认清空并重建" : "确认清空云端备份"}
				variant="destructive"
				isLoading={busy}
				onConfirm={() => void confirmClearCloud()}
			/>
		</div>
	);
}
