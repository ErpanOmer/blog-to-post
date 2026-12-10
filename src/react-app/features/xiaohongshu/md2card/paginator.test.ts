import { describe, expect, it } from "vitest";
import { shortenXiaohongshuTitle } from "@/shared/xiaohongshu-title";
import { createEstimationConfig, estimateBlocksTotalHeight } from "./estimator";
import { computeImageBoxSize, isFilenameLikeAlt, resolveCardImageSrc } from "./images";
import { paginateMarkdownToSlides } from "./paginator";
import { parseMarkdownToBlocks } from "./parser";
import { getCardTheme, resolveCardTheme } from "./themes";
import { XIAOHONGSHU_CARD_FORMAT } from "./types";

describe("WeRead book-style Xiaohongshu 3:4 paginator & image helpers", () => {
	it("produces a title-only cover slide and packs multiple short chapters sequentially with running chapter header & page progress", () => {
		const markdown = [
			"# 深入理解 TypeScript 类型体操",
			"",
			"开篇第一段不会被封面吞掉，而是原样出现在正文第一页中。",
			"",
			"## 1. 条件类型基础",
			"- 支持类似三元表达式的逻辑判断",
			"- 结合 infer 关键字提取内部类型",
			"",
			"## 2. 实战代码片段",
			"```ts",
			"type UnwrapPromise<T> = T extends Promise<infer U> ? U : T;",
			"```",
		].join("\n");

		const slides = paginateMarkdownToSlides(markdown, getCardTheme("editorial"), {
			coverTitle: "TS类型体操精讲",
		});

		expect(slides).toHaveLength(2);
		expect(slides[0].type).toBe("cover");
		if (slides[0].type === "cover") {
			expect(slides[0].title).toBe("TS类型体操精讲");
			expect(slides[0].subtitle).toBe("");
			expect(slides[0].tags).toEqual([]);
			expect(slides[0].pageNumber).toBe(1);
			expect(slides[0].totalPages).toBe(2);
		}

		expect(slides[1].type).toBe("content");
		if (slides[1].type === "content") {
			expect(slides[1].title).toBe("TS类型体操精讲");
			expect(slides[1].pageNumber).toBe(2);
			expect(slides[1].totalPages).toBe(2);
			expect(slides[1].readingProgress).toBe(100);
			const combined = slides[1].blocks.map((b) => b.content).join("\n");
			expect(combined).toContain("开篇第一段不会被封面吞掉");
			expect(combined).toContain("1. 条件类型基础");
			expect(combined).toContain("2. 实战代码片段");
			expect(combined).toContain("UnwrapPromise");
		}
	});

	it("preserves Markdown images, linked images, HTML img/figure tags, and mixed paragraphs 1:1 in exact order", () => {
		const markdown = [
			"# 图文 1:1 复刻测试",
			"",
			"## 架构说明",
			"",
			"下面是一张自动命名截图：",
			"",
			"![ChatGPT Image 2026年9月8日 17_31_13.png](https://cdn.example.com/a.png)",
			"",
			"段落前文 [![系统架构图](https://cdn.example.com/b.jpg)](https://example.com) 段落后文",
			"",
			"<figure><img src=\"https://cdn.example.com/c.webp\" alt=\"ignored.webp\" /><figcaption>服务部署拓扑图</figcaption></figure>",
			"<img src=\"//cdn.example.com/d.png\" alt=\"核心流程图\" />",
		].join("\n");

		const parsed = parseMarkdownToBlocks(markdown);
		const imageBlocks = parsed.blocks.filter((b) => b.kind === "image");
		expect(imageBlocks).toHaveLength(4);

		// Auto-generated filename alt is suppressed from caption, while meaningful alt / figcaption is preserved.
		expect(imageBlocks[0].src).toBe("https://cdn.example.com/a.png");
		expect(imageBlocks[0].caption).toBe("");

		expect(imageBlocks[1].src).toBe("https://cdn.example.com/b.jpg");
		expect(imageBlocks[1].caption).toBe("系统架构图");

		expect(imageBlocks[2].src).toBe("https://cdn.example.com/c.webp");
		expect(imageBlocks[2].caption).toBe("服务部署拓扑图");

		expect(imageBlocks[3].src).toBe("https://cdn.example.com/d.png");
		expect(imageBlocks[3].caption).toBe("核心流程图");

		// Surrounding text in mixed paragraph survives in order.
		const textBlocks = parsed.blocks.filter((b) => b.kind === "paragraph").map((b) => b.content);
		expect(textBlocks).toContain("段落前文");
		expect(textBlocks).toContain("段落后文");

		// Image helper checks.
		expect(isFilenameLikeAlt("ChatGPT Image 2026年9月8日 17_31_13.png")).toBe(true);
		expect(isFilenameLikeAlt("IMG_2048.jpg")).toBe(true);
		expect(isFilenameLikeAlt("系统架构图")).toBe(false);
		expect(resolveCardImageSrc("https://cdn.example.com/a.png")).toBe(
			"/api/articles/xiaohongshu-image-proxy?url=https%3A%2F%2Fcdn.example.com%2Fa.png",
		);
		expect(resolveCardImageSrc("data:image/png;base64,AAAA")).toBe("data:image/png;base64,AAAA");
	});

	it("accounts for real image aspect ratios and moves tall images cleanly to the next page without clipping", () => {
		const theme = resolveCardTheme("editorial", "md");
		const box = computeImageBoxSize(1600, 1200, 1070, 620);
		expect(box.height).toBeLessThanOrEqual(620);
		expect(box.width).toBeLessThanOrEqual(1070);

		const markdown = [
			"# 带图分页测算",
			"",
			"## 第一章",
			"这是一段用于占位的正文内容，帮助测试连续多图时的书页分页效果。",
			"",
			"![图一](https://cdn.example.com/1.png)",
			"",
			"![图二](https://cdn.example.com/2.png)",
			"",
			"![图三](https://cdn.example.com/3.png)",
		].join("\n");

		const imageDimensions = {
			"https://cdn.example.com/1.png": { width: 1200, height: 900 },
			"https://cdn.example.com/2.png": { width: 1200, height: 900 },
			"https://cdn.example.com/3.png": { width: 1200, height: 900 },
		};

		const slides = paginateMarkdownToSlides(markdown, theme, { imageDimensions });
		// 3 tall ~620px images cannot fit on 1 content page (1392px budget), so paginator flows across multiple pages.
		expect(slides.length).toBeGreaterThanOrEqual(3);

		const allImages = slides
			.filter((s) => s.type === "content")
			.flatMap((s) => (s.type === "content" ? s.blocks.filter((b) => b.kind === "image") : []));
		expect(allImages).toHaveLength(3);

		const config = createEstimationConfig(theme, XIAOHONGSHU_CARD_FORMAT, imageDimensions);
		for (const slide of slides) {
			if (slide.type !== "content") continue;
			expect(estimateBlocksTotalHeight(slide.blocks, config)).toBeLessThanOrEqual(1350);
		}
	});

	it("tracks book running chapter header cleanly across multi-page chapters and mid-page chapter starts", () => {
		const theme = resolveCardTheme("minimal-mono", "lg");
		const chapterOneParas = Array.from({ length: 10 }, (_, idx) => (
			`第一章第 ${idx + 1} 段：在阅读长文时，顶部页眉需要稳定显示当前正在阅读的章节标题，帮助读者始终保持上下文锚点。`
		)).join("\n\n");
		const chapterTwoParas = Array.from({ length: 10 }, (_, idx) => (
			`第二章第 ${idx + 1} 段：当文章进入全新章节后，后续书页的顶部页眉应自动切换为新章节标题，并更新底部阅读进度与页码。`
		)).join("\n\n");

		const markdown = [
			"# 书页页眉测试",
			"",
			"## 第一章：架构演进",
			"",
			chapterOneParas,
			"",
			"## 第二章：工程护栏",
			"",
			chapterTwoParas,
		].join("\n");

		const slides = paginateMarkdownToSlides(markdown, theme);
		const contentSlides = slides.filter((s) => s.type === "content");
		expect(contentSlides.length).toBeGreaterThanOrEqual(3);
		expect(contentSlides[0].type === "content" && contentSlides[0].title).toBe("第一章：架构演进");
		const lastSlide = contentSlides[contentSlides.length - 1];
		expect(lastSlide.type === "content" && lastSlide.title).toBe("第二章：工程护栏");
		expect(lastSlide.type === "content" && lastSlide.readingProgress).toBe(100);
	});

	it("renders blog --- dividers in-flow without orphan cards and respects explicit +++ page breaks", () => {
		const inFlowMarkdown = [
			"# 分隔线连续排版测试",
			"",
			"## 第一部分",
			"第一部分内容。",
			"",
			"---",
			"",
			"## 第二部分",
			"第二部分内容。",
		].join("\n");

		const inFlowSlides = paginateMarkdownToSlides(inFlowMarkdown, getCardTheme("minimal-mono"));
		expect(inFlowSlides).toHaveLength(2);

		const manualBreakMarkdown = [
			"# 手动换页测试",
			"",
			"## 第一部分",
			"第一页内容。",
			"",
			"+++",
			"",
			"## 第二部分",
			"第二页内容。",
		].join("\n");

		const manualSlides = paginateMarkdownToSlides(manualBreakMarkdown, getCardTheme("minimal-mono"));
		expect(manualSlides).toHaveLength(3);
		expect(manualSlides[1].type).toBe("content");
		expect(manualSlides[2].type).toBe("content");
	});

	it("balances **bold** markers cleanly when splitting a bold paragraph across two pages", () => {
		const theme = resolveCardTheme("editorial", "md");
		const filler = Array.from({ length: 8 }, (_, i) => (
			`填充段落 ${i + 1}：这里用于把第一张正文书页填充到接近底部，让后面的加粗长段落刚好跨越书页边界触发拆分。`
		)).join("\n\n");
		const boldAcrossBoundary = "**真正的管理能力，不是你一个人能写多漂亮的代码。而是整个团队在没有你亲自下场的情况下，系统能以多高的确定性稳定运转。这是第三句继续加粗的总结内容。**";

		const slides = paginateMarkdownToSlides(`# 加粗跨页测试\n\n${filler}\n\n${boldAcrossBoundary}`, theme);
		expect(slides.length).toBeGreaterThanOrEqual(3);

		for (const slide of slides) {
			if (slide.type !== "content") continue;
			for (const block of slide.blocks) {
				const boldMarkerCount = (block.content.match(/\*\*/g) ?? []).length;
				expect(boldMarkerCount % 2).toBe(0);
			}
		}
	});

	it("supports sm/md/lg reading font sizes and keeps titles word-safe within 20 chars", () => {
		const sm = resolveCardTheme("fresh-notes", "sm");
		const md = resolveCardTheme("fresh-notes", "md");
		const lg = resolveCardTheme("fresh-notes", "lg");
		expect(sm.typography.bodySize).toBeLessThan(md.typography.bodySize);
		expect(md.typography.bodySize).toBeLessThan(lg.typography.bodySize);

		const shortened = shortenXiaohongshuTitle("为什么技术极强的前端，往往当不好前端 Team Leader？", 20);
		expect(Array.from(shortened).length).toBeLessThanOrEqual(20);
		expect(shortened).not.toMatch(/前端\s*T$/);
	});
});
