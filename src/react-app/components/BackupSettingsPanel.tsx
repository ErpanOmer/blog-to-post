import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Database, RefreshCw, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
	configureBackup, getBackupStatus, getBackupVersions, restoreBackup, runBackup, verifyBackup,
	type BackupStatus, type BackupVersion,
} from "@/react-app/api";

function formatTime(value?: number | null): string {
	if (!value) return "尚无";
	return new Intl.DateTimeFormat("zh-CN", {
		timeZone: "Asia/Shanghai", dateStyle: "medium", timeStyle: "medium",
	}).format(value);
}

const kindLabels: Record<BackupVersion["kind"], string> = {
	realtime: "实时同步", daily: "每日备份", manual: "手动备份",
};

const stageLabels: Record<string, string> = {
	uploading: "正在上传分片",
	verifying: "正在校验备份",
	restoring: "正在恢复数据",
};

function versionsSyncKey(status: BackupStatus): string {
	return `${status.lastVersionId ?? ""}:${status.lastSuccess ?? ""}:${status.lastRestore?.completedAt ?? ""}`;
}

export function BackupSettingsPanel() {
	const [status, setStatus] = useState<BackupStatus | null>(null);
	const [versions, setVersions] = useState<BackupVersion[]>([]);
	const [loadingVersions, setLoadingVersions] = useState(false);
	const [versionsError, setVersionsError] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [accountId, setAccountId] = useState("");
	const [databaseId, setDatabaseId] = useState("");
	const [token, setToken] = useState("");
	const [busy, setBusy] = useState(false);
	const [restoreVersion, setRestoreVersion] = useState<BackupVersion | null>(null);
	const versionsSyncKeyRef = useRef<string | null>(null);

	const loadVersions = useCallback(async () => {
		setLoadingVersions(true);
		try {
			const items = await getBackupVersions();
			setVersions(items);
			setVersionsError(null);
		} catch (cause) {
			setVersionsError(cause instanceof Error ? cause.message : "无法读取备份版本列表");
		} finally {
			setLoadingVersions(false);
		}
	}, []);

	const refresh = useCallback(async (forceVersions = false) => {
		try {
			const next = await getBackupStatus();
			setStatus(next);
			setError(null);
			if (next.configured) {
				const syncKey = versionsSyncKey(next);
				if (forceVersions || versionsSyncKeyRef.current !== syncKey) {
					versionsSyncKeyRef.current = syncKey;
					await loadVersions();
				}
			} else {
				versionsSyncKeyRef.current = null;
				setVersions([]);
				setVersionsError(null);
			}
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : "无法读取备份状态");
		}
	}, [loadVersions]);

	useEffect(() => {
		let active = true;
		void getBackupStatus().then((initial) => {
			if (!active) return;
			setStatus(initial);
			setError(null);
			setAccountId(initial.accountId ?? "");
			setDatabaseId(initial.databaseId ?? "");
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

	const configure = async (event: FormEvent) => {
		event.preventDefault();
		setBusy(true);
		try {
			const result = await configureBackup({ accountId: accountId.trim(), databaseId: databaseId.trim(), token: token.trim() || undefined });
			setStatus(result);
			setToken("");
			versionsSyncKeyRef.current = versionsSyncKey(result);
			toast.success("备份配置已保存，即将开始后台同步");
			void loadVersions();
		} catch (cause) { toast.error(cause instanceof Error ? cause.message : "保存备份配置失败"); }
		finally { setBusy(false); }
	};

	const startBackup = async () => {
		setBusy(true);
		try { await runBackup(); toast.success("备份任务已开始"); await refresh(false); }
		catch (cause) { toast.error(cause instanceof Error ? cause.message : "无法启动备份"); }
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

	return <div className="space-y-4">
		<Card>
			<CardHeader className="pb-3"><div className="flex flex-wrap items-start justify-between gap-3"><div><CardTitle className="flex items-center gap-2 text-base"><Database className="h-4 w-4 text-design-textSecondary" />备份状态</CardTitle><CardDescription className="mt-1">本地数据变更后自动同步，每天北京时间 00:00 保留版本。</CardDescription></div><Button size="sm" onClick={() => void startBackup()} disabled={!status?.configured || status.running || busy}>立即备份</Button></div></CardHeader>
			<CardContent className="space-y-3 text-sm">
				{error ? <p role="alert" className="text-red-600">{error}</p> : null}
				{status ? <div className="grid gap-2 text-design-textSecondary sm:grid-cols-2"><p>状态：{status.running ? "进行中" : status.pending ? "等待同步" : status.configured ? "已同步" : "未配置"}</p><p>最近成功：{formatTime(status.lastSuccess)}</p><p>数据时间：{formatTime(status.lastSnapshotAt)}</p><p>每日备份：{status.lastDaily ?? "尚无"}</p><p>云端数据库：{status.cloudBytes == null ? "容量未知" : `${(status.cloudBytes / 1000000).toFixed(1)} MB / 500 MB`}</p></div> : <p className="text-design-neutral">正在读取备份状态…</p>}
				{status?.progress ? <p>处理进度：{stageLabels[status.progress.stage] ?? status.progress.stage} {status.progress.completed}/{status.progress.total}</p> : null}
				{status?.lastError ? <p role="alert" className="text-red-600">{status.lastError}</p> : null}
				{status?.cloudBytes != null && status.cloudBytes >= 400000000 ? <p className="text-amber-700">云端数据库容量接近免费套餐上限，请检查空间。</p> : null}
			</CardContent>
		</Card>
		<Card>
			<CardHeader className="pb-3"><CardTitle className="text-base">Cloudflare 备份配置</CardTitle><CardDescription>Token 保存在服务器配置中。</CardDescription></CardHeader>
			<CardContent><form className="grid gap-3" onSubmit={(event) => void configure(event)}>
				<div className="grid gap-3 md:grid-cols-2"><div className="space-y-1.5"><Label htmlFor="backup-account">Cloudflare 账号 ID</Label><Input id="backup-account" value={accountId} onChange={(event) => setAccountId(event.target.value)} placeholder="可在 Cloudflare 账户主页查看" required /></div><div className="space-y-1.5"><Label htmlFor="backup-database">D1 数据库 ID</Label><Input id="backup-database" value={databaseId} onChange={(event) => setDatabaseId(event.target.value)} required /></div></div>
				<div className="space-y-1.5"><Label htmlFor="backup-token">Cloudflare API Token</Label><Input id="backup-token" type="password" value={token} onChange={(event) => setToken(event.target.value)} placeholder={status?.configured ? "留空以保留当前 Token" : "输入具有 D1 写入权限的 Token"} autoComplete="off" required={!status?.configured} /></div>
				<div><Button type="submit" size="sm" disabled={busy || status?.running}>保存配置</Button></div>
			</form></CardContent>
		</Card>
		<Card>
			<CardHeader className="pb-3"><CardTitle className="flex items-center gap-2 text-base"><ShieldCheck className="h-4 w-4 text-design-textSecondary" />恢复版本</CardTitle><CardDescription>每日版本保留 30 天。恢复前会校验数据并保留服务器本地回滚副本。</CardDescription></CardHeader>
			<CardContent className="space-y-3">
				{versionsError ? <p role="alert" className="text-sm text-red-600">{versionsError}</p> : null}
				{versions.length ? <div className="divide-y divide-design-border">{versions.map((version) => <div key={version.id} className="flex flex-wrap items-center justify-between gap-3 py-3"><div><p className="text-sm font-medium">{kindLabels[version.kind] ?? version.kind}</p><p className="text-xs text-design-textSecondary">{formatTime(version.createdAt)}</p></div><div className="flex gap-2"><Button variant="outline" size="sm" disabled={busy || status?.running} onClick={() => void verify(version)}>校验</Button><Button variant="outline" size="sm" disabled={busy || status?.running} onClick={() => setRestoreVersion(version)}>恢复</Button></div></div>)}</div> : loadingVersions ? <p className="text-sm text-design-textSecondary">正在加载版本列表…</p> : <p className="text-sm text-design-textSecondary">暂无可恢复版本。</p>}
				<Button variant="ghost" size="sm" onClick={() => void refresh(true)} disabled={busy || loadingVersions}><RefreshCw className="mr-1 h-3.5 w-3.5" />刷新</Button>
			</CardContent>
		</Card>
		<ConfirmDialog open={Boolean(restoreVersion)} onOpenChange={(open) => { if (!open) setRestoreVersion(null); }} title="恢复备份" description={`将服务器数据恢复到 ${formatTime(restoreVersion?.createdAt)}。当前数据会先保存为本地回滚副本。`} confirmLabel="确认恢复" variant="destructive" isLoading={busy} onConfirm={() => void restore()} />
	</div>;
}
