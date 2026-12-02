/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { findStoreLazy } from "@webpack";

import { settings } from "./settings";

export const QuestTaskType = {
    STREAM_ON_DESKTOP: "STREAM_ON_DESKTOP",
    PLAY_ON_DESKTOP: "PLAY_ON_DESKTOP",
    PLAY_ON_XBOX: "PLAY_ON_XBOX",
    PLAY_ON_PLAYSTATION: "PLAY_ON_PLAYSTATION",
    PLAY_ON_DESKTOP_V2: "PLAY_ON_DESKTOP_V2",
    WATCH_VIDEO: "WATCH_VIDEO",
    WATCH_VIDEO_ON_MOBILE: "WATCH_VIDEO_ON_MOBILE",
    PLAY_ACTIVITY: "PLAY_ACTIVITY",
    ACHIEVEMENT_IN_GAME: "ACHIEVEMENT_IN_GAME",
    ACHIEVEMENT_IN_ACTIVITY: "ACHIEVEMENT_IN_ACTIVITY",
} as const;

export type QuestTaskTypeValue = typeof QuestTaskType[keyof typeof QuestTaskType];

export const QuestTargetedContent = {
    QUEST_BAR: 1,
    QUESTS_EMBED: 3,
    QUEST_BAR_V2: 10,
    QUEST_HOME_DESKTOP: 11,
} as const;

export type QuestTargetedContentValue = number;

export const QuestTaskJoinOperator = {
    AND: "and",
    OR: "or",
} as const;

export interface QuestTaskApplication {
    id: string;
}

export interface QuestTask {
    type: QuestTaskTypeValue;
    target: number;
    applications?: QuestTaskApplication[];
    eventName?: string;
    assets?: Record<string, unknown>;
    messages?: Record<string, unknown>;
}

export interface QuestTaskConfig {
    tasks: Partial<Record<QuestTaskTypeValue, QuestTask>>;
    joinOperator?: string;
}

export interface QuestRewardItem {
    type?: number;
    orbQuantity?: number;
    messages?: {
        name?: string;
        nameWithArticle?: string;
    };
}

export interface QuestConfig {
    id: string;
    startsAt: string;
    expiresAt: string;
    application?: {
        id: string;
        name?: string;
    };
    messages: {
        questName: string;
        gameTitle?: string;
        gamePublisher?: string;
    };
    taskConfig?: QuestTaskConfig;
    taskConfigV2?: QuestTaskConfig;
    rewardsConfig?: {
        rewards?: QuestRewardItem[];
        rewardsExpireAt?: string;
    };
}

export interface QuestTaskProgress {
    eventName?: string;
    value: number;
    updatedAt?: string;
    completedAt?: string | null;
    heartbeat?: {
        lastBeatAt?: string | null;
        expiresAt?: string | null;
    } | null;
}

export interface QuestUserStatus {
    userId?: string;
    questId: string;
    enrolledAt: string | null;
    completedAt: string | null;
    claimedAt: string | null;
    progress?: Record<string, QuestTaskProgress | undefined>;
}

export interface Quest {
    id: string;
    preview?: boolean;
    config: QuestConfig;
    userStatus: QuestUserStatus | null;
}

export interface QuestStoreLike {
    quests: Map<string, Quest>;
    isQuestAccessSuspended?: boolean;
    questAccessSuspendedUntil?: Date | string | null;
    questEnrollmentBlockedUntil?: Date | string | null;
    getQuest(questId: string): Quest | undefined;
    isEnrolling?(questId: string): boolean;
}

interface ConnectedAccount {
    type: string;
    revoked?: boolean;
}

interface ConnectedAccountsStoreLike {
    getAccounts?(): ConnectedAccount[];
}

interface ActiveStream {
    streamType: string;
    guildId?: string | null;
    channelId: string;
    ownerId: string;
}

interface ApplicationStreamingStoreLike {
    getCurrentUserActiveStream?(): ActiveStream | null;
}

export interface QuestTargetBounds {
    raw: number;
    adjusted: number;
}

export type QuestRunnerKind = "watch" | "play" | "achievement";

export interface SelectedQuestTask {
    task: QuestTask;
    kind: QuestRunnerKind;
    streamKey?: string;
}

export const QuestStore = findStoreLazy("QuestStore") as QuestStoreLike;
const ConnectedAccountsStore = findStoreLazy("ConnectedAccountsStore") as ConnectedAccountsStoreLike;
const ApplicationStreamingStore = findStoreLazy("ApplicationStreamingStore") as ApplicationStreamingStoreLike;

export const VIDEO_LEEWAY_SECONDS = 24;

const injectedDesktopVideoTasks = new WeakSet<object>();

const DISCORD_ASSET_FRAME_RE = /^\s+at\s+(?:[^\s(]+\s+\()?https:\/\/(?:canary\.|ptb\.)?discord\.com\/assets\/[^)\s]+\.js:\d+:\d+\)?$/;
const FORBIDDEN_STACK_TOKENS = [
    "vencord",
    "equicord",
    "questcompleter",
    "questify",
    "chrome-extension://",
    "moz-extension://",
    "userscript",
    "<anonymous>",
    "eval",
];

export function sanitizeStackTrace(rawStack?: unknown): string {
    if (typeof rawStack !== "string" || rawStack.length === 0) {
        return "";
    }

    const lines = rawStack.split("\n");
    const keptFrames: string[] = [];

    for (let i = 1; i < lines.length; i++) {
        const line = lines[i];
        const lower = line.toLowerCase();
        if (FORBIDDEN_STACK_TOKENS.some(token => lower.includes(token))) {
            continue;
        }
        if (DISCORD_ASSET_FRAME_RE.test(line)) {
            keptFrames.push(line);
        }
    }

    if (keptFrames.length === 0) {
        return "";
    }

    return `Error\n${keptFrames.join("\n")}`;
}

export function clampFloat(value: number, precision: number = 6): number {
    return Number(value.toFixed(precision));
}

export function randomBetween(min: number, max: number): number {
    return clampFloat(min + Math.random() * (max - min));
}

export function randomIntBetween(min: number, max: number): number {
    return Math.floor(min + Math.random() * (max - min + 1));
}

export function normalizeQuestName(quest: Quest): string {
    const raw = quest.config?.messages?.questName?.trim() ?? "Quest";
    return raw.replace(/\s+quest$/i, "").trim() || raw;
}

export function refreshQuest(quest: Quest): Quest {
    return QuestStore?.getQuest?.(quest.id) ?? quest;
}

export function isVideoTaskType(taskType: QuestTaskTypeValue): boolean {
    return taskType === QuestTaskType.WATCH_VIDEO || taskType === QuestTaskType.WATCH_VIDEO_ON_MOBILE;
}

export function isInjectedDesktopVideoTask(task: QuestTask): boolean {
    return injectedDesktopVideoTasks.has(task);
}

export function injectDesktopVideoQuestTasks(quests: readonly Quest[]): void {
    for (const quest of quests) {
        const taskConfig = quest.config?.taskConfigV2;
        const tasks = taskConfig?.tasks;
        if (!taskConfig || !tasks) {
            continue;
        }

        const mobileTask = tasks[QuestTaskType.WATCH_VIDEO_ON_MOBILE];
        if (!mobileTask || tasks[QuestTaskType.WATCH_VIDEO]) {
            continue;
        }

        const desktopTask: QuestTask = {
            ...mobileTask,
            type: QuestTaskType.WATCH_VIDEO,
        };
        injectedDesktopVideoTasks.add(desktopTask);

        const nextTasks: Partial<Record<QuestTaskTypeValue, QuestTask>> = {};
        for (const [key, existing] of Object.entries(tasks) as [QuestTaskTypeValue, QuestTask | undefined][]) {
            if (key === QuestTaskType.WATCH_VIDEO_ON_MOBILE) {
                nextTasks[QuestTaskType.WATCH_VIDEO] = desktopTask;
            }
            if (existing) {
                nextTasks[key] = existing;
            }
        }

        taskConfig.tasks = nextTasks;
    }
}

export function getActiveUserStreamKey(): string | undefined {
    const stream = ApplicationStreamingStore?.getCurrentUserActiveStream?.();
    if (!stream || !stream.channelId || !stream.ownerId) {
        return undefined;
    }

    if (stream.streamType === "guild" && stream.guildId) {
        return `guild:${stream.guildId}:${stream.channelId}:${stream.ownerId}`;
    }

    return `call:${stream.channelId}:${stream.ownerId}`;
}

function getConnectedConsoleTypes(): Set<string> {
    const connected = new Set<string>();
    const accounts = ConnectedAccountsStore?.getAccounts?.();
    if (!Array.isArray(accounts)) {
        return connected;
    }

    for (const account of accounts) {
        if (account && !account.revoked && typeof account.type === "string") {
            connected.add(account.type.toLowerCase());
        }
    }

    return connected;
}

function hasNativeAchievementBridge(): boolean {
    const helpers = VencordNative?.pluginHelpers as Record<string, { complete?: unknown; } | undefined> | undefined;
    return typeof helpers?.QuestCompleter?.complete === "function";
}

function getTaskApplicationId(quest: Quest, task: QuestTask): string | undefined {
    return task.applications?.[0]?.id ?? quest.config?.application?.id;
}

export function getQuestTaskMap(quest: Quest): Partial<Record<QuestTaskTypeValue, QuestTask>> | null {
    const config = quest.config?.taskConfigV2 ?? quest.config?.taskConfig;
    if (!config?.tasks) {
        return null;
    }

    const keys = Object.keys(config.tasks);
    if (keys.length === 0) {
        return null;
    }

    if (config.joinOperator === QuestTaskJoinOperator.AND && keys.length > 1) {
        return null;
    }

    return config.tasks;
}

export function selectQuestTask(quest: Quest): SelectedQuestTask | null {
    const tasks = getQuestTaskMap(quest);
    if (!tasks) {
        return null;
    }

    const allowMobileOnDesktop = settings.plain.makeMobileVideoQuestsDesktopCompatible;
    const allowDesktopV2 = settings.plain.allowDesktopV2Fallback;

    const watchDesktop = tasks[QuestTaskType.WATCH_VIDEO];
    if (watchDesktop && (!isInjectedDesktopVideoTask(watchDesktop) || allowMobileOnDesktop)) {
        return { task: watchDesktop, kind: "watch" };
    }

    const watchMobile = tasks[QuestTaskType.WATCH_VIDEO_ON_MOBILE];
    if (allowMobileOnDesktop && watchMobile) {
        return { task: watchMobile, kind: "watch" };
    }

    if (IS_DISCORD_DESKTOP) {
        const achievementTask = tasks[QuestTaskType.ACHIEVEMENT_IN_ACTIVITY];
        if (achievementTask && hasNativeAchievementBridge() && getTaskApplicationId(quest, achievementTask)) {
            return { task: achievementTask, kind: "achievement" };
        }

        const activityTask = tasks[QuestTaskType.PLAY_ACTIVITY];
        if (activityTask && getTaskApplicationId(quest, activityTask)) {
            return { task: activityTask, kind: "play" };
        }

        const connectedConsoles = getConnectedConsoleTypes();
        const psTask = tasks[QuestTaskType.PLAY_ON_PLAYSTATION];
        const xboxTask = tasks[QuestTaskType.PLAY_ON_XBOX];

        if (connectedConsoles.has("playstation") && psTask && getTaskApplicationId(quest, psTask)) {
            return { task: psTask, kind: "play" };
        }
        if (connectedConsoles.has("xbox") && xboxTask && getTaskApplicationId(quest, xboxTask)) {
            return { task: xboxTask, kind: "play" };
        }

        const desktopV1Task = tasks[QuestTaskType.PLAY_ON_DESKTOP];
        if (desktopV1Task && getTaskApplicationId(quest, desktopV1Task)) {
            return { task: desktopV1Task, kind: "play" };
        }

        if (psTask && getTaskApplicationId(quest, psTask)) {
            return { task: psTask, kind: "play" };
        }
        if (xboxTask && getTaskApplicationId(quest, xboxTask)) {
            return { task: xboxTask, kind: "play" };
        }

        if (allowDesktopV2) {
            const desktopV2Task = tasks[QuestTaskType.PLAY_ON_DESKTOP_V2];
            if (desktopV2Task && getTaskApplicationId(quest, desktopV2Task)) {
                return { task: desktopV2Task, kind: "play" };
            }
        }

        const streamTask = tasks[QuestTaskType.STREAM_ON_DESKTOP];
        const activeStreamKey = streamTask ? getActiveUserStreamKey() : undefined;
        if (streamTask && activeStreamKey && getTaskApplicationId(quest, streamTask)) {
            return { task: streamTask, kind: "play", streamKey: activeStreamKey };
        }
    }

    return null;
}

export function isQuestEnrollable(quest: Quest): boolean {
    if (quest.preview) {
        return false;
    }

    const now = Date.now();
    if (quest.config.expiresAt && new Date(quest.config.expiresAt).getTime() <= now) {
        return false;
    }
    if (quest.config.startsAt && new Date(quest.config.startsAt).getTime() > now) {
        return false;
    }

    return selectQuestTask(quest) !== null;
}

export function getQuestTarget(task: QuestTask, accelerateVideo: boolean = settings.plain.completeVideoQuestsQuicker): QuestTargetBounds {
    const raw = Math.max(1, task.target || 1);
    const adjusted = isVideoTaskType(task.type) && accelerateVideo
        ? Math.max(0, raw - VIDEO_LEEWAY_SECONDS)
        : raw;

    return { raw, adjusted };
}

export function getQuestStoredProgress(quest: Quest, task: QuestTask): number {
    if (quest.userStatus?.completedAt) {
        return task.target;
    }

    const progressMap = quest.userStatus?.progress;
    if (!progressMap) {
        return 0;
    }

    if (isVideoTaskType(task.type)) {
        const watchVal = progressMap[QuestTaskType.WATCH_VIDEO]?.value ?? 0;
        const mobileVal = progressMap[QuestTaskType.WATCH_VIDEO_ON_MOBILE]?.value ?? 0;
        return Math.max(watchVal, mobileVal);
    }

    const directVal = progressMap[task.type]?.value;
    if (typeof directVal === "number" && directVal > 0) {
        return directVal;
    }

    let bestProgress = 0;
    for (const entry of Object.values(progressMap)) {
        if (entry && typeof entry.value === "number" && entry.value > bestProgress) {
            bestProgress = entry.value;
        }
    }

    return bestProgress;
}

export function formatDurationClock(seconds: number): string {
    const clamped = Math.max(0, Math.floor(seconds));
    const mm = String(Math.floor(clamped / 60)).padStart(2, "0");
    const ss = String(clamped % 60).padStart(2, "0");
    return `${mm}:${ss}`;
}

export function getQuestAccessSuspensionDate(): Date | null {
    if (!QuestStore) {
        return null;
    }

    const rawUntil = QuestStore.questAccessSuspendedUntil;
    if (rawUntil) {
        const parsed = rawUntil instanceof Date ? rawUntil : new Date(rawUntil);
        if (Number.isFinite(parsed.getTime()) && parsed.getTime() > Date.now()) {
            return parsed;
        }
    }

    if (QuestStore.isQuestAccessSuspended) {
        return new Date(Date.now() + 86_400_000);
    }

    return null;
}
