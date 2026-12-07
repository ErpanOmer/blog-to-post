import { Cpu, Database, Globe } from "lucide-react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { AIConfigurationPanel } from "@/react-app/components/AIConfigurationPanel";
import { PlatformPublishSettingsPanel } from "@/react-app/components/PlatformPublishSettingsPanel";
import { BackupSettingsPanel } from "@/react-app/components/BackupSettingsPanel";

export function PlatformSettings() {
	return (
		<div className="space-y-5 page-enter">
			<Tabs defaultValue="ai" className="space-y-5">
				<TabsList className="grid h-auto w-full grid-cols-3 gap-1">
					<TabsTrigger value="ai" className="gap-1.5"><Cpu className="h-3.5 w-3.5" />智能设置</TabsTrigger>
					<TabsTrigger value="publish" className="gap-1.5"><Globe className="h-3.5 w-3.5" />发布设置</TabsTrigger>
					<TabsTrigger value="system" className="gap-1.5"><Database className="h-3.5 w-3.5" />数据备份</TabsTrigger>
				</TabsList>

				<TabsContent value="ai" className="space-y-4">
					<AIConfigurationPanel />
				</TabsContent>

				<TabsContent value="publish" className="space-y-4">
					<PlatformPublishSettingsPanel />
				</TabsContent>

				<TabsContent value="system" className="space-y-4">
					<BackupSettingsPanel />
				</TabsContent>
			</Tabs>
		</div>
	);
}
