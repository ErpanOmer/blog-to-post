import { useEffect, useState } from "react";
import { ArrowLeft, BookOpen, Layers, Loader2, PanelRight, Rocket, Save, Settings2, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { cn } from "@/lib/utils";
import { ArticleEditor } from "@/react-app/components/ArticleEditor";
import { ArticleAISettingsDialog } from "@/react-app/components/ArticleAISettingsDialog";
import { GenerationPanel } from "@/react-app/components/GenerationPanel";
import { TitleGenerator } from "@/react-app/components/TitleGenerator";
import { XiaohongshuCardStudioDialog } from "@/react-app/features/xiaohongshu/XiaohongshuCardStudioDialog";
import { XiaohongshuPreviewSidebar } from "@/react-app/features/xiaohongshu/XiaohongshuPreviewSidebar";
import { useXiaohongshuWorkbench } from "@/react-app/features/xiaohongshu/useXiaohongshuWorkbench";
import type { Article } from "@/react-app/types";

interface ArticleEditorPageProps {
  draft: Article | null;
  isGenerating: boolean;
  isSaving: boolean;
  isDirty: boolean;
  isDraftSaveable: boolean;
  isPublishReady: boolean;
  onBack: () => void;
  onTitleChange: (title: string) => void;
  onArticleUpdate: (updates: Partial<Article>) => void;
  onSave: () => Promise<Article | null> | void;
  onSaveDraftSilently?: () => Promise<Article | null>;
  onQuickPublish: () => void;
}

export function ArticleEditorPage({
  draft,
  isGenerating,
  isSaving,
  isDirty,
  isDraftSaveable,
  isPublishReady,
  onBack,
  onTitleChange,
  onArticleUpdate,
  onSave,
  onSaveDraftSilently,
  onQuickPublish,
}: ArticleEditorPageProps) {
  const hasTitle = Boolean(draft?.title?.trim());
  const [showExitConfirm, setShowExitConfirm] = useState(false);
  const [showAISettings, setShowAISettings] = useState(false);
  const [showXhsSidebar, setShowXhsSidebar] = useState(false);
  const [showXhsStudio, setShowXhsStudio] = useState(false);
  const editorDisabled = isGenerating || isSaving;

  const xhsWorkbench = useXiaohongshuWorkbench({
    article: draft,
    enabled: Boolean(draft),
    onEnsureSaved: async () => {
      if (onSaveDraftSilently) {
        const saved = await onSaveDraftSilently();
        return saved ?? draft;
      }
      const saved = await onSave();
      return saved ?? draft;
    },
  });

  // 保护机制：如果用户试图关闭页面或刷新，给出浏览器原生提示
  useEffect(() => {
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (isDirty) {
        e.preventDefault();
        e.returnValue = "";
        return "";
      }
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [isDirty]);

  const handleBackClick = () => {
    if (isDirty) {
      setShowExitConfirm(true);
    } else {
      onBack();
    }
  };

  const handleConfirmExit = () => {
    setShowExitConfirm(false);
    onBack();
  };

  return (
    <div className="flex h-full w-full flex-1 flex-col bg-design-background page-enter">
      {/* 沉浸式顶部栏 */}
      <div className="shrink-0 border-b border-design-border bg-white/85 px-4 py-2.5 backdrop-blur-xl md:px-5">
        <div className="mx-auto flex w-full items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-3">
            <Button variant="ghost" size="sm" type="button" onClick={handleBackClick} className="gap-1.5 text-design-textSecondary hover:bg-design-background hover:text-design-text">
              <ArrowLeft className="h-4 w-4" />
              <span className="hidden md:inline">返回</span>
            </Button>

            <div className="h-4 w-px bg-design-border" />

            <div className="icon-tile flex h-8 w-8 shrink-0 items-center justify-center rounded-lg">
              <Sparkles className="h-4 w-4" />
            </div>

            <div className="min-w-0">
              <h1 className="truncate text-[14px] font-semibold leading-tight text-design-text">文章编辑工作台</h1>
              <p className="truncate text-[12px] text-design-neutral">
                {hasTitle ? "正在编辑并准备分发" : "请先输入一个好标题"}
                {isDirty && <span className="ml-2 font-medium text-amber-500">* 有未保存的更改</span>}
                <span className="ml-2 text-emerald-500">实时备份已开启</span>
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setShowXhsSidebar((prev) => !prev)}
              disabled={editorDisabled || !isDraftSaveable}
              title={!isDraftSaveable ? "请先填写标题或正文" : "展开/收起右侧小红书 3:4 书页实时预览"}
              type="button"
              className={cn(
                "gap-1.5",
                showXhsSidebar && "border-brand-500 bg-brand-50 text-brand-600 hover:bg-brand-50 hover:text-brand-700",
              )}
            >
              <PanelRight className="h-3.5 w-3.5" />
              <span className="hidden lg:inline">小红书预览</span>
              {isDraftSaveable ? (
                <span
                  className={cn(
                    "rounded px-1.5 py-0.5 text-[11px] tabular-nums leading-none",
                    showXhsSidebar ? "bg-brand-500 text-white" : "bg-design-background text-design-textSecondary",
                  )}
                >
                  {xhsWorkbench.slides.length}页
                </span>
              ) : null}
            </Button>

            <Button
              variant="outline"
              size="sm"
              onClick={() => setShowXhsStudio(true)}
              disabled={editorDisabled || !isDraftSaveable}
              title={!isDraftSaveable ? "请先填写标题或正文" : "打开小红书 3:4 图文卡片全屏工作台"}
              type="button"
              className="gap-1.5"
            >
              {showXhsSidebar ? <Layers className="h-3.5 w-3.5" /> : <BookOpen className="h-3.5 w-3.5" />}
              <span className="hidden md:inline">小红书工作台</span>
            </Button>

            <Button
              variant="outline"
              size="sm"
              onClick={() => setShowAISettings(true)}
              disabled={editorDisabled}
              type="button"
              className="gap-1.5"
            >
              <Settings2 className="h-3.5 w-3.5" />
              <span className="hidden xl:inline">AI 设置</span>
            </Button>

            <Button
              variant="outline"
              size="sm"
              onClick={() => void onSave()}
              disabled={!isDraftSaveable || isSaving || isGenerating}
              title={!isDraftSaveable ? "请至少填写标题或正文" : "保存当前草稿"}
              type="button"
              className="gap-1.5"
            >
              {isSaving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
              <span className="hidden md:inline">保存草稿</span>
            </Button>

            <Button
              variant="default"
              size="sm"
              onClick={onQuickPublish}
              disabled={!isPublishReady || isSaving || isGenerating}
              title={!isPublishReady ? "快速发布前需要补全标题、正文、摘要、标签和封面" : "快速发布"}
              type="button"
              className="gap-1.5"
            >
              <Rocket className="h-3.5 w-3.5" />
              快速发布
            </Button>
          </div>
        </div>
      </div>

      {/* Editor layout */}
      <div
        className={cn(
          "grid min-h-0 flex-1 grid-cols-1 overflow-x-hidden",
          showXhsSidebar
            ? "xl:grid-cols-[clamp(290px,20vw,340px)_minmax(0,1fr)_clamp(296px,22vw,356px)]"
            : "xl:grid-cols-[clamp(380px,20vw,450px)_minmax(0,1fr)]",
        )}
      >
        <aside className="min-w-0 overflow-y-auto border-r border-design-border bg-design-background p-4 custom-scrollbar">
          <div className="space-y-3">
            <TitleGenerator title={draft?.title ?? ""} onTitleChange={onTitleChange} disabled={editorDisabled} hideAIActions />
          </div>
          <GenerationPanel article={draft} onArticleUpdate={onArticleUpdate} disabled={editorDisabled} />
        </aside>

        <section className="min-w-0 overflow-y-auto bg-white p-4 lg:p-5 xl:p-6 custom-scrollbar">
          <ArticleEditor article={draft} onChange={onArticleUpdate} disabled={editorDisabled} hideAIActions />
        </section>

        {showXhsSidebar ? (
          <XiaohongshuPreviewSidebar
            workbench={xhsWorkbench}
            studioOpen={showXhsStudio}
            onOpenStudio={() => setShowXhsStudio(true)}
            onClose={() => setShowXhsSidebar(false)}
            disabled={editorDisabled}
          />
        ) : null}
      </div>

      <ConfirmDialog
        open={showExitConfirm}
        onOpenChange={setShowExitConfirm}
        title="放弃未保存的更改？"
        description="如果你现在离开，刚刚编辑的内容将会丢失。建议先点击「保存草稿」。"
        confirmLabel="强制离开"
        cancelLabel="继续编辑"
        variant="destructive"
        onConfirm={handleConfirmExit}
      />
      <ArticleAISettingsDialog open={showAISettings} onOpenChange={setShowAISettings} />
      <XiaohongshuCardStudioDialog
        open={showXhsStudio}
        onOpenChange={setShowXhsStudio}
        article={draft}
        workbench={xhsWorkbench}
      />
    </div>
  );
}
