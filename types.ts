/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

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

export interface ConnectedAccount {
    type: string;
    revoked?: boolean;
}

export interface ConnectedAccountsStoreLike {
    getAccounts?(): ConnectedAccount[];
}

export interface ActiveStream {
    streamType: string;
    guildId?: string | null;
    channelId: string;
    ownerId: string;
}

export interface ApplicationStreamingStoreLike {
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

export interface ActiveRunnerEntry {
    questId: string;
    questName: string;
    task: QuestTask;
    kind: QuestRunnerKind;
    streamKey?: string;
    status: "queued" | "running";
    progress: number;
    target: QuestTargetBounds;
    abortController: AbortController;
}

export interface QuestEnrollmentMetadata {
    questContent: number;
    questContentCTA: string;
    sourceQuestContent: number;
    questContentPosition?: number;
    questContentRowIndex?: number;
}

export interface QuestButtonAnalyticsArgs {
    analyticsCtxQuestContent?: number;
    analyticsCtxSourceQuestContent?: number;
    analyticsCtxQuestContentPosition?: number;
    analyticsCtxQuestContentRowIndex?: number;
}

export interface QuestButtonPropsArgs extends QuestButtonAnalyticsArgs {
    quest: Quest;
    preClickCallback?: () => void;
}

export interface QuestButtonPatchProps {
    icon: undefined;
    text: string;
    onClick: () => void;
}

export interface HeartbeatPayload {
    questId: string;
    streamKey?: string;
    applicationId?: string;
    terminal?: boolean;
}

export interface ProxyTicketObject {
    prefetched?: boolean;
    ticket?: string;
}
