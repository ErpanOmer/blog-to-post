import { describe, expect, it } from "vitest";
import { shortenXiaohongshuTitle, stripImagesFromMarkdown } from "@/shared/xiaohongshu-title";
import { createEstimationConfig, estimateBlocksTotalHeight } from "./estimator";
import { paginateMarkdownToSlides } from "./paginator";
import { getCardTheme } from "./themes";
import { XIAOHONGSHU_CARD_FORMAT } from "./types";

describe("md2card Xiaohongshu 3:4 paginator & helpers", () => {
	it("produces a title-only cover slide and packs multiple short chapters sequentially onto one card", () => {
		const markdown = [
			"# 深入理解 TypeScript 类型体操",
			"",
			"开篇第一段不会被封面吞掉，而是原样出现在正文第一张卡片中。",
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
			tags: ["TypeScript", "前端开发"],
		});

		expect(slides).toHaveLength(2);
		expect(slides[0].type).toBe("cover");
		if (slides[0].type === "cover") {
			expect(slides[0].title).toBe("TS类型体操精讲");
			expect(slides[0].subtitle).toBe("");
			expect(slides[0].tags).toEqual([]);
		}

		expect(slides[1].type).toBe("content");
		if (slides[1].type === "content") {
			const combined = slides[1].blocks.map((b) => b.content).join("\n");
			expect(combined).toContain("开篇第一段不会被封面吞掉");
			expect(combined).toContain("1. 条件类型基础");
			expect(combined).toContain("2. 实战代码片段");
			expect(combined).toContain("UnwrapPromise");
		}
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
		// Both short sections plus the --- hairline stay cleanly on 1 content card (no 1-line orphan card!).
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

	it("balances **bold** markers cleanly when splitting a bold paragraph across two cards", () => {
		const theme = getCardTheme("editorial");
		const filler = Array.from({ length: 7 }, (_, i) => (
			`填充段落 ${i + 1}：这里用于把第一张正文卡片填充到接近底部，让后面的加粗长段落刚好跨越卡片边界触发拆分。`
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

	it("completely strips Markdown images, linked images, and HTML img tags with zero alt-text leakage", () => {
		const markdown = [
			"# 为什么技术极强的前端，往往当不好前端 Team Leader？",
			"",
			"## 深夜偷偷重写组员的代码？",
			"",
			"很多技术极强的同学无法忍受低质量的代码。",
			"",
			"![ChatGPT Image 2026年9月8日 17_31_13.png](https://example.com/a.png)",
			"",
			"[![嵌套图](https://example.com/b.jpg)](https://example.com)",
			"",
			"<figure><img src=\"https://example.com/c.webp\" alt=\"图片说明\" /><figcaption>图注</figcaption></figure>",
			"<img src=\"https://example.com/d.png\" alt=\"单独HTML图\" />",
			"",
			"真正的 Team Leader 会把规范沉淀为工程护栏。",
		].join("\n");

		const stripped = stripImagesFromMarkdown(markdown);
		expect(stripped).not.toContain("ChatGPT Image");
		expect(stripped).not.toContain("嵌套图");
		expect(stripped).not.toContain("<img");
		expect(stripped).not.toContain("单独HTML图");

		const slides = paginateMarkdownToSlides(markdown, getCardTheme("editorial"));
		const serialized = JSON.stringify(slides);
		expect(serialized).not.toContain("ChatGPT Image");
		expect(serialized).not.toContain("嵌套图");
		expect(serialized).not.toContain("单独HTML图");
		expect(serialized).toContain("真正的 Team Leader");
	});

	it("splits long articles 1:1 across consecutive cards without truncating text or overflowing card height", () => {
		const theme = getCardTheme("editorial");
		const config = createEstimationConfig(theme, XIAOHONGSHU_CARD_FORMAT);
		const paragraphs = Array.from({ length: 14 }, (_, idx) => (
			`第${idx + 1}段唯一标记：很多技术极强的同学在 Code Review 时面对组员略显笨拙的抽象，容易产生技术洁癖并在深夜悄悄重写全部逻辑。`
		));
		const codeLines = Array.from({ length: 12 }, (_, idx) => `const rule${idx + 1} = "check-${idx + 1}";`);
		const markdown = [
			"# 1:1 完整复刻测试",
			"",
			"## 深夜偷偷重写组员的代码？",
			"",
			...paragraphs,
			"",
			"```ts",
			...codeLines,
			"```",
		].join("\n\n");

		const slides = paginateMarkdownToSlides(markdown, theme);
		expect(slides.length).toBeGreaterThan(2);
		expect(slides.length).toBeLessThanOrEqual(18);

		const allRenderedText = slides
			.filter((s) => s.type === "content")
			.flatMap((s) => (s.type === "content" ? s.blocks.map((b) => b.content) : []))
			.join("\n");

		// 1:1 faithful reproduction: every single paragraph marker AND every code line must survive without truncation!
		for (let i = 1; i <= 14; i++) {
			expect(allRenderedText).toContain(`第${i}段唯一标记`);
		}
		for (let i = 1; i <= 12; i++) {
			expect(allRenderedText).toContain(`const rule${i} = "check-${i}";`);
		}

		// Every content slide must fit safely inside the 1242x1660 card content area (~1314px) with zero clipping.
		for (const slide of slides) {
			if (slide.type !== "content") continue;
			expect(slide.trimmed).toBe(false);
			const totalHeight = estimateBlocksTotalHeight(slide.blocks, config);
			expect(totalHeight).toBeLessThanOrEqual(1260);
		}
	});

	it("never slices an English word in half when shortening Xiaohongshu titles", () => {
		const shortened = shortenXiaohongshuTitle("为什么技术极强的前端，往往当不好前端 Team Leader？", 20);
		expect(Array.from(shortened).length).toBeLessThanOrEqual(20);
		expect(shortened).not.toMatch(/前端\s*T$/);
		expect(shortened).toBe("为什么技术极强的前端，往往当不好前端");

		expect(shortenXiaohongshuTitle("技术极强的前端，为何难当好TL？", 20)).toBe("技术极强的前端，为何难当好TL？");
	});
});
