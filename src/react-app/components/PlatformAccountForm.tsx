import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import QRCode from "qrcode";
import {
	createXiaohongshuQrCode,
	pollXiaohongshuQrStatus,
	type PlatformAccount,
	type PlatformType,
} from "@/react-app/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
	VISIBLE_PUBLISHABLE_PLATFORMS,
	isPublishablePlatform,
} from "@/shared/platform-settings";
import { PlatformLogo } from "@/react-app/components/PlatformBrand";
import { getPlatformDisplayName } from "@/react-app/components/platform-brand-data";
import type { PlatformPublishSettingsMap, PublishablePlatformType } from "@/shared/types";
import { isWechatFamilyPlatform, isXiaohongshuPlatform } from "@/shared/platform-settings";
import { CheckCircle2, Eye, EyeOff, KeyRound, Loader2, QrCode, RefreshCw, Shield, ShieldCheck, ShieldX } from "lucide-react";

const platformOptions: { value: PublishablePlatformType; label: string }[] = VISIBLE_PUBLISHABLE_PLATFORMS.map((platform) => ({
	value: platform,
	label: getPlatformDisplayName(platform),
}));

interface PlatformAccountFormProps {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	account?: PlatformAccount | null;
	onSave: (data: PlatformAccountFormPayload) => Promise<boolean>;
	onVerify?: (accountId: string) => Promise<void>;
	platformSettings?: PlatformPublishSettingsMap;
}

type PlatformAccountFormPayload = {
	platform: PlatformType;
	authToken?: string;
	appId?: string;
	appSecret?: string;
	baseUrl?: string;
	adminToken?: string;
	author?: string;
	description?: string;
};

function parseWechatCredentialFromToken(authToken?: string | null): { appId: string; appSecret: string } | null {
	if (!authToken?.trim()) return null;

	const raw = authToken.trim();
	try {
		const parsed = JSON.parse(raw) as Record<string, unknown>;
		const appId = typeof parsed.appId === "string"
			? parsed.appId.trim()
			: (typeof parsed.appid === "string" ? parsed.appid.trim() : "");
		const appSecret = typeof parsed.appSecret === "string"
			? parsed.appSecret.trim()
			: (typeof parsed.appsecret === "string" ? parsed.appsecret.trim() : "");
		if (appId && appSecret) {
			return { appId, appSecret };
		}
	} catch {
		// ignore json parse errors, continue fallback parsing
	}

	const lines = raw
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter(Boolean);
	if (lines.length >= 2 && /^wx[a-zA-Z0-9_-]{8,}$/.test(lines[0])) {
		return {
			appId: lines[0],
			appSecret: lines[1],
		};
	}

	return null;
}

function parseWebsiteCredentialFromToken(authToken?: string | null): { baseUrl: string; adminToken: string; author: string } | null {
	if (!authToken?.trim()) return null;
	try {
		const parsed = JSON.parse(authToken.trim()) as Record<string, unknown>;
		const baseUrl = typeof parsed.baseUrl === "string" ? parsed.baseUrl.trim() : "";
		const adminToken = typeof parsed.adminToken === "string"
			? parsed.adminToken.trim()
			: (typeof parsed.token === "string" ? parsed.token.trim() : "");
		const author = typeof parsed.author === "string" ? parsed.author.trim() : "ErpanOmer";
		if (baseUrl && adminToken) {
			return { baseUrl, adminToken, author };
		}
	} catch {
		return null;
	}
	return null;
}

function isPlatformDisabled(platform: PlatformType, settings?: PlatformPublishSettingsMap): boolean {
	return isPublishablePlatform(platform) && settings?.[platform]?.enabled === false;
}

export function PlatformAccountForm({
	open,
	onOpenChange,
	account,
	onSave,
	onVerify,
	platformSettings,
}: PlatformAccountFormProps) {
	const [formData, setFormData] = useState({
		platform: "" as PlatformType,
		authToken: "",
		appId: "",
		appSecret: "",
		baseUrl: "http://localhost:4321",
		adminToken: "",
		author: "ErpanOmer",
		description: "",
	});
	const [showAuthToken, setShowAuthToken] = useState(false);
	const [showAppSecret, setShowAppSecret] = useState(false);
	const [saving, setSaving] = useState(false);
	const [verifying, setVerifying] = useState(false);
	const [formError, setFormError] = useState("");
	const [xhsAuthMode, setXhsAuthMode] = useState<"qrcode" | "cookie">("qrcode");
	const [qrLoading, setQrLoading] = useState(false);
	const [qrSessionId, setQrSessionId] = useState<string | null>(null);
	const [qrImageDataUrl, setQrImageDataUrl] = useState<string | null>(null);
	const [qrStatus, setQrStatus] = useState<"idle" | "waiting" | "scanned" | "confirmed" | "expired" | "error">("idle");
	const [qrMessage, setQrMessage] = useState("");
	const [qrAccountInfo, setQrAccountInfo] = useState<{ id: string; name: string; avatar?: string } | null>(null);
	const qrPollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

	const isEditing = !!account;
	const readOnly = Boolean(account && isPlatformDisabled(account.platform, platformSettings));
	const isPlatformLocked = isEditing || readOnly;
	const isWechatPlatform = isWechatFamilyPlatform(formData.platform);
	const isWebsitePlatform = formData.platform === "website";
	const isXiaohongshu = isXiaohongshuPlatform(formData.platform);
	const enabledPlatformOptions = useMemo(
		() => platformOptions.filter((option) => platformSettings?.[option.value]?.enabled !== false),
		[platformSettings],
	);

	useEffect(() => {
		if (!open) return;

		if (account) {
			const parsedWechatCredential = isWechatFamilyPlatform(account.platform)
				? parseWechatCredentialFromToken(account.authToken)
				: null;
			const parsedWebsiteCredential = account.platform === "website"
				? parseWebsiteCredentialFromToken(account.authToken)
				: null;

			setFormData({
				platform: account.platform,
				authToken: account.authToken ?? "",
				appId: parsedWechatCredential?.appId ?? "",
				appSecret: parsedWechatCredential?.appSecret ?? "",
				baseUrl: parsedWebsiteCredential?.baseUrl ?? "http://localhost:4321",
				adminToken: parsedWebsiteCredential?.adminToken ?? "",
				author: parsedWebsiteCredential?.author ?? "ErpanOmer",
				description: account.description ?? "",
			});
		} else {
			setFormData({
				platform: "" as PlatformType,
				authToken: "",
				appId: "",
				appSecret: "",
				baseUrl: "http://localhost:4321",
				adminToken: "",
				author: "ErpanOmer",
				description: "",
			});
		}

		setFormError("");
		setXhsAuthMode("qrcode");
		setQrSessionId(null);
		setQrImageDataUrl(null);
		setQrStatus("idle");
		setQrMessage("");
		setQrAccountInfo(null);
	}, [account, open]);

	const clearQrPollTimer = useCallback(() => {
		if (qrPollTimerRef.current) {
			clearTimeout(qrPollTimerRef.current);
			qrPollTimerRef.current = null;
		}
	}, []);

	const handleGenerateXhsQr = useCallback(async () => {
		if (readOnly) return;
		clearQrPollTimer();
		setQrLoading(true);
		setQrStatus("idle");
		setQrMessage("正在生成小红书登录二维码...");
		setQrAccountInfo(null);
		setFormError("");
		try {
			const session = await createXiaohongshuQrCode();
			const dataUrl = session.qrImageDataUrl
				? session.qrImageDataUrl
				: await QRCode.toDataURL(session.url, {
					width: 208,
					margin: 2,
					color: { dark: "#0A0A0A", light: "#FFFFFF" },
				});
			setQrSessionId(session.sessionId);
			setQrImageDataUrl(dataUrl);
			setQrStatus("waiting");
			setQrMessage("请打开小红书 App 扫一扫");
		} catch (error) {
			setQrSessionId(null);
			setQrImageDataUrl(null);
			setQrStatus("error");
			setQrMessage(error instanceof Error ? error.message : "生成二维码失败，请重试或切换手动粘贴 Cookie");
		} finally {
			setQrLoading(false);
		}
	}, [clearQrPollTimer, readOnly]);

	useEffect(() => {
		if (!open || !isXiaohongshu || xhsAuthMode !== "qrcode" || !qrSessionId) {
			clearQrPollTimer();
			return;
		}
		if (qrStatus !== "waiting" && qrStatus !== "scanned") {
			clearQrPollTimer();
			return;
		}

		let cancelled = false;
		const controller = new AbortController();

		const pollOnce = async () => {
			try {
				const result = await pollXiaohongshuQrStatus(qrSessionId, controller.signal);
				if (cancelled) return;

				if (result.status === "confirmed" && result.authToken) {
					setQrStatus("confirmed");
					setQrMessage(result.message || "扫码登录成功");
					setQrAccountInfo(result.accountInfo ?? null);
					setFormData((prev) => ({
						...prev,
						authToken: result.authToken ?? prev.authToken,
						description: prev.description || (result.accountInfo?.name ? `小红书账号：${result.accountInfo.name}` : prev.description),
					}));
					return;
				}

				if (result.status === "expired") {
					setQrStatus("expired");
					setQrMessage(result.message || "二维码已过期，请刷新重试");
					return;
				}

				setQrStatus(result.status === "scanned" ? "scanned" : "waiting");
				setQrMessage(result.message);
				qrPollTimerRef.current = setTimeout(() => void pollOnce(), 3000);
			} catch (error) {
				if (cancelled || (error instanceof DOMException && error.name === "AbortError")) return;
				setQrStatus("error");
				setQrMessage(error instanceof Error ? error.message : "轮询扫码状态失败，请刷新二维码或改用手动 Cookie");
			}
		};

		qrPollTimerRef.current = setTimeout(() => void pollOnce(), 3000);

		return () => {
			cancelled = true;
			controller.abort();
			clearQrPollTimer();
		};
	}, [clearQrPollTimer, isXiaohongshu, open, qrSessionId, qrStatus, xhsAuthMode]);

	const buildPayload = (): PlatformAccountFormPayload | null => {
		if (!formData.platform) return null;
		if (isPlatformDisabled(formData.platform, platformSettings)) {
			setFormError("该平台已在设置中禁用，账号配置只能查看或删除。");
			return null;
		}

		setFormError("");
		const payload: PlatformAccountFormPayload = {
			platform: formData.platform,
			description: formData.description.trim() || undefined,
		};

		if (isWechatPlatform) {
			const appId = formData.appId.trim();
			const appSecret = formData.appSecret.trim();
			const authToken = formData.authToken.trim();

			if (appId && appSecret) {
				payload.appId = appId;
				payload.appSecret = appSecret;
			}
			if (authToken) {
				payload.authToken = authToken;
			}

			if (!payload.appId && !payload.authToken) {
				setFormError("公众号账号请填写 appId + appSecret，或提供兼容 authToken。");
				return null;
			}
		} else if (isWebsitePlatform) {
			const baseUrl = formData.baseUrl.trim();
			const adminToken = formData.adminToken.trim();
			const author = formData.author.trim();
			const authToken = formData.authToken.trim();

			if (baseUrl && adminToken) {
				payload.baseUrl = baseUrl;
				payload.adminToken = adminToken;
				payload.author = author || "ErpanOmer";
			}
			if (authToken) {
				payload.authToken = authToken;
			}

			if (!payload.baseUrl && !payload.authToken) {
				setFormError("个人网站请填写站点地址 + Admin Token，或提供兼容 JSON 凭证。");
				return null;
			}
		} else {
			payload.authToken = formData.authToken.trim() || undefined;
			if (!payload.authToken) {
				setFormError("请填写平台认证凭证。");
				return null;
			}
		}

		return payload;
	};

	const handleSubmit = async (event: FormEvent) => {
		event.preventDefault();
		if (!formData.platform || saving || readOnly) return;

		const payload = buildPayload();
		if (!payload) return;

		setSaving(true);
		try {
			const success = await onSave(payload);
			if (success) {
				onOpenChange(false);
			}
		} finally {
			setSaving(false);
		}
	};

	const handleVerify = async () => {
		if (!account || readOnly) return;
		setVerifying(true);
		try {
			const payload = buildPayload();
			if (!payload) return;
			const saved = await onSave(payload);
			if (!saved) return;
			await onVerify?.(account.id);
		} finally {
			setVerifying(false);
		}
	};

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="sm:max-w-lg">
				<DialogHeader>
					<DialogTitle>{readOnly ? "查看账号配置" : isEditing ? "编辑账号配置" : "新增平台账号"}</DialogTitle>
					{readOnly ? (
						<DialogDescription>该平台已在全局设置中禁用，账号信息进入只读模式；你仍然可以删除这个账号。</DialogDescription>
					) : null}
				</DialogHeader>

				<form onSubmit={handleSubmit} className="space-y-4">
					<div className="space-y-2">
						<Label>平台</Label>
						<div className="grid grid-cols-5 gap-2">
							{(account && isPublishablePlatform(account.platform)
								? platformOptions.filter((option) => option.value === account.platform)
								: enabledPlatformOptions
							).map((option) => (
								<button
									key={option.value}
									type="button"
									disabled={isPlatformLocked}
									onClick={() => setFormData((prev) => ({ ...prev, platform: option.value }))}
									className={`flex flex-col items-center gap-1 rounded-lg border p-3 transition-all ${
										formData.platform === option.value
											? "border-brand-500 bg-brand-50 text-brand-700"
											: "border-design-border hover:border-brand-200 hover:bg-brand-50/40"
									} ${isPlatformLocked ? "cursor-not-allowed opacity-60" : "cursor-pointer"}`}
								>
									<PlatformLogo platform={option.value} size="sm" className="ring-0 shadow-none" />
									<span className="text-[12px] font-medium">{option.label}</span>
								</button>
							))}
						</div>
						{!isEditing && enabledPlatformOptions.length === 0 ? (
							<p className="text-[12px] text-amber-600">所有平台都已禁用，请先到设置中启用至少一个平台。</p>
						) : null}
						{formData.platform === "wechat" && !isEditing ? (
							<p className="text-[12px] text-design-textSecondary">新账号建议选择「公众号V2」：微信 API 经固定出口 IP 服务器转发，不受本机/部署环境 IP 变动影响。</p>
						) : null}
						{formData.platform === "wechat_v2" ? (
							<p className="text-[12px] text-design-textSecondary">微信 API 经固定出口服务器转发（接入域名 wechat-static-ip.nurverse.com），公众平台 IP 白名单需保留 192.9.132.160。</p>
						) : null}
					</div>

					{isWechatPlatform ? (
						<>
							<div className="space-y-2">
								<Label htmlFor="wechatAppId">AppID</Label>
								<Input
									id="wechatAppId"
									value={formData.appId}
									onChange={(event) => setFormData((prev) => ({ ...prev, appId: event.target.value }))}
									placeholder="例如: wx17a5eee31cf8394c"
									className="font-mono text-[13px]"
									disabled={readOnly}
								/>
							</div>

							<div className="space-y-2">
								<div className="flex items-center justify-between">
									<Label htmlFor="wechatAppSecret">AppSecret</Label>
									<button
										type="button"
										onClick={() => setShowAppSecret((prev) => !prev)}
										className="flex items-center gap-1 text-[12px] text-design-neutral hover:text-design-textSecondary"
									>
										{showAppSecret ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
										{showAppSecret ? "隐藏" : "显示"}
									</button>
								</div>
								<Input
									id="wechatAppSecret"
									type={showAppSecret ? "text" : "password"}
									value={formData.appSecret}
									onChange={(event) => setFormData((prev) => ({ ...prev, appSecret: event.target.value }))}
									placeholder="输入公众号 appSecret"
									className="font-mono text-[13px]"
									disabled={readOnly}
								/>
								<p className="text-[13px] text-design-textSecondary">推荐使用 appId + appSecret 接入微信官方 API。</p>
							</div>

							<div className="space-y-2 rounded-lg border border-design-border bg-design-background p-3">
								<div className="flex items-center justify-between">
									<Label htmlFor="authToken">兼容模式 authToken（可选）</Label>
									<button
										type="button"
										onClick={() => setShowAuthToken((prev) => !prev)}
										className="flex items-center gap-1 text-[12px] text-design-neutral hover:text-design-textSecondary"
									>
										{showAuthToken ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
										{showAuthToken ? "隐藏" : "显示"}
									</button>
								</div>
								{showAuthToken ? (
									<Textarea
										id="authToken"
										value={formData.authToken}
										onChange={(event) => setFormData((prev) => ({ ...prev, authToken: event.target.value }))}
										placeholder="可选：JSON 或旧凭证内容"
										className="min-h-[90px] font-mono text-[13px] leading-5"
										disabled={readOnly}
									/>
								) : (
									<Input
										id="authToken"
										type="password"
										value={formData.authToken}
										onChange={(event) => setFormData((prev) => ({ ...prev, authToken: event.target.value }))}
										placeholder="可选：兼容模式凭证"
										className="font-mono text-[13px]"
										disabled={readOnly}
									/>
								)}
							</div>
						</>
					) : isWebsitePlatform ? (
						<>
							<div className="grid grid-cols-1 gap-3 sm:grid-cols-[1.4fr_0.8fr]">
								<div className="space-y-2">
									<Label htmlFor="websiteBaseUrl">站点地址</Label>
									<Input
										id="websiteBaseUrl"
										value={formData.baseUrl}
										onChange={(event) => setFormData((prev) => ({ ...prev, baseUrl: event.target.value }))}
										placeholder="http://localhost:4321 或 https://erpanomer.nurverse.com"
										className="font-mono text-[13px]"
										disabled={readOnly}
									/>
								</div>
								<div className="space-y-2">
									<Label htmlFor="websiteAuthor">作者</Label>
									<Input
										id="websiteAuthor"
										value={formData.author}
										onChange={(event) => setFormData((prev) => ({ ...prev, author: event.target.value }))}
										placeholder="ErpanOmer"
										disabled={readOnly}
									/>
								</div>
							</div>

							<div className="space-y-2">
								<div className="flex items-center justify-between">
									<Label htmlFor="websiteAdminToken">Admin Token</Label>
									<button
										type="button"
										onClick={() => setShowAuthToken((prev) => !prev)}
										className="flex items-center gap-1 text-[12px] text-design-neutral hover:text-design-textSecondary"
									>
										{showAuthToken ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
										{showAuthToken ? "隐藏" : "显示"}
									</button>
								</div>
								<Input
									id="websiteAdminToken"
									type={showAuthToken ? "text" : "password"}
									value={formData.adminToken}
									onChange={(event) => setFormData((prev) => ({ ...prev, adminToken: event.target.value }))}
									placeholder="个人站 WEBSITE_ADMIN_TOKEN"
									className="font-mono text-[13px]"
									disabled={readOnly}
								/>
								<p className="text-[13px] text-design-textSecondary">本地测试可使用个人站约定的 dev token；线上使用 Cloudflare secret 中的 WEBSITE_ADMIN_TOKEN。</p>
							</div>

							<div className="space-y-2 rounded-lg border border-design-border bg-design-background p-3">
								<div className="flex items-center justify-between">
									<Label htmlFor="authToken">兼容模式 JSON 凭证（可选）</Label>
									<button
										type="button"
										onClick={() => setShowAuthToken((prev) => !prev)}
										className="flex items-center gap-1 text-[12px] text-design-neutral hover:text-design-textSecondary"
									>
										{showAuthToken ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
										{showAuthToken ? "隐藏" : "显示"}
									</button>
								</div>
								{showAuthToken ? (
									<Textarea
										id="authToken"
										value={formData.authToken}
										onChange={(event) => setFormData((prev) => ({ ...prev, authToken: event.target.value }))}
										placeholder='{"baseUrl":"http://localhost:4321","adminToken":"dev-website-admin-token","author":"ErpanOmer"}'
										className="min-h-[90px] font-mono text-[13px] leading-5"
										disabled={readOnly}
									/>
								) : (
									<Input
										id="authToken"
										type="password"
										value={formData.authToken}
										onChange={(event) => setFormData((prev) => ({ ...prev, authToken: event.target.value }))}
										placeholder="可选：兼容 JSON 凭证"
										className="font-mono text-[13px]"
										disabled={readOnly}
									/>
								)}
							</div>
						</>
					) : isXiaohongshu ? (
						<div className="space-y-3">
							<div className="grid grid-cols-2 gap-1.5 rounded-lg border border-design-border bg-design-background p-1">
								<button
									type="button"
									onClick={() => setXhsAuthMode("qrcode")}
									className={`flex items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-[13px] font-medium transition-colors ${
										xhsAuthMode === "qrcode"
											? "bg-white text-brand-600 shadow-sm"
											: "text-design-textSecondary hover:text-design-text"
									}`}
								>
									<QrCode className="h-3.5 w-3.5" />
									扫码登录
								</button>
								<button
									type="button"
									onClick={() => setXhsAuthMode("cookie")}
									className={`flex items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-[13px] font-medium transition-colors ${
										xhsAuthMode === "cookie"
											? "bg-white text-brand-600 shadow-sm"
											: "text-design-textSecondary hover:text-design-text"
									}`}
								>
									<KeyRound className="h-3.5 w-3.5" />
									手动 Cookie
								</button>
							</div>

							{xhsAuthMode === "qrcode" ? (
								<div className="rounded-lg border border-design-border bg-design-background p-4">
									<div className="flex flex-col items-center gap-3 text-center">
										{qrImageDataUrl ? (
											<div className="relative rounded-xl border border-design-border bg-white p-2.5">
												<img
													src={qrImageDataUrl}
													alt="小红书扫码登录二维码"
													className={`h-48 w-48 ${qrStatus === "expired" ? "opacity-30" : ""}`}
												/>
												{qrStatus === "confirmed" ? (
													<div className="absolute inset-0 flex flex-col items-center justify-center rounded-xl bg-white/90 text-emerald-600">
														<CheckCircle2 className="h-10 w-10" />
														<span className="mt-1.5 text-[13px] font-semibold">扫码登录成功</span>
													</div>
												) : null}
											</div>
										) : (
											<div className="flex h-48 w-48 flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-design-border bg-white px-4 text-center">
												<QrCode className="h-8 w-8 text-design-neutral" />
												<span className="text-[12px] text-design-textSecondary">
													点击下方按钮生成小红书登录二维码
												</span>
											</div>
										)}

										{qrAccountInfo && qrStatus === "confirmed" ? (
											<div className="flex items-center gap-2 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-[12px] text-emerald-700">
												{qrAccountInfo.avatar ? (
													<img src={qrAccountInfo.avatar} alt="" className="h-5 w-5 rounded-full object-cover" referrerPolicy="no-referrer" />
												) : null}
												<span>已获取「{qrAccountInfo.name}」登录凭证，请点击下方保存</span>
											</div>
										) : qrMessage ? (
											<p
												className={`text-[12px] ${
													qrStatus === "error" || qrStatus === "expired"
														? "text-rose-600"
														: qrStatus === "scanned"
															? "text-brand-600 font-medium"
															: "text-design-textSecondary"
												}`}
											>
												{qrMessage}
											</p>
										) : null}

										<Button
											type="button"
											variant="outline"
											size="sm"
											onClick={() => void handleGenerateXhsQr()}
											disabled={qrLoading || readOnly}
											className="gap-1.5 bg-white"
										>
											{qrLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
											{qrImageDataUrl ? "刷新二维码" : "生成登录二维码"}
										</Button>

										<p className="text-[11px] leading-5 text-design-neutral">
											小红书网页端单端互斥：扫码登录后请勿在其他浏览器重复登录同一账号的网页版，否则此处登录态会被踢出。
										</p>
									</div>
								</div>
							) : (
								<div className="space-y-2">
									<div className="flex items-center justify-between">
										<Label htmlFor="authToken">小红书 Cookie / JSON 凭证</Label>
										<button
											type="button"
											onClick={() => setShowAuthToken((prev) => !prev)}
											className="flex items-center gap-1 text-[12px] text-design-neutral hover:text-design-textSecondary"
										>
											{showAuthToken ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
											{showAuthToken ? "隐藏" : "显示"}
										</button>
									</div>
									{showAuthToken ? (
										<Textarea
											id="authToken"
											value={formData.authToken}
											onChange={(event) => setFormData((prev) => ({ ...prev, authToken: event.target.value }))}
											placeholder="a1=...; web_session=...;（或粘贴扫码生成的 JSON 凭证）"
											className="min-h-[100px] font-mono text-[13px] leading-5"
											disabled={readOnly}
										/>
									) : (
										<Input
											id="authToken"
											type="password"
											value={formData.authToken}
											onChange={(event) => setFormData((prev) => ({ ...prev, authToken: event.target.value }))}
											placeholder="a1=...; web_session=..."
											className="font-mono text-[13px]"
											disabled={readOnly}
										/>
									)}
									<p className="text-[12px] text-design-textSecondary">
										从 creator.xiaohongshu.com 或 xiaohongshu.com 浏览器 DevTools 复制包含 a1 和 web_session 的 Cookie。
									</p>
								</div>
							)}
						</div>
					) : (
						<div className="space-y-2">
							<div className="flex items-center justify-between">
								<Label htmlFor="authToken">认证凭证</Label>
								<button
									type="button"
									onClick={() => setShowAuthToken((prev) => !prev)}
									className="flex items-center gap-1 text-[12px] text-design-neutral hover:text-design-textSecondary"
								>
									{showAuthToken ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
									{showAuthToken ? "隐藏" : "显示"}
								</button>
							</div>

							{showAuthToken ? (
								<Textarea
									id="authToken"
									value={formData.authToken}
									onChange={(event) => setFormData((prev) => ({ ...prev, authToken: event.target.value }))}
									placeholder="输入平台认证凭证"
									className="min-h-[100px] font-mono text-[13px] leading-5"
									disabled={readOnly}
								/>
							) : (
								<Input
									id="authToken"
									type="password"
									value={formData.authToken}
									onChange={(event) => setFormData((prev) => ({ ...prev, authToken: event.target.value }))}
									placeholder="输入平台认证凭证"
									className="font-mono text-[13px]"
									disabled={readOnly}
								/>
							)}

							<p className="text-[13px] text-design-textSecondary">不同平台认证方式不同，请粘贴可用的登录态凭证。</p>
						</div>
					)}

					<div className="space-y-2">
						<Label htmlFor="description">备注（可选）</Label>
						<Textarea
							id="description"
							value={formData.description}
							onChange={(event) => setFormData((prev) => ({ ...prev, description: event.target.value }))}
							placeholder="例如：主账号、测试账号、备用账号"
							className="min-h-[60px]"
							disabled={readOnly}
						/>
					</div>

					{formError ? <p className="text-[13px] text-rose-500">{formError}</p> : null}

					{isEditing && account && (
						<div className="rounded-lg border border-design-border bg-design-background p-3">
							<div className="flex items-center justify-between">
								<div className="flex items-center gap-2">
									{account.isVerified ? (
										<ShieldCheck className="h-5 w-5 text-emerald-600" />
									) : (
										<ShieldX className="h-5 w-5 text-design-neutral" />
									)}
									<div>
										<p className="text-[13px] font-medium text-design-text">{account.isVerified ? "已验证" : "未验证"}</p>
										<p className="text-[12px] text-design-textSecondary">
											{readOnly
												? "平台已禁用，暂不允许重新验证。"
												: account.lastVerifiedAt
													? `上次验证: ${new Date(account.lastVerifiedAt).toLocaleString("zh-CN")}`
													: "建议保存后执行一次账号验证。"}
										</p>
									</div>
								</div>
								<Button type="button" variant="outline" size="sm" onClick={handleVerify} disabled={verifying || readOnly} className="gap-1">
									{verifying ? <Loader2 className="h-4 w-4 animate-spin" /> : <Shield className="h-4 w-4" />}
									{verifying ? "验证中..." : "立即验证"}
								</Button>
							</div>
						</div>
					)}

					<div className="flex justify-end gap-2 pt-2">
						<Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
							{readOnly ? "关闭" : "取消"}
						</Button>
						{!readOnly && (
							<Button type="submit" variant="gradient" disabled={!formData.platform || saving || enabledPlatformOptions.length === 0}>
								{saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
								{isEditing ? "保存修改" : "添加账号"}
							</Button>
						)}
					</div>
				</form>
			</DialogContent>
		</Dialog>
	);
}
