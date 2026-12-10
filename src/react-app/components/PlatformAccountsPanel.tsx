import { useCallback, useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { toast } from "sonner";
import {
  createPlatformAccount,
  deletePlatformAccount,
  getAccountStatistics,
  getPlatformAccount,
  getPlatformAccounts,
  getPlatformPublishSettings,
  getPublications,
  updatePlatformAccount,
  verifyPlatformAccount,
  type PlatformAccount,
  type PlatformType,
} from "@/react-app/api";
import type { AccountStatistics, ArticlePublication } from "@/react-app/types/publications";
import { AccountsInsightsCharts } from "./AccountsInsightsCharts";
import { PlatformAccountForm } from "./PlatformAccountForm";
import { PlatformAccountList } from "./PlatformAccountList";
import { getVerifyStaleDays } from "@/react-app/utils/account-health";
import { buildAccountAnalytics } from "@/react-app/utils/publish-analytics";
import { Loader2, Plus, ShieldCheck, User } from "lucide-react";
import { SectionCard } from "@/react-app/components/SectionCard";
import {
  VISIBLE_PUBLISHABLE_PLATFORMS,
  isHiddenUiPlatform,
  isPublishablePlatform,
  normalizePlatformPublishSettings,
} from "@/shared/platform-settings";
import { PlatformLogo } from "@/react-app/components/PlatformBrand";
import { getPlatformDisplayName } from "@/react-app/components/platform-brand-data";
import type { PlatformPublishSettingsMap } from "@/shared/types";

const platformFilters: { value: PlatformType | "all"; label: string }[] = [
  { value: "all", label: "全部" },
  ...VISIBLE_PUBLISHABLE_PLATFORMS.map((platform) => ({
    value: platform,
    label: getPlatformDisplayName(platform),
  })),
];

export function PlatformAccountsPanel() {
  const [accounts, setAccounts] = useState<PlatformAccount[]>([]);
  const [accountStats, setAccountStats] = useState<AccountStatistics[]>([]);
  const [publications, setPublications] = useState<ArticlePublication[]>([]);
  const [platformSettings, setPlatformSettings] = useState<PlatformPublishSettingsMap>(() => normalizePlatformPublishSettings());
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<PlatformType | "all">("all");
  const [formOpen, setFormOpen] = useState(false);
  const [editingAccount, setEditingAccount] = useState<PlatformAccount | null>(null);
  const [batchVerifying, setBatchVerifying] = useState(false);
  const [confirmDialog, setConfirmDialog] = useState<{
    open: boolean;
    title: string;
    description: string;
    onConfirm: () => void;
    isLoading?: boolean;
  }>({
    open: false,
    title: "",
    description: "",
    onConfirm: () => {},
  });

  const fetchAccounts = useCallback(async () => {
    setLoading(true);
    try {
      const [data, settings, stats, pubs] = await Promise.all([
        getPlatformAccounts(),
        getPlatformPublishSettings(),
        getAccountStatistics().catch(() => [] as AccountStatistics[]),
        getPublications().catch(() => [] as ArticlePublication[]),
      ]);
      const visibleAccounts = data.filter((item) => !isHiddenUiPlatform(item.platform));
      const visibleAccountIds = new Set(visibleAccounts.map((item) => item.id));
      setAccounts(visibleAccounts);
      setPlatformSettings(normalizePlatformPublishSettings(settings));
      setAccountStats(stats.filter((item) => visibleAccountIds.has(item.accountId)));
      setPublications(pubs.filter((item) => !isHiddenUiPlatform(item.platform)));
    } catch (error) {
      console.error("获取平台账号失败", error);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchAccounts();
  }, [fetchAccounts]);

  useEffect(() => {
    const handleSettingsUpdated = (event: Event) => {
      const custom = event as CustomEvent<PlatformPublishSettingsMap>;
      setPlatformSettings(normalizePlatformPublishSettings(custom.detail));
    };
    window.addEventListener("platform-publish-settings-updated", handleSettingsUpdated);
    return () => window.removeEventListener("platform-publish-settings-updated", handleSettingsUpdated);
  }, []);

  const handleCreate = async (data: {
    platform: PlatformType;
    authToken?: string;
    appId?: string;
    appSecret?: string;
    baseUrl?: string;
    adminToken?: string;
    author?: string;
    description?: string;
  }) => {
    try {
      if (!isPublishablePlatform(data.platform) || platformSettings[data.platform]?.enabled === false) {
        toast.error("该平台已在设置中禁用，不能新增账号");
        return false;
      }
      await createPlatformAccount(data);
      toast.success("账号添加成功");
      await fetchAccounts();
      return true;
    } catch (error) {
      console.error("创建账号失败", error);
      toast.error(error instanceof Error && error.message ? error.message : "创建失败，请稍后重试");
      return false;
    }
  };

  const handleUpdate = async (data: {
    platform: PlatformType;
    authToken?: string;
    appId?: string;
    appSecret?: string;
    baseUrl?: string;
    adminToken?: string;
    author?: string;
    description?: string;
  }) => {
    if (!editingAccount) return false;
    try {
      const updated = await updatePlatformAccount(editingAccount.id, {
        authToken: data.authToken,
        appId: data.appId,
        appSecret: data.appSecret,
        baseUrl: data.baseUrl,
        adminToken: data.adminToken,
        author: data.author,
        description: data.description,
      });
      setEditingAccount(updated);
      toast.success("账号更新成功");
      await fetchAccounts();
      return true;
    } catch (error) {
      console.error("更新账号失败", error);
      toast.error(error instanceof Error && error.message ? error.message : "保存失败，请稍后重试");
      return false;
    }
  };

  const handleVerify = async (accountId: string) => {
    try {
      const result = await verifyPlatformAccount(accountId);
      toast[result.valid ? "success" : "error"](result.message);

      await fetchAccounts();
      if (editingAccount && editingAccount.id === accountId) {
        const updated = await getPlatformAccount(accountId);
        setEditingAccount(updated);
      }
    } catch (error) {
      console.error("验证账号失败", error);
      toast.error("验证失败，请稍后重试");
    }
  };

  const handleDelete = async (account: PlatformAccount) => {
    setConfirmDialog({
      open: true,
      title: "删除平台账号",
      description: "确认删除该平台账号吗？此操作不可撤销。",
      onConfirm: async () => {
        setConfirmDialog((prev) => ({ ...prev, isLoading: true }));
        try {
          await deletePlatformAccount(account.id);
          toast.success("账号已删除");
          setConfirmDialog((prev) => ({ ...prev, open: false, isLoading: false }));
          await fetchAccounts();
        } catch (error) {
          console.error("删除账号失败", error);
          toast.error("删除失败，请稍后重试");
          setConfirmDialog((prev) => ({ ...prev, isLoading: false }));
        }
      },
    });
  };

  const handleToggleActive = async (account: PlatformAccount, nextActive: boolean) => {
    try {
      const updated = await updatePlatformAccount(account.id, { isActive: nextActive });
      setAccounts((prev) => prev.map((item) => (item.id === account.id ? { ...item, isActive: updated.isActive } : item)));
      const name = account.userName || getPlatformDisplayName(account.platform);
      if (!nextActive) {
        toast.success(`已停用「${name}」，该账号不会再出现在发布账号列表`);
        return;
      }
      // Re-enabling must prove the account is actually usable, not just flagged on.
      await toast.promise(verifyPlatformAccount(account.id), {
        loading: `已启用「${name}」，正在验证账号可用性…`,
        success: (result) => result.valid
          ? `「${name}」验证通过，账号可用`
          : `「${name}」验证未通过：${result.message}`,
        error: (error) => `验证请求失败：${error instanceof Error ? error.message : "未知错误"}`,
      });
      await fetchAccounts();
    } catch (error) {
      console.error("更新账号启用状态失败", error);
      toast.error("更新账号状态失败，请稍后重试");
      void fetchAccounts();
    }
  };

  const handleBatchVerify = async () => {
    if (batchVerifying) return;
    const targets = filteredAccounts.filter((item) => item.isActive);
    if (targets.length === 0) {
      toast.info("当前筛选下没有启用中的账号");
      return;
    }

    setBatchVerifying(true);
    const toastId = toast.loading(`开始验证 ${targets.length} 个账号…`);
    const queue = [...targets];
    let passed = 0;
    let failed = 0;

    const runNext = async (): Promise<void> => {
      while (queue.length > 0) {
        const account = queue.shift();
        if (!account) return;
        try {
          const result = await verifyPlatformAccount(account.id);
          if (result.valid) passed += 1; else failed += 1;
        } catch {
          failed += 1;
        }
        const done = targets.length - queue.length;
        toast.loading(`验证中 ${done}/${targets.length}…`, { id: toastId });
      }
    };

    try {
      // Concurrency of 2: fast enough, while staying gentle on platform endpoints.
      await Promise.all([runNext(), runNext()]);
      if (failed === 0) {
        toast.success(`批量验证完成：${passed} 个账号全部可用`, { id: toastId });
      } else {
        toast.warning(`批量验证完成：${passed} 个可用，${failed} 个异常，请检查账号`, { id: toastId });
      }
      await fetchAccounts();
    } finally {
      setBatchVerifying(false);
    }
  };

  const filteredAccounts = useMemo(
    () => (filter === "all" ? accounts : accounts.filter((item) => item.platform === filter)),
    [accounts, filter],
  );

  const accountAnalytics = useMemo(
    () => buildAccountAnalytics(accounts, publications, accountStats),
    [accountStats, accounts, publications],
  );

  const enabledCount = filteredAccounts.filter((item) => item.isActive).length;
  const disabledCount = filteredAccounts.length - enabledCount;
  const unverifiedCount = filteredAccounts.filter((item) => !item.isVerified).length;
  const staleCount = filteredAccounts.filter((item) => getVerifyStaleDays(item) !== null).length;
  const healthSummary = [
    `${filteredAccounts.length} 个账号`,
    `启用 ${enabledCount}`,
    disabledCount > 0 ? `停用 ${disabledCount}` : null,
    unverifiedCount > 0 ? `未验证 ${unverifiedCount}` : null,
    staleCount > 0 ? `超期 ${staleCount}` : null,
  ].filter(Boolean).join(" · ");

  return (
    <div className="space-y-4 page-enter">
      {/* Data visualization */}
      {!loading && accounts.length > 0 ? (
        <AccountsInsightsCharts
          accounts={accounts}
          accountAnalytics={accountAnalytics}
          activeFilter={filter}
        />
      ) : null}

      <SectionCard
        title="平台账号管理"
        description="管理多平台分发所需的认证信息。"
        icon={<User className="h-5 w-5" />}
        action={
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" onClick={handleBatchVerify} disabled={batchVerifying || loading} className="gap-1.5">
              {batchVerifying ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ShieldCheck className="h-3.5 w-3.5" />}
              批量验证
            </Button>
            <Button variant="default" size="sm" onClick={() => setFormOpen(true)} className="gap-1.5">
              <Plus className="h-3.5 w-3.5" />
              新增账号
            </Button>
          </div>
        }
      >
        <div className="space-y-4">
          {/* Filter bar */}
          <div className="flex flex-wrap items-center gap-1.5">
            {platformFilters.map((item) => (
              <button
                key={item.value}
                onClick={() => setFilter(item.value)}
                className={`rounded-md px-2.5 py-1 text-[12px] font-medium transition-all duration-200 ${
                  filter === item.value
                    ? "bg-brand-500 text-white"
                    : "text-design-textSecondary hover:bg-design-background hover:text-design-text"
                }`}
              >
                {item.value !== "all" ? <PlatformLogo platform={item.value} size="xs" className="mr-1 inline-flex ring-0 shadow-none" /> : null}
                {item.label}
              </button>
            ))}
            <span className="ml-auto text-[12px] text-design-neutral">{healthSummary}</span>
          </div>

          {loading ? (
            <div className="flex items-center justify-center rounded-xl border border-dashed border-design-border bg-design-background py-16">
              <Loader2 className="h-6 w-6 animate-spin text-design-neutral" />
            </div>
          ) : (
            <PlatformAccountList
              accounts={filteredAccounts}
              onEdit={(account) => {
                setEditingAccount(account);
                setFormOpen(true);
              }}
              onDelete={handleDelete}
              onToggleActive={handleToggleActive}
              platformSettings={platformSettings}
            />
          )}
        </div>
      </SectionCard>

      <PlatformAccountForm
        open={formOpen}
        onOpenChange={(open) => {
          setFormOpen(open);
          if (!open) setEditingAccount(null);
        }}
        account={editingAccount}
        onSave={editingAccount ? handleUpdate : handleCreate}
        onVerify={handleVerify}
        platformSettings={platformSettings}
      />

      <ConfirmDialog
        open={confirmDialog.open}
        onOpenChange={(open) => setConfirmDialog((prev) => ({ ...prev, open }))}
        title={confirmDialog.title}
        description={confirmDialog.description}
        confirmLabel="确认删除"
        variant="destructive"
        isLoading={confirmDialog.isLoading}
        onConfirm={confirmDialog.onConfirm}
      />
    </div>
  );
}
