import { useEffect, useRef, useState } from "react";
import {
	BookOpen,
	CheckCircle2,
	Loader2,
	Maximize2,
	RefreshCw,
	X,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { XIAOHONGSHU_MAX_TITLE_LENGTH } from "@/shared/xiaohongshu-title";
import { SlideRenderer } from "./md2card/SlideRenderer";
import { CARD_FONT_SIZE_OPTIONS, CARD_THEME_LIST } from "./md2card/themes";
import { XIAOHONGSHU_CARD_FORMAT } from "./md2card/types";
import type { XiaohongshuWorkbenchController } from "./useXiaohongshuWorkbench";

interface XiaohongshuPreviewSidebarProps {
	workbench: XiaohongshuWorkbenchController;
	studioOpen: boolean;
	onOpenStudio: () => void;
	onClose: () => void;
	disabled?: boolean;
}

export function XiaohongshuPreviewSidebar({
	workbench,
	studioOpen,
	onOpenStudio,
	onClose,
	disabled = false,
}: XiaohongshuPreviewSidebarProps) {
	const scrollContainerRef = useRef<HTMLDivElement | null>(null);
	const exportNodeRefs = useRef<Array<HTMLDivElement | null>>([]);
	const [cardWidth, setCardWidth] = useState(268);

	useEffect(() => {
		const container = scrollContainerRef.current;
		if (!container || typeof ResizeObserver === "undefined") return;

		const updateWidth = () => {
			const available = container.clientWidth - 32;
			if (available > 160) {
				setCardWidth(Math.min(312, Math.max(210, Math.floor(available))));
			}
		};

		updateWidth();
		const observer = new ResizeObserver(updateWidth);
		observer.observe(container);
		return () => observer.disconnect();
	}, []);

	const scale = cardWidth / XIAOHONGSHU_CARD_FORMAT.width;
	const cardHeight = Math.round(XIAOHONGSHU_CARD_FORMAT.height * scale);
	const canSave = !disabled
		&& !workbench.exporting
		&& !workbench.loadingPack
		&& workbench.slides.length > 0
		&& workbench.titleLength <= XIAOHONGSHU_MAX_TITLE_LENGTH;

	return (
		<aside className="flex min-h-0 min-w-0 flex-col border-t border-design-border bg-white xl:border-l xl:border-t-0">
			{/* Compact Sidebar Header */}
			<div className="flex shrink-0 items-center justify-between gap-2 border-b border-design-border px-3.5 py-2.5">
				<div className="flex min-w-0 items-center gap-2">
					<BookOpen className="h-4 w-4 shrink-0 text-brand-500" />
					<span className="truncate text-[13px] font-semibold text-design-text">小红书 3:4 预览</span>
					<Badge variant="outline" className="shrink-0 text-[11px] tabular-nums text-design-textSecondary">
						{workbench.slides.length} 页
					</Badge>
				</div>
				<div className="flex shrink-0 items-center gap-1">
					{workbench.syncWithArticle ? (
						<span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700">
							实时同步
						</span>
					) : (
						<button
							type="button"
							onClick={workbench.resyncFromArticle}
							className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-700 hover:bg-amber-100"
							title="当前为独立编辑内容，点击恢复与文章实时同步"
						>
							<RefreshCw className="h-2.5 w-2.5" />
							同步文章
						</button>
					)}
					<Button
						type="button"
						variant="ghost"
						size="icon"
						onClick={onClose}
						className="h-7 w-7 text-design-textSecondary hover:text-design-text"
						aria-label="收起小红书预览侧边栏"
					>
						<X className="h-3.5 w-3.5" />
					</Button>
				</div>
			</div>

			{/* Compact Theme Swatches + Font Size Strip */}
			<div className="flex shrink-0 items-center justify-between gap-2 border-b border-design-border bg-design-background px-3.5 py-2">
				<div className="flex items-center gap-1.5">
					{CARD_THEME_LIST.map((item) => {
						const active = item.id === workbench.themeId;
						return (
							<button
								key={item.id}
								type="button"
								onClick={() => workbench.setThemeId(item.id)}
								title={item.displayNameZh}
								className={cn(
									"flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition-colors",
									active
										? "border-brand-500 bg-white text-brand-600"
										: "border-transparent bg-transparent text-design-textSecondary hover:bg-white hover:text-design-text",
								)}
							>
								<span
									className="h-2.5 w-2.5 shrink-0 rounded-full border border-black/15"
									style={{ backgroundColor: item.swatchColor }}
								/>
								<span className="hidden 2xl:inline">{item.displayNameZh}</span>
							</button>
						);
					})}
				</div>

				<div className="flex items-center rounded-md border border-design-border bg-white p-0.5">
					{CARD_FONT_SIZE_OPTIONS.map((option) => {
						const active = workbench.fontSize === option.id;
						return (
							<button
								key={option.id}
								type="button"
								onClick={() => workbench.setFontSize(option.id)}
								className={cn(
									"rounded px-1.5 py-0.5 text-[11px] font-medium transition-colors",
									active
										? "bg-brand-500 text-white"
										: "text-design-textSecondary hover:text-design-text",
								)}
							>
								{option.label}
							</button>
						);
					})}
				</div>
			</div>

			{/* Status Notices (Images Loading / Title Overflow / Saved Pack) */}
			{workbench.imagesLoadingCount > 0 || workbench.titleLength > XIAOHONGSHU_MAX_TITLE_LENGTH ? (
				<div className="shrink-0 space-y-1 border-b border-design-border bg-white px-3.5 py-2 text-[11px]">
					{workbench.imagesLoadingCount > 0 ? (
						<div className="flex items-center gap-1.5 text-design-textSecondary">
							<Loader2 className="h-3 w-3 animate-spin text-brand-500" />
							<span>正在加载 {workbench.imagesLoadingCount} 张原文图片以测算排版...</span>
						</div>
					) : null}
					{workbench.titleLength > XIAOHONGSHU_MAX_TITLE_LENGTH ? (
						<div className="flex items-center justify-between gap-2 text-amber-700">
							<span>标题超出 20 字（{workbench.titleLength}/20）</span>
							<button
								type="button"
								onClick={workbench.autoShortenTitle}
								className="font-medium text-brand-600 hover:underline"
							>
								自动精简
							</button>
						</div>
					) : null}
				</div>
			) : null}

			{/* Live Vertical Book Page Preview */}
			<div
				ref={scrollContainerRef}
				className="flex-1 overflow-y-auto bg-design-background px-4 py-4 custom-scrollbar"
			>
				{workbench.loadingPack ? (
					<div className="flex h-40 items-center justify-center text-[12px] text-design-textSecondary">
						<Loader2 className="mr-2 h-4 w-4 animate-spin" />
						正在同步排版...
					</div>
				) : (
					<div className="flex flex-col items-center gap-4">
						{workbench.slides.map((slide, idx) => (
							<div key={`${slide.type}-${idx}`} className="flex flex-col items-center gap-1.5">
								<button
									type="button"
									onClick={onOpenStudio}
									title="点击打开全屏工作台精调"
									className="relative overflow-hidden rounded-lg border border-design-border bg-white text-left transition-shadow hover:border-brand-300 hover:shadow-md"
									style={{
										width: `${cardWidth}px`,
										height: `${cardHeight}px`,
									}}
								>
									<div
										style={{
											transform: `scale(${scale})`,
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
								</button>
								<span className="text-[11px] tabular-nums text-design-textSecondary">
									{slide.type === "cover" ? "封面" : `第 ${slide.pageNumber} 页`} · {slide.pageNumber}/{slide.totalPages}
								</span>
							</div>
						))}
					</div>
				)}
			</div>

			{/* Offscreen Export Nodes (mounted only when studio modal is closed to avoid duplicate nodes) */}
			{!studioOpen && !workbench.loadingPack ? (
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
							key={`sidebar-export-${idx}`}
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

			{/* Compact Sidebar Action Bar (no second filled indigo CTA; keep editor's 快速发布 primary) */}
			<div className="shrink-0 space-y-2 border-t border-design-border bg-white px-3.5 py-2.5">
				{workbench.exportProgress ? (
					<div className="flex items-center gap-1.5 text-[11px] text-design-textSecondary">
						<Loader2 className="h-3 w-3 animate-spin text-brand-500" />
						<span className="truncate">{workbench.exportProgress}</span>
					</div>
				) : workbench.savedPack && workbench.savedPack.cardCount > 0 ? (
					<div className="flex items-center gap-1.5 text-[11px] text-emerald-700">
						<CheckCircle2 className="h-3 w-3 shrink-0" />
						<span>已保存 {workbench.savedPack.cardCount} 张图卡，发布时自动使用</span>
					</div>
				) : null}
				<div className="grid grid-cols-2 gap-2">
					<Button
						type="button"
						variant="outline"
						size="sm"
						onClick={onOpenStudio}
						disabled={disabled || workbench.exporting}
						className="gap-1.5 bg-white text-[12px]"
					>
						<Maximize2 className="h-3.5 w-3.5" />
						全屏工作台
					</Button>
					<Button
						type="button"
						variant="outline"
						size="sm"
						onClick={() => void workbench.renderAndSave(exportNodeRefs.current)}
						disabled={!canSave}
						className="gap-1.5 border-brand-200 bg-brand-50/60 text-[12px] text-brand-600 hover:bg-brand-50 hover:text-brand-700"
					>
						{workbench.exporting ? (
							<Loader2 className="h-3.5 w-3.5 animate-spin" />
						) : (
							<CheckCircle2 className="h-3.5 w-3.5" />
						)}
						{workbench.exporting ? "保存中..." : "保存图卡"}
					</Button>
				</div>
			</div>
		</aside>
	);
}
