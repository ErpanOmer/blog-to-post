import { useRef, useState } from "react";
import {
	BookOpen,
	CheckCircle2,
	Download,
	FileText,
	Loader2,
	Maximize2,
	Minimize2,
	RefreshCw,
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
import type { Article } from "@/react-app/types";
import type { XiaohongshuCardPack } from "@/shared/types";
import { XIAOHONGSHU_MAX_TITLE_LENGTH } from "@/shared/xiaohongshu-title";
import { cn } from "@/lib/utils";
import { SlideRenderer } from "./md2card/SlideRenderer";
import { CARD_FONT_SIZE_OPTIONS, CARD_THEME_LIST } from "./md2card/themes";
import { XIAOHONGSHU_CARD_FORMAT } from "./md2card/types";
import {
	useXiaohongshuWorkbench,
	type XiaohongshuWorkbenchController,
} from "./useXiaohongshuWorkbench";

interface XiaohongshuCardStudioDialogProps {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	article: Article | null;
	workbench?: XiaohongshuWorkbenchController;
	onEnsureSaved?: () => Promise<Article | null>;
	onPackSaved?: (pack: XiaohongshuCardPack | null) => void;
}

const PREVIEW_WIDTH_STANDARD = 264;
const PREVIEW_WIDTH_LARGE = 340;

export function XiaohongshuCardStudioDialog({
	open,
	onOpenChange,
	article,
	workbench: externalWorkbench,
	onEnsureSaved,
	onPackSaved,
}: XiaohongshuCardStudioDialogProps) {
	const internalWorkbench = useXiaohongshuWorkbench({
		article,
		enabled: open && !externalWorkbench,
		onEnsureSaved,
		onPackSaved,
	});
	const workbench = externalWorkbench ?? internalWorkbench;

	const [editorTab, setEditorTab] = useState<"cards" | "meta">("cards");
	const [previewZoom, setPreviewZoom] = useState<"standard" | "large">("standard");
	const exportNodeRefs = useRef<Array<HTMLDivElement | null>>([]);

	const previewCardWidth = previewZoom === "large" ? PREVIEW_WIDTH_LARGE : PREVIEW_WIDTH_STANDARD;
	const previewScale = previewCardWidth / XIAOHONGSHU_CARD_FORMAT.width;
	const previewCardHeight = Math.round(XIAOHONGSHU_CARD_FORMAT.height * previewScale);

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="left-0 top-0 flex h-screen w-screen max-h-none max-w-none translate-x-0 translate-y-0 flex-col overflow-hidden rounded-none border-0 bg-white p-0 shadow-none">
				{/* Fullscreen Top Studio Bar */}
				<DialogHeader className="shrink-0 border-b border-design-border bg-white px-5 py-3 pr-12">
					<div className="flex flex-wrap items-center justify-between gap-3">
						<div className="flex min-w-0 items-center gap-2.5">
							<DialogTitle className="flex items-center gap-2 text-[15px] font-semibold text-design-text">
								<BookOpen className="h-4 w-4 shrink-0 text-brand-500" />
								<span className="truncate">小红书 3:4 图文卡片工作台</span>
							</DialogTitle>
							<DialogDescription className="sr-only">
								1:1 复刻文章 Markdown 与配图，生成微信读书风格的小红书 3:4 书页图卡。
							</DialogDescription>
							{workbench.savedPack && workbench.savedPack.cardCount > 0 ? (
								<Badge className="gap-1 border-emerald-200 bg-emerald-50 text-[12px] text-emerald-700">
									<CheckCircle2 className="h-3.5 w-3.5" />
									已保存 {workbench.savedPack.cardCount} 张
								</Badge>
							) : (
								<Badge variant="outline" className="text-[12px] text-design-textSecondary">
									尚未保存
								</Badge>
							)}
							<Badge variant="outline" className="hidden text-[12px] tabular-nums text-design-textSecondary sm:inline-flex">
								共 {workbench.slides.length} 页 · 1242×1660
							</Badge>
							{workbench.syncWithArticle ? (
								<Badge variant="outline" className="hidden border-emerald-200 bg-emerald-50/70 text-[11px] text-emerald-700 md:inline-flex">
									已与文章实时同步
								</Badge>
							) : (
								<Badge variant="outline" className="hidden border-amber-200 bg-amber-50 text-[11px] text-amber-700 md:inline-flex">
									小红书独立编辑中
								</Badge>
							)}
						</div>

						<div className="flex flex-wrap items-center gap-2">
							{/* WeRead Paper Theme Switcher */}
							<div className="flex items-center gap-1 rounded-lg border border-design-border bg-design-background p-1">
								{CARD_THEME_LIST.map((item) => {
									const active = item.id === workbench.themeId;
									return (
										<button
											key={item.id}
											type="button"
											onClick={() => workbench.setThemeId(item.id)}
											className={cn(
												"flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[12px] font-medium transition-colors",
												active
													? "bg-white text-brand-600 shadow-sm"
													: "text-design-textSecondary hover:text-design-text",
											)}
										>
											<span
												className="h-3 w-3 shrink-0 rounded-full border border-black/15"
												style={{ backgroundColor: item.swatchColor }}
											/>
											<span>{item.displayNameZh}</span>
										</button>
									);
								})}
							</div>

							{/* Reading Font Size Switcher */}
							<div className="flex items-center gap-0.5 rounded-lg border border-design-border bg-design-background p-1">
								<span className="px-1.5 text-[11px] text-design-neutral">字号</span>
								{CARD_FONT_SIZE_OPTIONS.map((option) => {
									const active = workbench.fontSize === option.id;
									return (
										<button
											key={option.id}
											type="button"
											onClick={() => workbench.setFontSize(option.id)}
											className={cn(
												"rounded-md px-2 py-1 text-[12px] font-medium transition-colors",
												active
													? "bg-white text-brand-600 shadow-sm"
													: "text-design-textSecondary hover:text-design-text",
											)}
										>
											{option.label}
										</button>
									);
								})}
							</div>

							<Button
								type="button"
								variant="ghost"
								size="sm"
								onClick={workbench.resyncFromArticle}
								disabled={workbench.exporting || !article}
								className="gap-1.5 text-design-textSecondary"
								title="重新按文章原文 1:1 同步标题、正文与配图"
							>
								<RefreshCw className="h-3.5 w-3.5" />
								同步文章
							</Button>

							<Button
								type="button"
								variant="outline"
								size="sm"
								onClick={() => void workbench.downloadAll(exportNodeRefs.current)}
								disabled={workbench.exporting || workbench.slides.length === 0}
								className="gap-1.5 bg-white"
							>
								<Download className="h-3.5 w-3.5" />
								下载图卡
							</Button>
						</div>
					</div>
				</DialogHeader>

				{workbench.loadingPack ? (
					<div className="flex flex-1 items-center justify-center bg-design-background text-[13px] text-design-textSecondary">
						<Loader2 className="mr-2 h-4 w-4 animate-spin" />
						正在加载小红书卡片配置...
					</div>
				) : (
					<div className="grid min-h-0 flex-1 grid-cols-1 overflow-hidden lg:grid-cols-[minmax(440px,43%)_minmax(0,57%)]">
						{/* Left Editor Column */}
						<div className="flex min-h-0 flex-col border-b border-design-border bg-white lg:border-b-0 lg:border-r">
							{/* Pinned Cover Title Strip */}
							<div className="shrink-0 space-y-1.5 border-b border-design-border bg-design-background px-5 py-3">
								<div className="flex items-center justify-between gap-2">
									<Label htmlFor="xhs-title" className="text-[13px] font-medium text-design-text">
										小红书标题（同步作为第 1 页封面标题）
									</Label>
									<div className="flex items-center gap-2">
										{workbench.titleLength > XIAOHONGSHU_MAX_TITLE_LENGTH ? (
											<button
												type="button"
												onClick={workbench.autoShortenTitle}
												className="text-[12px] font-medium text-brand-600 hover:underline"
											>
												精简至 20 字
											</button>
										) : null}
										<span
											className={cn(
												"text-[12px] tabular-nums",
												workbench.titleLength > XIAOHONGSHU_MAX_TITLE_LENGTH
													? "font-semibold text-red-500"
													: "text-design-neutral",
											)}
										>
											{workbench.titleLength} / {XIAOHONGSHU_MAX_TITLE_LENGTH}
										</span>
									</div>
								</div>
								<Input
									id="xhs-title"
									value={workbench.title}
									onChange={(e) => workbench.setTitle(e.target.value)}
									placeholder="不超过 20 字的完整标题，封面居中展示"
									className={cn(
										"bg-white text-[14px] font-medium",
										workbench.titleLength > XIAOHONGSHU_MAX_TITLE_LENGTH && "border-amber-400 focus-visible:ring-amber-400",
									)}
								/>
								{workbench.titleLength > XIAOHONGSHU_MAX_TITLE_LENGTH ? (
									<p className="text-[12px] text-amber-600">
										当前标题超出小红书 {XIAOHONGSHU_MAX_TITLE_LENGTH} 字上限，请手动精简或点击上方「精简至 20 字」。
									</p>
								) : null}
							</div>

							{/* Left Tabs */}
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
										书页正文 Markdown
										<span className="rounded bg-design-background px-1.5 py-0.5 text-[11px] tabular-nums text-design-neutral">
											{workbench.markdownLength} 字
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
											{workbench.bodyLength} 字 · {workbench.tags.length} 标签
										</span>
									</button>
								</div>
							</div>

							{editorTab === "cards" ? (
								<div className="flex min-h-0 flex-1 flex-col gap-2 p-4">
									<div className="flex items-center justify-between text-[12px] text-design-textSecondary">
										<span>1:1 复刻文章正文与图片，按微信读书页眉/页脚自动分页</span>
										<span className="text-design-neutral">输入 +++ 可手动换页</span>
									</div>
									<Textarea
										id="xhs-card-md"
										value={workbench.cardMarkdown}
										onChange={(e) => workbench.setCardMarkdown(e.target.value)}
										placeholder="直接编辑 Markdown（保留原文与图片），右侧实时预览 3:4 书页排版..."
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
											<span
												className={cn(
													"text-[12px] tabular-nums",
													workbench.bodyLength > 1000 ? "font-semibold text-red-500" : "text-design-neutral",
												)}
											>
												{workbench.bodyLength} / 1000
											</span>
										</div>
										<Textarea
											id="xhs-body"
											value={workbench.body}
											onChange={(e) => workbench.setBody(e.target.value)}
											placeholder="小红书图文配文（话题标签发布时会自动附加并匹配为 #话题）"
											className="min-h-[260px] flex-1 resize-y bg-white p-3.5 text-[13px] leading-6"
										/>
									</div>

									<div className="shrink-0 space-y-2">
										<Label className="text-[13px] font-medium text-design-text">
											话题标签（发布时自动匹配小红书 #话题，最多 5 个）
										</Label>
										<div className="rounded-lg border border-design-border bg-white p-3">
											<EditableTagInput
												tags={workbench.tags}
												onChange={workbench.setTags}
												placeholder="输入标签后回车，例如 前端开发、技术管理、读书笔记"
											/>
										</div>
									</div>
								</div>
							)}
						</div>

						{/* Right Live WeRead Book Preview Column */}
						<div className="flex min-h-0 flex-col overflow-hidden bg-design-background">
							<div className="flex shrink-0 items-center justify-between border-b border-design-border bg-white px-5 py-2.5">
								<div className="flex flex-wrap items-center gap-2">
									<span className="text-[13px] font-semibold text-design-text">实时书页预览</span>
									<Badge variant="outline" className="text-[11px] tabular-nums text-design-textSecondary">
										封面 1 + 正文 {Math.max(0, workbench.slides.length - 1)} 页
									</Badge>
									{workbench.imagesLoadingCount > 0 ? (
										<Badge variant="outline" className="gap-1 border-brand-200 bg-brand-50 text-[11px] text-brand-600">
											<Loader2 className="h-3 w-3 animate-spin" />
											加载 {workbench.imagesLoadingCount} 张图片中...
										</Badge>
									) : null}
									{workbench.slides.length >= XIAOHONGSHU_CARD_FORMAT.maxPages ? (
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
											previewZoom === "standard"
												? "bg-white text-brand-600 shadow-sm"
												: "text-design-textSecondary hover:text-design-text",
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
											previewZoom === "large"
												? "bg-white text-brand-600 shadow-sm"
												: "text-design-textSecondary hover:text-design-text",
										)}
									>
										<Maximize2 className="h-3 w-3" />
										大图
									</button>
								</div>
							</div>

							<div className="flex-1 overflow-y-auto p-6 custom-scrollbar">
								<div className="flex flex-wrap justify-start gap-5">
									{workbench.slides.map((slide, idx) => (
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
													<SlideRenderer
														slide={slide}
														theme={workbench.theme}
														imageDimensions={workbench.imageDimensions}
													/>
												</div>
											</div>
											<span className="text-[12px] font-medium tabular-nums text-design-textSecondary">
												{slide.type === "cover" ? "封面" : `第 ${slide.pageNumber} 页`} · {slide.pageNumber}/{slide.totalPages}
											</span>
										</div>
									))}
								</div>
							</div>
						</div>
					</div>
				)}

				{/* Offscreen full-resolution container for pixel-accurate 1242x1660 JPEG export */}
				{open && !workbench.loadingPack ? (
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
						{workbench.slides.map((slide, idx) => (
							<div
								key={`studio-export-${idx}`}
								ref={(el) => {
									exportNodeRefs.current[idx] = el;
								}}
							>
								<SlideRenderer
									slide={slide}
									theme={workbench.theme}
									imageDimensions={workbench.imageDimensions}
								/>
							</div>
						))}
					</div>
				) : null}

				{/* Bottom Studio Action Footer */}
				<DialogFooter className="flex shrink-0 flex-col gap-2 border-t border-design-border bg-white px-5 py-3 sm:flex-row sm:items-center sm:justify-between">
					<div className="flex items-center gap-2 text-[12px] text-design-textSecondary">
						{workbench.exportProgress ? (
							<>
								<Loader2 className="h-3.5 w-3.5 animate-spin text-brand-500" />
								<span>{workbench.exportProgress}</span>
							</>
						) : (
							<span>保存后，发布到小红书时会自动上传这组 3:4 书页图卡与配文。</span>
						)}
					</div>
					<div className="flex items-center justify-end gap-2">
						{workbench.savedPack && workbench.savedPack.cardCount > 0 ? (
							<Button
								type="button"
								variant="ghost"
								size="sm"
								onClick={() => void workbench.deletePack()}
								disabled={workbench.exporting || workbench.deleting}
								className="gap-1 text-red-500 hover:bg-red-50 hover:text-red-600"
							>
								{workbench.deleting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
								清空素材
							</Button>
						) : null}
						<Button type="button" variant="outline" size="sm" onClick={() => onOpenChange(false)} disabled={workbench.exporting}>
							关闭
						</Button>
						<Button
							type="button"
							size="sm"
							onClick={() => void workbench.renderAndSave(exportNodeRefs.current)}
							disabled={
								workbench.exporting
								|| workbench.loadingPack
								|| !article
								|| workbench.titleLength > XIAOHONGSHU_MAX_TITLE_LENGTH
							}
							className="gap-1.5"
						>
							{workbench.exporting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
							{workbench.exporting ? "渲染保存中..." : `渲染并保存 ${workbench.slides.length} 张 3:4 图卡`}
						</Button>
					</div>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
