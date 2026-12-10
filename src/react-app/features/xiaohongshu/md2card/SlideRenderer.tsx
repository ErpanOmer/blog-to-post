import type { CSSProperties, ReactNode } from "react";
import { visualCharLength } from "./estimator";
import {
	XIAOHONGSHU_CARD_FORMAT,
	type CardSlide,
	type CardTheme,
	type ContentBlock,
} from "./types";

interface SlideRendererProps {
	slide: CardSlide;
	theme: CardTheme;
	footerLabel?: string;
}

function computeCoverTitleFontSize(title: string, baseSize: number): number {
	const units = visualCharLength(title);
	if (units <= 12) return Math.round(baseSize * 1.15); // ~110px -> 1-2 bold lines
	if (units <= 17) return Math.round(baseSize * 1.02); // ~98px -> 2 lines
	if (units <= 22) return Math.round(baseSize * 0.92); // ~88px -> 2-3 lines
	return Math.round(baseSize * 0.79); // ~76px -> <=3 lines
}

function renderInlineMarkdown(text: string, theme: CardTheme): ReactNode[] {
	const parts: ReactNode[] = [];
	const regex = /(\*\*[^*]+\*\*|`[^`]+`|\*[^*]+\*)/g;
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
		} else if (token.startsWith("`") && token.endsWith("`")) {
			parts.push(
				<code
					key={key++}
					style={{
						backgroundColor: theme.colors.codeBackground,
						color: theme.colors.codeForeground,
						fontFamily: theme.typography.codeFontFamily,
						fontSize: `${Math.round(theme.typography.bodySize * 0.84)}px`,
						padding: "3px 10px",
						borderRadius: "8px",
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

function renderBlock(block: ContentBlock, index: number, theme: CardTheme): ReactNode {
	const { colors, typography } = theme;
	const marginBottom = `${theme.layout.blockSpacing}px`;

	switch (block.kind) {
		case "heading": {
			const headingSize = block.level === 2
				? typography.contentTitleSize
				: Math.round(typography.contentTitleSize * 0.88);
			return (
				<h2
					key={index}
					style={{
						margin: `0 0 ${marginBottom} 0`,
						color: colors.titleColor,
						fontFamily: typography.titleFontFamily,
						fontSize: `${headingSize}px`,
						fontWeight: 700,
						lineHeight: 1.38,
						display: "flex",
						alignItems: "flex-start",
						gap: "14px",
					}}
				>
					<span
						style={{
							display: "inline-block",
							width: "8px",
							minWidth: "8px",
							height: `${Math.round(headingSize * 0.88)}px`,
							marginTop: "9px",
							borderRadius: "999px",
							backgroundColor: colors.accentColor,
						}}
					/>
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
						wordBreak: "break-word",
					}}
				>
					{renderInlineMarkdown(block.content, theme)}
				</p>
			);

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
								gap: "16px",
								color: colors.bodyColor,
								fontFamily: typography.bodyFontFamily,
								fontSize: `${typography.bodySize}px`,
								lineHeight: typography.lineHeight,
							}}
						>
							<span
								style={{
									color: colors.accentColor,
									fontWeight: 700,
									flexShrink: 0,
									minWidth: block.ordered ? "40px" : "22px",
								}}
							>
								{block.ordered ? `${startNumber + itemIdx}.` : "•"}
							</span>
							<span style={{ flex: 1, wordBreak: "break-word" }}>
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
						borderLeft: `6px solid ${colors.blockquoteBorder}`,
						backgroundColor: colors.blockquoteBackground,
						borderRadius: "0 14px 14px 0",
						color: colors.subtitleColor,
						fontFamily: typography.bodyFontFamily,
						fontSize: `${Math.round(typography.bodySize * 0.94)}px`,
						lineHeight: typography.lineHeight,
						wordBreak: "break-word",
					}}
				>
					{renderInlineMarkdown(block.content, theme)}
				</blockquote>
			);

		case "code":
			return (
				<pre
					key={index}
					style={{
						margin: `0 0 ${marginBottom} 0`,
						padding: "22px 26px",
						backgroundColor: colors.codeBackground,
						color: colors.codeForeground,
						borderRadius: "16px",
						fontFamily: typography.codeFontFamily,
						fontSize: `${typography.codeSize}px`,
						lineHeight: 1.52,
						whiteSpace: "pre-wrap",
						wordBreak: "break-all",
						overflow: "hidden",
					}}
				>
					<code>{block.content}</code>
				</pre>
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
						fontSize: `${Math.round(typography.bodySize * 0.80)}px`,
						color: colors.bodyColor,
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
											borderBottom: `2px solid ${colors.accentColor}`,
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
											padding: "10px 14px",
											borderBottom: `1px solid ${colors.cardBorder}`,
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
				<hr
					key={index}
					style={{
						border: "none",
						borderTop: `1.5px solid ${colors.cardBorder}`,
						margin: `4px 0 ${marginBottom} 0`,
					}}
				/>
			);

		default:
			return null;
	}
}

function applyDensityScale(theme: CardTheme, scale = 1): CardTheme {
	if (!scale || scale >= 0.995) return theme;
	const clamped = Math.max(0.84, Math.min(1, scale));
	return {
		...theme,
		typography: {
			...theme.typography,
			contentTitleSize: Math.round(theme.typography.contentTitleSize * clamped),
			bodySize: Math.round(theme.typography.bodySize * clamped),
			codeSize: Math.round(theme.typography.codeSize * clamped),
			lineHeight: Number(Math.max(1.54, theme.typography.lineHeight * (0.94 + 0.06 * clamped)).toFixed(2)),
		},
		layout: {
			...theme.layout,
			blockSpacing: Math.max(14, Math.round(theme.layout.blockSpacing * clamped)),
		},
	};
}

export function SlideRenderer({ slide, theme, footerLabel = "" }: SlideRendererProps) {
	const { colors, typography, layout } = theme;
	const background = slide.type === "cover" ? colors.coverBackground : colors.contentBackground;
	const normalizedFooterLabel = footerLabel.trim();

	const frameStyle: CSSProperties = {
		width: `${XIAOHONGSHU_CARD_FORMAT.width}px`,
		height: `${XIAOHONGSHU_CARD_FORMAT.height}px`,
		background,
		padding: `${layout.padding}px`,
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
				<div
					style={{
						display: "flex",
						alignItems: "center",
						justifyContent: "space-between",
						height: `${layout.headerHeight}px`,
					}}
				>
					<span
						style={{
							display: "inline-flex",
							alignItems: "center",
							gap: "12px",
							fontSize: "24px",
							fontWeight: 600,
							color: colors.subtitleColor,
							letterSpacing: "0.06em",
						}}
					>
						<span
							style={{
								width: "12px",
								height: "12px",
								borderRadius: "999px",
								backgroundColor: colors.accentColor,
							}}
						/>
						精选笔记
					</span>
					<span
						style={{
							fontSize: "22px",
							fontWeight: 600,
							color: colors.footerForeground,
							backgroundColor: colors.footerBackground,
							padding: "6px 18px",
							borderRadius: "999px",
						}}
					>
						{slide.pageNumber} / {slide.totalPages}
					</span>
				</div>

				{/* Centered, framed Title-Only Hero Cover (<= 20 chars, <= 3 lines) */}
				<div
					style={{
						flex: 1,
						margin: "18px 0",
						backgroundColor: colors.cardBackground,
						border: `2px solid ${colors.cardBorder}`,
						borderRadius: `${layout.cardBorderRadius}px`,
						padding: "96px 84px",
						display: "flex",
						flexDirection: "column",
						justifyContent: "center",
						alignItems: "center",
						textAlign: "center",
						position: "relative",
						boxSizing: "border-box",
					}}
				>
					{/* Subtle inner editorial hairline frame */}
					<div
						style={{
							position: "absolute",
							inset: "24px",
							border: `1.5px solid ${colors.cardBorder}`,
							borderRadius: `${Math.max(10, layout.cardBorderRadius - 8)}px`,
							pointerEvents: "none",
							opacity: 0.75,
						}}
					/>

					{/* Top centered accent ornament */}
					<div
						style={{
							display: "flex",
							alignItems: "center",
							gap: "16px",
							marginBottom: "56px",
						}}
					>
						<span style={{ width: "52px", height: "4px", borderRadius: "999px", backgroundColor: colors.accentColor, opacity: 0.45 }} />
						<span style={{ width: "16px", height: "16px", borderRadius: "4px", transform: "rotate(45deg)", backgroundColor: colors.accentColor }} />
						<span style={{ width: "52px", height: "4px", borderRadius: "999px", backgroundColor: colors.accentColor, opacity: 0.45 }} />
					</div>

					<h1
						style={{
							margin: 0,
							maxWidth: "960px",
							color: colors.titleColor,
							fontFamily: typography.titleFontFamily,
							fontSize: `${coverFontSize}px`,
							fontWeight: 800,
							lineHeight: 1.38,
							letterSpacing: "0.02em",
							wordBreak: "break-word",
							textWrap: "balance",
						}}
					>
						{slide.title}
					</h1>

					{/* Bottom centered accent bar */}
					<div
						style={{
							width: "120px",
							height: "10px",
							borderRadius: "999px",
							backgroundColor: colors.accentColor,
							marginTop: "60px",
						}}
					/>
				</div>

				<div
					style={{
						display: "flex",
						alignItems: "center",
						justifyContent: normalizedFooterLabel ? "space-between" : "flex-end",
						height: `${layout.footerHeight}px`,
						padding: "0 24px",
						borderRadius: "14px",
						backgroundColor: colors.footerBackground,
						color: colors.footerForeground,
						fontSize: "22px",
						fontWeight: 500,
					}}
				>
					{normalizedFooterLabel ? <span>{normalizedFooterLabel}</span> : null}
					<span>左滑阅读正文 →</span>
				</div>
			</div>
		);
	}

	const contentTheme = applyDensityScale(theme, slide.densityScale);

	return (
		<div style={frameStyle}>
			<div
				style={{
					display: "flex",
					alignItems: "center",
					justifyContent: "space-between",
					height: `${layout.headerHeight}px`,
					gap: "20px",
				}}
			>
				<span
					style={{
						fontSize: "26px",
						fontWeight: 700,
						color: colors.titleColor,
						whiteSpace: "nowrap",
						overflow: "hidden",
						textOverflow: "ellipsis",
					}}
				>
					{slide.title}
				</span>
				<span
					style={{
						fontSize: "22px",
						fontWeight: 600,
						color: colors.footerForeground,
						backgroundColor: colors.footerBackground,
						padding: "6px 18px",
						borderRadius: "999px",
						flexShrink: 0,
					}}
				>
					{slide.pageNumber} / {slide.totalPages}
				</span>
			</div>

			<div
				style={{
					flex: 1,
					margin: "14px 0",
					backgroundColor: colors.cardBackground,
					border: `2px solid ${colors.cardBorder}`,
					borderRadius: `${layout.cardBorderRadius}px`,
					padding: `${layout.cardPadding}px`,
					overflow: "hidden",
					display: "flex",
					flexDirection: "column",
				}}
			>
				<div
					style={{
						width: "64px",
						height: `${layout.accentBarHeight}px`,
						borderRadius: "999px",
						backgroundColor: colors.accentColor,
						marginBottom: "20px",
						flexShrink: 0,
					}}
				/>
				<div style={{ flex: 1, overflow: "hidden" }}>
					{slide.blocks.map((block, idx) => renderBlock(block, idx, contentTheme))}
				</div>
			</div>

			<div
				style={{
					display: "flex",
					alignItems: "center",
					justifyContent: normalizedFooterLabel ? "space-between" : "flex-end",
					height: `${layout.footerHeight}px`,
					padding: "0 24px",
					borderRadius: "14px",
					backgroundColor: colors.footerBackground,
					color: colors.footerForeground,
					fontSize: "22px",
					fontWeight: 500,
				}}
			>
				{normalizedFooterLabel ? <span>{normalizedFooterLabel}</span> : null}
				<span>
					{slide.pageNumber < slide.totalPages ? "继续左滑 →" : "点赞收藏不迷路"}
				</span>
			</div>
		</div>
	);
}
