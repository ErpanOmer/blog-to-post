import type { CSSProperties, ReactNode } from "react";
import { visualCharLength } from "./estimator";
import { computeImageBoxSize, normalizeImageUrl, resolveCardImageSrc } from "./images";
import {
	XIAOHONGSHU_CARD_FORMAT,
	type CardSlide,
	type CardTheme,
	type ContentBlock,
	type ImageDimensionsMap,
} from "./types";

interface SlideRendererProps {
	slide: CardSlide;
	theme: CardTheme;
	imageDimensions?: ImageDimensionsMap;
}

function computeCoverTitleFontSize(title: string, baseSize: number): number {
	const units = visualCharLength(title);
	if (units <= 12) return Math.round(baseSize * 1.12);
	if (units <= 17) return Math.round(baseSize * 1.0);
	if (units <= 22) return Math.round(baseSize * 0.9);
	return Math.round(baseSize * 0.78);
}

function renderInlineMarkdown(text: string, theme: CardTheme): ReactNode[] {
	const parts: ReactNode[] = [];
	const regex = /(\*\*[^*]+\*\*|~~[^~]+~~|`[^`]+`|\*[^*]+\*)/g;
	let lastIndex = 0;
	let match: RegExpExecArray | null;
	let key = 0;

	while ((match = regex.exec(text)) !== null) {
		if (match.index > lastIndex) {
			parts.push(text.slice(lastIndex, match.index));
		}
		const token = match[0];
		if (token.startsWith("**") && token.endsWith("**")) {
			parts.push(
				<strong key={key++} style={{ color: theme.colors.titleColor, fontWeight: 700 }}>
					{token.slice(2, -2)}
				</strong>,
			);
		} else if (token.startsWith("~~") && token.endsWith("~~")) {
			parts.push(
				<del key={key++} style={{ color: theme.colors.mutedColor, textDecoration: "line-through" }}>
					{token.slice(2, -2)}
				</del>,
			);
		} else if (token.startsWith("`") && token.endsWith("`")) {
			parts.push(
				<code
					key={key++}
					style={{
						backgroundColor: theme.colors.codeBackground,
						color: theme.colors.codeForeground,
						border: `1px solid ${theme.colors.codeBorder}`,
						fontFamily: theme.typography.codeFontFamily,
						fontSize: `${Math.round(theme.typography.bodySize * 0.82)}px`,
						padding: "2px 9px",
						borderRadius: "6px",
					}}
				>
					{token.slice(1, -1)}
				</code>,
			);
		} else if (token.startsWith("*") && token.endsWith("*")) {
			parts.push(
				<em key={key++} style={{ fontStyle: "italic" }}>
					{token.slice(1, -1)}
				</em>,
			);
		}
		lastIndex = regex.lastIndex;
	}

	if (lastIndex < text.length) {
		parts.push(text.slice(lastIndex));
	}

	return parts.length > 0 ? parts : [text];
}

function renderBlock(
	block: ContentBlock,
	index: number,
	theme: CardTheme,
	contentWidth: number,
	imageDimensions?: ImageDimensionsMap,
): ReactNode {
	const { colors, typography, layout } = theme;
	const marginBottom = `${layout.blockSpacing}px`;

	switch (block.kind) {
		case "heading": {
			const isH2 = block.level === 2;
			const levelFactor = block.level === 4 ? 0.8 : block.level === 3 ? 0.88 : 1;
			const headingSize = Math.round(typography.contentTitleSize * levelFactor);
			return (
				<h2
					key={index}
					style={{
						margin: `${index === 0 ? 0 : isH2 ? 14 : 8}px 0 ${marginBottom} 0`,
						color: colors.titleColor,
						fontFamily: typography.titleFontFamily,
						fontSize: `${headingSize}px`,
						fontWeight: 700,
						lineHeight: 1.4,
						letterSpacing: "0.01em",
						display: "flex",
						alignItems: "flex-start",
						gap: isH2 ? "14px" : "0px",
					}}
				>
					{isH2 ? (
						<span
							style={{
								display: "inline-block",
								width: "6px",
								minWidth: "6px",
								height: `${Math.round(headingSize * 0.86)}px`,
								marginTop: "9px",
								borderRadius: "999px",
								backgroundColor: colors.accentColor,
							}}
						/>
					) : null}
					<span>{block.content}</span>
				</h2>
			);
		}

		case "paragraph":
			return (
				<p
					key={index}
					style={{
						margin: `0 0 ${marginBottom} 0`,
						color: colors.bodyColor,
						fontFamily: typography.bodyFontFamily,
						fontSize: `${typography.bodySize}px`,
						lineHeight: typography.lineHeight,
						textAlign: "justify",
						textJustify: "inter-character",
						wordBreak: "break-word",
						whiteSpace: "pre-line",
					}}
				>
					{renderInlineMarkdown(block.content, theme)}
				</p>
			);

		case "image": {
			const normalizedSrc = normalizeImageUrl(block.src ?? "");
			const proxiedSrc = resolveCardImageSrc(normalizedSrc);
			const dim = normalizedSrc ? imageDimensions?.[normalizedSrc] : undefined;
			const box = dim && dim.width > 0 && dim.height > 0
				? computeImageBoxSize(dim.width, dim.height, contentWidth, layout.maxImageHeight)
				: null;

			return (
				<figure
					key={index}
					style={{
						margin: `0 0 ${marginBottom} 0`,
						padding: "8px 0",
						display: "flex",
						flexDirection: "column",
						alignItems: "center",
					}}
				>
					{dim?.failed || !proxiedSrc ? (
						<div
							style={{
								width: "100%",
								height: "96px",
								borderRadius: "10px",
								border: `1.5px dashed ${colors.imageBorder}`,
								backgroundColor: colors.imageBackground,
								display: "flex",
								alignItems: "center",
								justifyContent: "center",
								color: colors.mutedColor,
								fontSize: "24px",
							}}
						>
							图片加载失败
						</div>
					) : (
						<img
							src={proxiedSrc}
							alt={block.alt || ""}
							style={{
								display: "block",
								width: box ? `${box.width}px` : "auto",
								height: box ? `${box.height}px` : "auto",
								maxWidth: "100%",
								maxHeight: `${layout.maxImageHeight}px`,
								objectFit: "contain",
								borderRadius: "10px",
								border: `1px solid ${colors.imageBorder}`,
								backgroundColor: colors.imageBackground,
							}}
						/>
					)}
					{block.caption ? (
						<figcaption
							style={{
								marginTop: "12px",
								fontSize: "24px",
								lineHeight: 1.4,
								color: colors.mutedColor,
								textAlign: "center",
								maxWidth: "92%",
							}}
						>
							{block.caption}
						</figcaption>
					) : null}
				</figure>
			);
		}

		case "list": {
			const items = block.items ?? block.content.split("\n");
			const startNumber = block.orderedStart ?? 1;
			return (
				<div
					key={index}
					style={{
						margin: `0 0 ${marginBottom} 0`,
						display: "flex",
						flexDirection: "column",
						gap: "12px",
					}}
				>
					{items.map((item, itemIdx) => (
						<div
							key={itemIdx}
							style={{
								display: "flex",
								alignItems: "flex-start",
								gap: "14px",
								color: colors.bodyColor,
								fontFamily: typography.bodyFontFamily,
								fontSize: `${typography.bodySize}px`,
								lineHeight: typography.lineHeight,
							}}
						>
							<span
								style={{
									color: colors.accentColor,
									fontWeight: 600,
									flexShrink: 0,
									minWidth: block.ordered ? "38px" : "20px",
								}}
							>
								{block.ordered ? `${startNumber + itemIdx}.` : "•"}
							</span>
							<span style={{ flex: 1, wordBreak: "break-word", textAlign: "justify" }}>
								{renderInlineMarkdown(item, theme)}
							</span>
						</div>
					))}
				</div>
			);
		}

		case "blockquote":
			return (
				<blockquote
					key={index}
					style={{
						margin: `0 0 ${marginBottom} 0`,
						padding: "20px 26px",
						borderLeft: `4px solid ${colors.blockquoteBorder}`,
						backgroundColor: colors.blockquoteBackground,
						borderRadius: "0 10px 10px 0",
						color: colors.blockquoteText,
						fontFamily: typography.titleFontFamily,
						fontSize: `${Math.round(typography.bodySize * 0.94)}px`,
						lineHeight: typography.lineHeight,
						wordBreak: "break-word",
						whiteSpace: "pre-line",
					}}
				>
					{renderInlineMarkdown(block.content, theme)}
				</blockquote>
			);

		case "code":
			return (
				<div
					key={index}
					style={{
						margin: `0 0 ${marginBottom} 0`,
						backgroundColor: colors.codeBackground,
						border: `1px solid ${colors.codeBorder}`,
						borderRadius: "12px",
						overflow: "hidden",
					}}
				>
					{block.lang?.trim() ? (
						<div
							style={{
								padding: "8px 20px 0 20px",
								fontSize: "20px",
								fontFamily: typography.codeFontFamily,
								color: colors.mutedColor,
								textTransform: "lowercase",
							}}
						>
							{block.lang.trim()}
						</div>
					) : null}
					<pre
						style={{
							margin: 0,
							padding: block.lang?.trim() ? "10px 24px 22px 24px" : "22px 24px",
							color: colors.codeForeground,
							fontFamily: typography.codeFontFamily,
							fontSize: `${typography.codeSize}px`,
							lineHeight: 1.54,
							whiteSpace: "pre-wrap",
							wordBreak: "break-all",
							overflow: "hidden",
						}}
					>
						<code>{block.content}</code>
					</pre>
				</div>
			);

		case "table": {
			const headers = block.headers ?? [];
			const rows = block.rows ?? [];
			return (
				<table
					key={index}
					style={{
						width: "100%",
						borderCollapse: "collapse",
						margin: `0 0 ${marginBottom} 0`,
						fontFamily: typography.bodyFontFamily,
						fontSize: `${Math.round(typography.bodySize * 0.8)}px`,
						color: colors.bodyColor,
						borderTop: `2px solid ${colors.titleColor}`,
						borderBottom: `2px solid ${colors.titleColor}`,
					}}
				>
					{headers.length > 0 && (
						<thead>
							<tr>
								{headers.map((header, idx) => (
									<th
										key={idx}
										style={{
											textAlign: "left",
											padding: "12px 14px",
											borderBottom: `1.5px solid ${colors.hairlineColor}`,
											color: colors.titleColor,
											fontWeight: 700,
										}}
									>
										{header}
									</th>
								))}
							</tr>
						</thead>
					)}
					<tbody>
						{rows.map((row, rIdx) => (
							<tr key={rIdx}>
								{row.map((cell, cIdx) => (
									<td
										key={cIdx}
										style={{
											padding: "11px 14px",
											borderBottom: rIdx < rows.length - 1 ? `1px solid ${colors.hairlineColor}` : "none",
										}}
									>
										{cell}
									</td>
								))}
							</tr>
						))}
					</tbody>
				</table>
			);
		}

		case "thematic-break":
			return (
				<div
					key={index}
					style={{
						margin: `4px 0 ${marginBottom} 0`,
						height: "34px",
						display: "flex",
						alignItems: "center",
						justifyContent: "center",
						gap: "24px",
						color: colors.mutedColor,
						fontSize: "24px",
						letterSpacing: "0.3em",
					}}
				>
					<span>·</span>
					<span>·</span>
					<span>·</span>
				</div>
			);

		default:
			return null;
	}
}

export function SlideRenderer({ slide, theme, imageDimensions }: SlideRendererProps) {
	const { colors, typography, layout } = theme;
	const contentWidth = XIAOHONGSHU_CARD_FORMAT.width - layout.paddingX * 2;

	const frameStyle: CSSProperties = {
		width: `${XIAOHONGSHU_CARD_FORMAT.width}px`,
		height: `${XIAOHONGSHU_CARD_FORMAT.height}px`,
		background: slide.type === "cover" ? colors.coverBackground : colors.pageBackground,
		padding: `${layout.paddingTop}px ${layout.paddingX}px ${layout.paddingBottom}px ${layout.paddingX}px`,
		boxSizing: "border-box",
		display: "flex",
		flexDirection: "column",
		justifyContent: "space-between",
		overflow: "hidden",
		fontFamily: typography.bodyFontFamily,
		position: "relative",
	};

	if (slide.type === "cover") {
		const coverFontSize = computeCoverTitleFontSize(slide.title, typography.coverTitleSize);
		return (
			<div style={frameStyle}>
				{/* Delicate left book-spine accent rule */}
				<div
					style={{
						position: "absolute",
						left: 0,
						top: 0,
						bottom: 0,
						width: "12px",
						backgroundColor: colors.accentColor,
						opacity: 0.22,
					}}
				/>
				{/* Inner editorial book-cover hairline frame */}
				<div
					style={{
						position: "absolute",
						inset: "44px",
						border: `1.5px solid ${colors.hairlineColor}`,
						borderRadius: "6px",
						pointerEvents: "none",
					}}
				/>

				{/* Top minimal cover spacing */}
				<div style={{ height: `${layout.headerHeight}px` }} />

				{/* Centered book title */}
				<div
					style={{
						flex: 1,
						display: "flex",
						flexDirection: "column",
						justifyContent: "center",
						alignItems: "center",
						textAlign: "center",
						padding: "0 48px",
					}}
				>
					<div
						style={{
							display: "flex",
							alignItems: "center",
							gap: "18px",
							marginBottom: "64px",
						}}
					>
						<span style={{ width: "64px", height: "2px", backgroundColor: colors.accentColor, opacity: 0.45 }} />
						<span style={{ width: "12px", height: "12px", borderRadius: "2px", transform: "rotate(45deg)", backgroundColor: colors.accentColor }} />
						<span style={{ width: "64px", height: "2px", backgroundColor: colors.accentColor, opacity: 0.45 }} />
					</div>

					<h1
						style={{
							margin: 0,
							maxWidth: "940px",
							color: colors.titleColor,
							fontFamily: typography.titleFontFamily,
							fontSize: `${coverFontSize}px`,
							fontWeight: 700,
							lineHeight: 1.4,
							letterSpacing: "0.03em",
							wordBreak: "break-word",
							textWrap: "balance",
						}}
					>
						{slide.title}
					</h1>

					<div
						style={{
							width: "96px",
							height: "5px",
							borderRadius: "999px",
							backgroundColor: colors.accentColor,
							marginTop: "68px",
							opacity: 0.85,
						}}
					/>
				</div>

				{/* Quiet book-cover page footer */}
				<div
					style={{
						display: "flex",
						alignItems: "center",
						justifyContent: "space-between",
						height: `${layout.footerHeight}px`,
						padding: "0 20px",
						color: colors.mutedColor,
						fontSize: "23px",
						fontVariantNumeric: "tabular-nums",
					}}
				>
					<span>共 {slide.totalPages} 页</span>
					<span>
						{slide.pageNumber} / {slide.totalPages}
					</span>
				</div>
			</div>
		);
	}

	const showBookTitle = Boolean(slide.bookTitle && slide.bookTitle !== slide.title);

	return (
		<div style={frameStyle}>
			{/* WeRead-style running chapter header */}
			<header
				style={{
					display: "flex",
					alignItems: "center",
					justifyContent: "space-between",
					gap: "24px",
					height: `${layout.headerHeight}px`,
					paddingBottom: "12px",
					borderBottom: `1px solid ${colors.hairlineColor}`,
					flexShrink: 0,
				}}
			>
				<span
					style={{
						fontSize: "24px",
						fontWeight: 500,
						fontFamily: typography.titleFontFamily,
						color: colors.mutedColor,
						letterSpacing: "0.02em",
						whiteSpace: "nowrap",
						overflow: "hidden",
						textOverflow: "ellipsis",
						minWidth: 0,
						flex: 1,
					}}
				>
					{slide.title}
				</span>
				{showBookTitle ? (
					<span
						style={{
							fontSize: "21px",
							color: colors.mutedColor,
							opacity: 0.72,
							whiteSpace: "nowrap",
							overflow: "hidden",
							textOverflow: "ellipsis",
							maxWidth: "36%",
							flexShrink: 0,
						}}
					>
						{slide.bookTitle}
					</span>
				) : null}
			</header>

			{/* Main continuous book body */}
			<main
				style={{
					flex: 1,
					padding: "24px 0 20px 0",
					overflow: "hidden",
				}}
			>
				{slide.blocks.map((block, idx) => renderBlock(block, idx, theme, contentWidth, imageDimensions))}
			</main>

			{/* WeRead-style running page-number & reading-progress footer */}
			<footer
				style={{
					display: "flex",
					alignItems: "center",
					justifyContent: "space-between",
					height: `${layout.footerHeight}px`,
					paddingTop: "12px",
					borderTop: `1px solid ${colors.hairlineColor}`,
					color: colors.mutedColor,
					fontSize: "23px",
					fontVariantNumeric: "tabular-nums",
					flexShrink: 0,
				}}
			>
				<div style={{ display: "flex", alignItems: "center", gap: "14px" }}>
					<div
						style={{
							width: "76px",
							height: "4px",
							borderRadius: "999px",
							backgroundColor: colors.progressTrack,
							overflow: "hidden",
						}}
					>
						<div
							style={{
								width: `${Math.max(4, Math.min(100, slide.readingProgress))}%`,
								height: "100%",
								borderRadius: "999px",
								backgroundColor: colors.accentColor,
								opacity: 0.75,
							}}
						/>
					</div>
					<span>{slide.readingProgress}%</span>
				</div>

				<span>
					{slide.pageNumber} / {slide.totalPages}
				</span>
			</footer>
		</div>
	);
}
