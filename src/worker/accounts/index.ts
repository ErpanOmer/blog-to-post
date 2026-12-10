import { accountServiceRegistry, registerAccountService, getAccountService } from "@/worker/accounts/registry";
import type {
	AccountInfo,
	AccountStatus,
	ArticleDraft,
	Article,
	VerifyResult,
	ArticlePublishResult,
	ImageUploadResult,
	AccountService,
	AccountServiceConstructor
} from "@/worker/accounts/types";

export type {
	AccountInfo,
	AccountStatus,
	ArticleDraft,
	Article,
	VerifyResult,
	ArticlePublishResult,
	ImageUploadResult,
	AccountService,
	AccountServiceConstructor
};

export {
	accountServiceRegistry,
	registerAccountService,
	getAccountService,
};

import "./juejin";
import "./zhihu";
import "./wechat";
import "./wechat-v2";
import "./csdn";
import "./cnblogs";
import "./segmentfault";
import "./cto51";
import "./website";
import "./xiaohongshu";

export type { JuejinUserInfo, ZhihuUserInfo, WechatUserInfo, CSDNUserInfo } from "@/worker/accounts/abstract";
