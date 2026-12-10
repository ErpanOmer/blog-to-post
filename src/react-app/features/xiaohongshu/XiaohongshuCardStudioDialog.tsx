import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
	CheckCircle2,
	Download,
	FileText,
	Layers,
	Loader2,
	Maximize2,
	Minimize2,
	RotateCcw,
	Sparkles,
	Tag,
	Trash2,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { EditableTagInput } from "@/react-app/components/EditableTagInput";
import {
	adaptArticleForXiaohongshu,
	deleteXiaohongshuPack,
	getXiaohongshuPack,
	saveXiaohongshuPack,
} from "@/react-app/api";
import type { Article } from "@/react-app/types";
import type { XiaohongshuCardPack, XiaohongshuCardThemeId } from "@/shared/types";
import {
	XIAOHONGSHU_MAX_TITLE_LENGTH,
	countXiaohongshuTitleChars,
	stripImagesFromMarkdown,
} from "@/shared/xiaohongshu-title";
import { cn } from "@/lib/utils";
import { CARD_THEME_LIST, getCardTheme } from "./md2card/themes";
import { paginateMarkdownToSlides } from "./md2card/paginator";
import { SlideRenderer } from "./md2card/SlideRenderer";
import { downloadCardDataUrl, exportSlideElementToJpeg } from "./md2card/exporter";
import { XIAOHONGSHU_CARD_FORMAT } from "./md2card/types";

interface XiaohongshuCardStudioDialogProps {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	article: Article | null;
	onEnsureSaved?: () => Promise<Article | null>;
	onPackSaved?: (pack: XiaohongshuCardPack | null) => void;
}

const PREVIEW_WIDTH_STANDARD = 252;
const PREVIEW_WIDTH_LARGE = 330;

function trimChars(text: string, max: number): string {
	return Array.from(text.trim()).slice(0, max).join("");
}

function buildDefaultCardMarkdown(article: Article): string {
	const content = stripImagesFromMarkdown(article.content ?? "");
	if (/^#\s+/m.test(content)) return content;
	const parts = [`# ${article.title?.trim() || "技术干货笔记"}`];
	if (content) {
		parts.push(content);
	}
	return parts.join("\n\n");
}

function buildDefaultBody(article: Article): string {
	const summary = article.summary?.trim() ?? "";
	if (summary) return trimChars(summary, 900);
	const stripped = stripImagesFromMarkdown(article.content ?? "")
		.replace(/```[\s\S]*?```/g, "")
		.replace(/[#*_`>~]/g, "")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
	return trimChars(stripped || article.title || "", 850);
}

export function XiaohongshuCardStudioDialog({
	open,
	onOpenChange,
	article,
	onEnsureSaved,
	onPackSaved,
}: XiaohongshuCardStudioDialogProps) {
	const [title, setTitle] = useState("");
	const [body, setBody] = useState("");
	const [tags, setTags] = useState<string[]>([]);
	const [cardMarkdown, setCardMarkdown] = useState("");
	const [themeId, setThemeId] = useState<XiaohongshuCardThemeId>("editorial");
	const [sourceMode, setSourceMode] = useState<"md2card" | "ai_md2card">("md2card");
	const [savedPack, setSavedPack] = useState<XiaohongshuCardPack | null>(null);
	const [editorTab, setEditorTab] = useState<"cards" | "meta">("cards");
	const [previewZoom, setPreviewZoom] = useState<"standard" | "large">("standard");

	const [loadingPack, setLoadingPack] = useState(false);
	const [adapting, setAdapting] = useState(false);
	const [exporting, setExporting] = useState(false);
	const [exportProgress, setExportProgress] = useState("");
	const [deleting, setDeleting] = useState(false);

	const exportNodeRefs = useRef<Array<HTMLDivElement | null>>([]);

	const theme = useMemo(() => getCardTheme(themeId), [themeId]);
	const slides = useMemo(
		() => paginateMarkdownToSlides(cardMarkdown, theme, {
			coverTitle: title.trim() || undefined,
			fallbackTitle: article?.title || "技术干货笔记",
		}),
		[article?.title, cardMarkdown, theme, title],
	);

	const titleLength = countXiaohongshuTitleChars(title);
	const bodyLength = Array.from(body.trim()).length;
	const markdownLength = Array.from(cardMarkdown.trim()).length;
	const previewCardWidth = previewZoom === "large" ? PREVIEW_WIDTH_LARGE : PREVIEW_WIDTH_STANDARD;
	const previewScale = previewCardWidth / XIAOHONGSHU_CARD_FORMAT.width;
	const previewCardHeight = Math.round(XIAOHONGSHU_CARD_FORMAT.height * previewScale);

	useEffect(() => {
		if (!open || !article) return;

		let cancelled = false;
		const loadInitial = async () => {
			setLoadingPack(true);
			setEditorTab("cards");
			try {
				const existing = article.id && !article.id.startsWith("temp-")
					? await getXiaohongshuPack(article.id).catch(() => null)
					: null;
				if (cancelled) return;

				if (existing) {
					setSavedPack(existing);
					setTitle(existing.title || (article.title || "").trim());
					setBody(existing.body || buildDefaultBody(article));
					setTags(existing.tags ?? article.tags ?? []);
					setCardMarkdown(
						existing.cardMarkdown
							? stripImagesFromMarkdown(existing.cardMarkdown)
							: buildDefaultCardMarkdown(article),
					);
					setThemeId(existing.themeId);
					setSourceMode(existing.sourceMode === "ai_md2card" ? "ai_md2card" : "md2card");
				} else {
					setSavedPack(null);
					setTitle((article.title || "").trim());
					setBody(buildDefaultBody(article));
					setTags(article.tags ?? []);
					setCardMarkdown(buildDefaultCardMarkdown(article));
					setThemeId("editorial");
					setSourceMode("md2card");
				}
			} finally {
				if (!cancelled) setLoadingPack(false);
			}
		};

		void loadInitial();
		return () => {
			cancelled = true;
		};
	}, [article, open]);

	const handleAdaptWithAI = async () => {
		if (!article || adapting) return;
		setAdapting(true);
		try {
			const adapted = await adaptArticleForXiaohongshu({
				articleId: article.id && !article.id.startsWith("temp-") ? article.id : undefined,
				title: article.title,
				content: article.content,
				summary: article.summary,
				tags: article.tags,
			});
			setTitle(adapted.title);
			setBody(adapted.body);
			setTags(adapted.tags);
			setCardMarkdown(stripImagesFromMarkdown(adapted.cardMarkdown));
			setSourceMode(adapted.usedAI ? "ai_md2card" : "md2card");
			if (adapted.usedAI) {
				toast.success("已通过现有 AI 生成小红书标题、配文与 1:1 卡片正文");
			} else {
				toast.info(adapted.fallbackReason || "未配置可用 AI，已使用默认规则提取小红书文案与卡片内容");
			}
		} catch (error) {
			toast.error(error instanceof Error ? error.message : "AI 改写失败");
		} finally {
			setAdapting(false);
		}
	};

	const handleResetMarkdown = () => {
		if (!article) return;
		setCardMarkdown(buildDefaultCardMarkdown(article));
		setSourceMode("md2card");
		toast.success("已还原为 1:1 原文 Markdown（已移除图片）");
	};

	const renderAllSlidesToJpeg = async (): Promise<string[]> => {
		const dataUrls: string[] = [];
		for (let i = 0; i < slides.length; i++) {
			setExportProgress(`正在渲染第 ${i + 1} / ${slides.length} 张 3:4 图卡...`);
			const node = exportNodeRefs.current[i];
			if (!node) {
				throw new Error(`第 ${i + 1} 张卡片渲染节点未就绪`);
			}
			const dataUrl = await exportSlideElementToJpeg(node);
			dataUrls.push(dataUrl);
		}
		return dataUrls;
	};

	const handleDownloadAll = async () => {
		if (exporting || slides.length === 0) return;
		setExporting(true);
		try {
			const dataUrls = await renderAllSlidesToJpeg();
			dataUrls.forEach((url, idx) => {
				downloadCardDataUrl(url, `xhs-card-${idx + 1}.jpg`);
			});
			toast.success(`已导出 ${dataUrls.length} 张 3:4 卡片图片`);
		} catch (error) {
			toast.error(error instanceof Error ? error.message : "导出卡片失败");
		} finally {
			setExporting(false);
			setExportProgress("");
		}
	};

	const handleRenderAndSave = async () => {
		if (!article || exporting) return;
		if (!title.trim()) {
			toast.error("请填写小红书标题（≤ 20 字）");
			return;
		}
		if (titleLength > XIAOHONGSHU_MAX_TITLE_LENGTH) {
			toast.error("小红书标题不能超过 20 字，请精简后再保存");
			return;
		}

		setExporting(true);
		try {
			let targetArticle = article;
			if (onEnsureSaved) {
				setExportProgress("正在保存文章草稿...");
				const saved = await onEnsureSaved();
				if (saved) targetArticle = saved;
			}
			if (!targetArticle.id || targetArticle.id.startsWith("temp-")) {
				throw new Error("请先保存文章草稿，再保存小红书 3:4 图卡素材");
			}

			const cardImagesBase64 = await renderAllSlidesToJpeg();
			setExportProgress(`正在保存 ${cardImagesBase64.length} 张 3:4 图卡素材...`);
			const pack = await saveXiaohongshuPack(targetArticle.id, {
				title: title.trim(),
				body: body.trim(),
				tags,
				cardMarkdown,
				themeId,
				sourceMode,
				cardImagesBase64,
			});
			setSavedPack(pack);
			onPackSaved?.(pack);
			toast.success(`已保存 ${pack.cardCount} 张小红书 3:4 图卡，发布时将自动使用`);
		} catch (error) {
			toast.error(error instanceof Error ? error.message : "保存小红书图卡素材失败");
		} finally {
			setExporting(false);
			setExportProgress("");
		}
	};

	const handleDeletePack = async () => {
		if (!article?.id || deleting) return;
		setDeleting(true);
		try {
			await deleteXiaohongshuPack(article.id);
			setSavedPack(null);
			onPackSaved?.(null);
			toast.success("已清空该文章的小红书图卡素材");
		} catch (error) {
			toast.error(error instanceof Error ? error.message : "清空失败");
		} finally {
			setDeleting(false);
		}
	};

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="left-0 top-0 flex h-screen w-screen max-h-none max-w-none translate-x-0 translate-y-0 flex-col overflow-hidden rounded-none border-0 bg-white p-0 shadow-none">
				{/* Fullscreen Top Studio Bar */}
				<DialogHeader className="shrink-0 border-b border-design-border bg-white px-5 py-3 pr-12">
					<div className="flex flex-wrap items-center justify-between gap-3">
						<div className="flex min-w-0 items-center gap-2.5">
							<DialogTitle className="flex items-center gap-2 text-[15px] font-semibold text-design-text">
								<Layers className="h-4 w-4 shrink-0 text-brand-500" />
								<span className="truncate">小红书 3:4 图文卡片工作台</span>
							</DialogTitle>
							<DialogDescription className="sr-only">
								全屏编辑小红书标题、正文、话题与 1:1 卡片排版 Markdown，并实时预览 1242×1660 小红书 3:4 图卡。
							</DialogDescription>
							{savedPack && savedPack.cardCount > 0 ? (
								<Badge className="gap-1 border-emerald-200 bg-emerald-50 text-[12px] text-emerald-700">
									<CheckCircle2 className="h-3.5 w-3.5" />
									已保存 {savedPack.cardCount} 张
								</Badge>
							) : (
								<Badge variant="outline" className="text-[12px] text-design-textSecondary">
									尚未保存
								</Badge>
							)}
							<Badge variant="outline" className="hidden text-[12px] text-design-textSecondary sm:inline-flex">
								当前共 {slides.length} 张 · 1242×1660
							</Badge>
						</div>

						<div className="flex flex-wrap items-center gap-2">
							{/* Inline Theme Switcher */}
							<div className="flex items-center gap-1 rounded-lg border border-design-border bg-design-background p-1">
								{CARD_THEME_LIST.map((item) => {
									const active = item.id === themeId;
									return (
										<button
											key={item.id}
											type="button"
											onClick={() => setThemeId(item.id)}
											className={cn(
												"flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[12px] font-medium transition-colors",
												active
													? "bg-white text-brand-600 shadow-sm"
													: "text-design-textSecondary hover:text-design-text",
											)}
										>
											<span
												className="h-3 w-3 shrink-0 rounded-full border border-black/10"
												style={{ background: item.colors.accentColor }}
											/>
											<span>{item.displayNameZh}</span>
										</button>
									);
								})}
							</div>

							<Button
								type="button"
								variant="outline"
								size="sm"
								onClick={() => void handleAdaptWithAI()}
								disabled={adapting || exporting || !article}
								className="gap-1.5 bg-white"
							>
								{adapting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5 text-brand-500" />}
								{adapting ? "AI 改写中..." : "AI 改写"}
							</Button>

							<Button
								type="button"
								variant="ghost"
								size="sm"
								onClick={handleResetMarkdown}
								disabled={adapting || exporting || !article}
								className="gap-1 text-design-textSecondary"
							>
								<RotateCcw className="h-3.5 w-3.5" />
								还原原文
							</Button>

							<Button
								type="button"
								variant="outline"
								size="sm"
								onClick={() => void handleDownloadAll()}
								disabled={exporting || slides.length === 0}
								className="gap-1.5 bg-white"
							>
								<Download className="h-3.5 w-3.5" />
								下载图卡
							</Button>
						</div>
					</div>
				</DialogHeader>

				{loadingPack ? (
					<div className="flex flex-1 items-center justify-center bg-design-background text-[13px] text-design-textSecondary">
						<Loader2 className="mr-2 h-4 w-4 animate-spin" />
						正在加载小红书卡片配置...
					</div>
				) : (
					<div className="grid min-h-0 flex-1 grid-cols-1 overflow-hidden lg:grid-cols-[minmax(460px,45%)_minmax(0,55%)]">
						{/* Left Full-Height Editor Column */}
						<div className="flex min-h-0 flex-col border-b border-design-border bg-white lg:border-b-0 lg:border-r">
							{/* Pinned Title Strip (also drives Cover Card live) */}
							<div className="shrink-0 space-y-1.5 border-b border-design-border bg-design-background px-5 py-3">
								<div className="flex items-center justify-between gap-2">
									<Label htmlFor="xhs-title" className="text-[13px] font-medium text-design-text">
										小红书标题（同步作为第 1 张居中封面大字）
									</Label>
									<span className={cn("text-[12px] tabular-nums", titleLength > XIAOHONGSHU_MAX_TITLE_LENGTH ? "font-semibold text-red-500" : "text-design-neutral")}>
										{titleLength} / {XIAOHONGSHU_MAX_TITLE_LENGTH}
									</span>
								</div>
								<Input
									id="xhs-title"
									value={title}
									onChange={(e) => setTitle(e.target.value)}
									placeholder="不超过 20 字的完整标题，封面自动居中大字展示（≤ 3 行）"
									className={cn(
										"bg-white text-[14px] font-medium",
										titleLength > XIAOHONGSHU_MAX_TITLE_LENGTH && "border-amber-400 focus-visible:ring-amber-400",
									)}
								/>
								{titleLength > XIAOHONGSHU_MAX_TITLE_LENGTH ? (
									<p className="text-[12px] text-amber-600">
										当前标题超出小红书 {XIAOHONGSHU_MAX_TITLE_LENGTH} 字上限，请手动精简或点击上方「AI 改写」生成完整短标题。
									</p>
								) : null}
							</div>

							{/* Left Editor Tabs */}
							<div className="flex shrink-0 items-center justify-between border-b border-design-border bg-white px-5">
								<div className="flex items-center gap-1">
									<button
										type="button"
										onClick={() => setEditorTab("cards")}
										className={cn(
											"inline-flex items-center gap-1.5 border-b-2 px-3 py-2.5 text-[13px] font-medium transition-colors",
											editorTab === "cards"
												? "border-brand-500 text-brand-600"
												: "border-transparent text-design-textSecondary hover:text-design-text",
										)}
									>
										<FileText className="h-3.5 w-3.5" />
										卡片正文 Markdown
										<span className="rounded bg-design-background px-1.5 py-0.5 text-[11px] tabular-nums text-design-neutral">
											{markdownLength} 字
										</span>
									</button>
									<button
										type="button"
										onClick={() => setEditorTab("meta")}
										className={cn(
											"inline-flex items-center gap-1.5 border-b-2 px-3 py-2.5 text-[13px] font-medium transition-colors",
											editorTab === "meta"
												? "border-brand-500 text-brand-600"
												: "border-transparent text-design-textSecondary hover:text-design-text",
										)}
									>
										<Tag className="h-3.5 w-3.5" />
										笔记配文与话题
										<span className="rounded bg-design-background px-1.5 py-0.5 text-[11px] tabular-nums text-design-neutral">
											{bodyLength} 字 · {tags.length} 标签
										</span>
									</button>
								</div>
							</div>

							{/* Active Left Editor Content */}
							{editorTab === "cards" ? (
								<div className="flex min-h-0 flex-1 flex-col gap-2 p-4">
									<div className="flex items-center justify-between text-[12px] text-design-textSecondary">
										<span>1:1 按顺序铺满每张 3:4 卡片（不截断原文、图片已自动移除）</span>
										<span className="text-design-neutral">输入 +++ 可手动换页</span>
									</div>
									<Textarea
										id="xhs-card-md"
										value={cardMarkdown}
										onChange={(e) => setCardMarkdown(e.target.value)}
										placeholder="直接编辑或粘贴 Markdown 正文，将 1:1 顺序铺满每张 3:4 图卡..."
										className="min-h-0 flex-1 resize-none border-design-border bg-design-background p-4 font-mono text-[13px] leading-6 text-design-text focus-visible:bg-white"
									/>
								</div>
							) : (
								<div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto p-5">
									<div className="flex min-h-0 flex-1 flex-col space-y-2">
										<div className="flex items-center justify-between">
											<Label htmlFor="xhs-body" className="text-[13px] font-medium text-design-text">
												小红书笔记配文（发布在图片下方的文字说明）
											</Label>
											<span className={cn("text-[12px] tabular-nums", bodyLength > 1000 ? "font-semibold text-red-500" : "text-design-neutral")}>
												{bodyLength} / 1000
											</span>
										</div>
										<Textarea
											id="xhs-body"
											value={body}
											onChange={(e) => setBody(e.target.value)}
											placeholder="精简版小红书配文（话题标签发布时会自动附加并匹配为 #话题）"
											className="min-h-[260px] flex-1 resize-y bg-white p-3.5 text-[13px] leading-6"
										/>
									</div>

									<div className="shrink-0 space-y-2">
										<Label className="text-[13px] font-medium text-design-text">
											话题标签（发布时自动匹配小红书 #话题，最多 5 个）
										</Label>
										<div className="rounded-lg border border-design-border bg-white p-3">
											<EditableTagInput
												tags={tags}
												onChange={setTags}
												placeholder="输入标签后回车，例如 前端开发、技术管理、TeamLeader"
											/>
										</div>
									</div>
								</div>
							)}
						</div>

						{/* Right Live 3:4 Preview Column */}
						<div className="flex min-h-0 flex-col overflow-hidden bg-design-background">
							<div className="flex shrink-0 items-center justify-between border-b border-design-border bg-white px-5 py-2.5">
								<div className="flex flex-wrap items-center gap-2">
									<span className="text-[13px] font-semibold text-design-text">实时 3:4 图卡预览</span>
									<Badge variant="outline" className="text-[11px] text-design-textSecondary">
										封面 1 + 正文 {Math.max(0, slides.length - 1)} 张
									</Badge>
									{slides.length >= XIAOHONGSHU_CARD_FORMAT.maxPages ? (
										<Badge variant="outline" className="border-amber-200 bg-amber-50 text-[11px] text-amber-700">
											已达小红书 {XIAOHONGSHU_CARD_FORMAT.maxPages} 张上限
										</Badge>
									) : null}
								</div>

								<div className="flex items-center gap-1 rounded-md border border-design-border bg-design-background p-0.5">
									<button
										type="button"
										onClick={() => setPreviewZoom("standard")}
										className={cn(
											"inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium transition-colors",
											previewZoom === "standard" ? "bg-white text-brand-600 shadow-sm" : "text-design-textSecondary hover:text-design-text",
										)}
									>
										<Minimize2 className="h-3 w-3" />
										标准
									</button>
									<button
										type="button"
										onClick={() => setPreviewZoom("large")}
										className={cn(
											"inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium transition-colors",
											previewZoom === "large" ? "bg-white text-brand-600 shadow-sm" : "text-design-textSecondary hover:text-design-text",
										)}
									>
										<Maximize2 className="h-3 w-3" />
										大图
									</button>
								</div>
							</div>

							<div className="flex-1 overflow-y-auto p-6">
								<div className="flex flex-wrap justify-start gap-5">
									{slides.map((slide, idx) => (
										<div key={`${slide.type}-${idx}`} className="flex flex-col items-center gap-2">
											<div
												className="relative overflow-hidden rounded-xl border border-design-border bg-white shadow-sm"
												style={{
													width: `${previewCardWidth}px`,
													height: `${previewCardHeight}px`,
												}}
											>
												<div
													style={{
														transform: `scale(${previewScale})`,
														transformOrigin: "top left",
														width: `${XIAOHONGSHU_CARD_FORMAT.width}px`,
														height: `${XIAOHONGSHU_CARD_FORMAT.height}px`,
														pointerEvents: "none",
													}}
												>
													<SlideRenderer slide={slide} theme={theme} />
												</div>
											</div>
											<span className="text-[12px] font-medium text-design-textSecondary">
												{slide.type === "cover" ? "封面" : `正文 ${idx}`} · {slide.pageNumber}/{slide.totalPages}
											</span>
										</div>
									))}
								</div>
							</div>
						</div>
					</div>
				)}

				{/* Offscreen full-resolution container for pixel-accurate 1242x1660 html-to-image export */}
				{open && !loadingPack ? (
					<div
						aria-hidden="true"
						style={{
							position: "fixed",
							left: "-10000px",
							top: 0,
							pointerEvents: "none",
							zIndex: -1,
						}}
					>
						{slides.map((slide, idx) => (
							<div
								key={`export-${idx}`}
								ref={(el) => {
									exportNodeRefs.current[idx] = el;
								}}
							>
								<SlideRenderer slide={slide} theme={theme} />
							</div>
						))}
					</div>
				) : null}

				{/* Bottom Studio Action Footer */}
				<DialogFooter className="flex shrink-0 flex-col gap-2 border-t border-design-border bg-white px-5 py-3 sm:flex-row sm:items-center sm:justify-between">
					<div className="flex items-center gap-2 text-[12px] text-design-textSecondary">
						{exportProgress ? (
							<>
								<Loader2 className="h-3.5 w-3.5 animate-spin text-brand-500" />
								<span>{exportProgress}</span>
							</>
						) : (
							<span>保存后，发布到小红书时会自动上传这组 3:4 图卡与配文。</span>
						)}
					</div>
					<div className="flex items-center justify-end gap-2">
						{savedPack && savedPack.cardCount > 0 ? (
							<Button
								type="button"
								variant="ghost"
								size="sm"
								onClick={() => void handleDeletePack()}
								disabled={exporting || deleting}
								className="gap-1 text-red-500 hover:bg-red-50 hover:text-red-600"
							>
								{deleting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
								清空素材
							</Button>
						) : null}
						<Button type="button" variant="outline" size="sm" onClick={() => onOpenChange(false)} disabled={exporting}>
							关闭
						</Button>
						<Button
							type="button"
							size="sm"
							onClick={() => void handleRenderAndSave()}
							disabled={exporting || loadingPack || !article || titleLength > XIAOHONGSHU_MAX_TITLE_LENGTH}
							className="gap-1.5"
						>
							{exporting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
							{exporting ? "渲染保存中..." : `渲染并保存 ${slides.length} 张 3:4 图卡`}
						</Button>
					</div>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
